import { PitchDetector } from "pitchy"
import { loopBeats, type Expression, type Note, type Song } from "../music/session.ts"
import { chordAt, clamp, midiPitch, mod } from "../music/theory.ts"
import { keyboardVoicings } from "../music/voicing.ts"

export type MelodyTrack = "lead" | "piano" | "bass"
export type VocalNote = { start: number; end: number; midi: number; level: number; expression?: Expression }
export type PitchFrame = { time: number; level: number; pitch: number; clarity: number }
const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1] ?? 0
const mean = (values: number[]) => values.reduce((sum, n) => sum + n, 0) / Math.max(1, values.length)

// Remove rumble and most of the cymbal energy before detecting the singer.
// The unfiltered samples are retained for actual vocal takes.
function bandpass(input: Float32Array, rate: number) {
  const high = Math.exp((-2 * Math.PI * 138) / rate)
  const low = Math.exp((-2 * Math.PI * 1450) / rate)
  let a = 0,
    b = 0,
    c = 0,
    d = 0
  const out = new Float32Array(input.length)
  for (let i = 0; i < input.length; i++) {
    a = high * a + (1 - high) * input[i]
    const hp = input[i] - a
    b = high * b + (1 - high) * hp
    c = low * c + (1 - low) * (hp - b)
    d = low * d + (1 - low) * c
    out[i] = d
  }
  return out
}

export function pitchFrames(samples: Float32Array, sampleRate: number) {
  // The target band for singing ends at 1450 Hz. Downsample whole groups
  // before the FFT, retaining the original timestamps on every device.
  const factor = Math.max(1, Math.round(sampleRate / 12000))
  if (factor > 1) {
    const reduced = new Float32Array(Math.floor(samples.length / factor))
    for (let i = 0; i < reduced.length; i++) {
      let sum = 0
      for (let j = 0; j < factor; j++) sum += samples[i * factor + j]
      reduced[i] = sum / factor
    }
    samples = reduced
    sampleRate /= factor
  }
  const data = bandpass(samples, sampleRate)
  const size = 2 ** Math.round(Math.log2(0.046 * sampleRate))
  const detector = PitchDetector.forFloat32Array(size)
  detector.clarityThreshold = 0.78
  detector.minVolumeAbsolute = 0.0008
  const hop = Math.round(sampleRate * 0.01)
  const frames: PitchFrame[] = []
  for (let i = 0; i <= data.length - size; i += hop) {
    const frame = data.subarray(i, i + size)
    let square = 0
    const center = i + (size >> 1)
    for (let j = center - (hop >> 1); j < center + (hop >> 1); j++) square += data[j] * data[j]
    const [hz, clarity] = detector.findPitch(frame, sampleRate)
    frames.push({
      time: center / sampleRate,
      level: Math.sqrt(square / hop),
      pitch: hz > 0 ? midiPitch(hz) : 0,
      clarity,
    })
  }
  return frames
}

// Follow a singer's entry, breath and vibrato around the tuned note. Each
// point is relative to that note's median, so transposition and tempo changes
// do not flatten the phrase. No recorded audio is stored in this clip.
function expression(note: VocalNote, frames: PitchFrame[], peak: number): Expression | undefined {
  const size = clamp(Math.round((note.end - note.start) * 32), 3, 64)
  const voiced = frames.filter(
    (f) =>
      f.time >= note.start && f.time < note.end && f.clarity > 0.71 && Math.abs(f.pitch - note.midi) < 2.2,
  )
  if (voiced.length < 4) return
  const output: Expression = []
  for (let i = 0; i < size; i++) {
    const t = note.start + (i / (size - 1)) * (note.end - note.start)
    const nearby = voiced.filter((f) => Math.abs(f.time - t) < 0.032)
    const last = output.at(-1)
    if (!nearby.length) {
      output.push([last?.[0] ?? 0, Math.round((last?.[1] ?? 88) * 0.85)])
      continue
    }
    const delta = median(nearby.map((f) => f.pitch)) - note.midi
    const ratio = mean(nearby.map((f) => f.level)) / (note.level * peak)
    const pressure = clamp(Math.sqrt(ratio), 0.41, 1.22)
    const amount = t - note.start < 0.09 || note.end - t < 0.075 ? 0.73 : 0.51
    output.push([Math.round(delta * 100 * amount), Math.round(pressure * 100)])
  }
  return output
}

export function detectNotes(samples: Float32Array, rate: number, frames = pitchFrames(samples, rate)) {
  const peak = frames.reduce((p, f) => Math.max(p, f.level), 0)
  const minLevel = Math.max(0.0014, peak * 0.11)
  const voiced = frames.map((f) =>
    f.clarity > 0.7 && f.level > minLevel && f.pitch > 39 && f.pitch < 84 ? f.pitch : 0,
  )
  const pitches = voiced.map((pitch, i) => {
    const window = voiced.slice(Math.max(0, i - 2), i + 3).filter(Boolean)
    return window.length >= 3 ? median(window) : pitch
  })

  let group: PitchFrame[] = []
  const notes: VocalNote[] = []
  function close() {
    if (group.length >= 6) {
      const start = Math.max(0, group[0].time - 0.017)
      const end = group[group.length - 1].time + 0.017
      const midi = median(group.map((f) => f.pitch))
      const level = mean(group.map((f) => f.level)) / peak
      const last = notes.at(-1)
      // Merge tiny pitch scoops before quantization, preserving distinct
      // syllables separated by a dip or an actual change of pitch.
      if (
        last &&
        start < last.end &&
        Math.abs(last.midi - midi) < 0.76 &&
        (last.end - last.start < 0.24 || end - start < 0.17)
      ) {
        const ratio = (end - start) / (end - start + (last.end - last.start))
        last.midi += (midi - last.midi) * ratio
        last.level += (level - last.level) * ratio
        last.end = end
      } else notes.push({ start, end, midi, level })
    }
    group = []
  }
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i],
      pitch = pitches[i]
    if (!pitch) continue
    const prev = group.at(-1)
    if (prev) {
      const center = median(group.slice(-32).map((g) => g.pitch))
      const future = pitches.slice(i, i + 8).filter(Boolean)
      const movement =
        future.length >= 5 && Math.abs(center - median(future)) > 0.64 && Math.abs(center - pitch) > 0.49
      // An attack after a short dip separates two syllables on the same note.
      const window = frames.slice(Math.max(0, i - 5), i + 1)
      const trough = Math.min(...window.map((g) => g.level))
      const onset =
        group.length >= 10 &&
        f.level > trough * 2.15 &&
        trough < mean(group.slice(-10).map((g) => g.level)) * 0.52
      if (f.time - prev.time > 0.057 || movement || onset) close()
    }
    group.push({ ...f, pitch })
  }
  close()
  const normalLevel = median(notes.map((n) => n.level))
  return notes
    .filter((n) => n.level >= normalLevel * 0.54 || n.end - n.start > 0.2)
    .map((n) => ({ ...n, expression: expression(n, frames, peak) }))
}

export function quantize(notes: VocalNote[], song: Song, target: MelodyTrack, snap = true) {
  if (!notes.length) return []
  const beats = loopBeats(song)
  const factor = song.bpm / 60
  const shift =
    Math.round(({ lead: 74, piano: 63, bass: 38 }[target] - median(notes.map((n) => n.midi))) / 12) * 12
  const root = chordAt(song.progression[0])
  const scale = root.tones.includes(3) ? [0, 2, 3, 5, 7, 9, 10] : [0, 2, 4, 5, 7, 9, 11]
  const allowed = new Set(scale.map((p) => mod(p + root.root, 12)))
  for (const name of song.progression) {
    const chord = chordAt(name)
    for (const interval of chord.tones) allowed.add(mod(chord.root + interval, 12))
  }
  const seq: Note[] = []
  function grid(seconds: number) {
    const beat = seconds * factor
    const eighth = Math.round(beat * 2) / 2
    return Math.abs(eighth - beat) < 0.16 ? eighth : Math.round(beat * 4) / 4
  }
  for (const [i, n] of notes.entries()) {
    const at = grid(n.start)
    if (at >= beats) break
    const end = Math.min(beats, Math.max(at + 0.25, grid(n.end)))
    const midi = n.midi + shift
    let pitch = clamp(Math.round(midi), 21, 108)
    if (snap && !allowed.has(mod(pitch, 12))) {
      const order = midi > pitch ? [1, -1, 2, -2] : [-1, 1, -2, 2]
      pitch += order.find((d) => allowed.has(mod(pitch + d, 12))) ?? 0
    }
    const note: Note = {
      at,
      pitch,
      length: (end - at) * 0.95,
      velocity: clamp(0.55 + n.level * 0.45, 0.52, 1),
    }
    if (target === "lead" && n.expression) note.expression = n.expression
    const prev = seq.at(-1)
    // A small pitch scoop into a sustained note isn't a second syllable.
    if (
      prev &&
      prev.pitch === note.pitch &&
      prev.length < 0.51 &&
      note.length >= 1 &&
      n.start - notes[i - 1].end < 0.012
    ) {
      prev.length = (end - prev.at) * 0.95
      if (prev.expression && note.expression) {
        const joined = prev.expression.concat(note.expression)
        prev.expression = joined.length <= 64 ? joined : joined.filter((_, k) => k % 2 === 0)
      }
      continue
    }
    if (prev && prev.at === at) {
      if (prev.velocity < note.velocity) seq[seq.length - 1] = note
      continue
    }
    if (prev) prev.length = Math.min(prev.length, (at - prev.at) * 0.98)
    seq.push(note)
  }
  if (target === "piano" && seq.length >= 2 && new Set(seq.map((n) => n.pitch)).size <= 2) {
    const hands = keyboardVoicings(
      song.progression.map(chordAt),
      "piano",
      song.tracks.piano.instrument,
      song.tracks.bass.enabled,
    )
    const pattern: Note[] = []
    const last = seq.at(-1)!
    const bars = Math.max(1, Math.ceil((last.at + last.length) / 4))
    for (let offset = 0; offset < beats; offset += bars * 4) {
      for (const n of seq) {
        const at = n.at + offset
        if (at >= beats) continue
        const stack = hands[Math.floor(at / 4)]
        for (const pitch of stack) pattern.push({ ...n, at, pitch })
      }
    }
    return pattern
  }
  return seq
}
