import { chordAt, clamp, mod } from "../music/theory.ts"
import { detectNotes, type PitchFrame, type VocalNote } from "../voice/melody.ts"
import { trackPitch } from "./pitch.ts"
import { biquad } from "./polish.ts"

// Everything that has to know which note is being sung: intonation, doubles
// and harmonies. All voices are resynthesized from the periods of the take,
// so the vowels keep their own resonances at every pitch.

const major = [0, 2, 4, 5, 7, 9, 11]

// The major scale, or the mode of it, that holds most of the chords.
export function scaleOf(progression: string[]) {
  const chords = progression.map(chordAt)
  let best: number[] = [],
    record = -1
  for (let tonic = 0; tonic < 12; tonic++) {
    const scale = major.map((step) => mod(tonic + step, 12))
    let fit = 0
    for (const { root, tones } of chords)
      for (const tone of tones) if (scale.includes(mod(root + tone, 12))) fit++
    // Among equals, the first chord is home: major, then minor, then Dorian.
    const home = [0, 9, 2].indexOf(mod(chords[0].root - tonic, 12))
    const minor = chords[0].tones.includes(3)
    if (home >= 0 && minor === home > 0) fit += 0.9 - 0.2 * home
    if (fit > record) {
      record = fit
      best = scale
    }
  }
  return best
}

// How far the whole performance sits from concert pitch, in semitones.
// A singer who is steadily flat should not be pushed to the note below.
function tuningOffset(notes: VocalNote[]) {
  let x = 0,
    y = 0,
    total = 0
  for (const n of notes) {
    const weight = n.end - n.start
    x += weight * Math.cos(2 * Math.PI * n.midi)
    y += weight * Math.sin(2 * Math.PI * n.midi)
    total += weight
  }
  const agreement = Math.hypot(x, y) / Math.max(total, 0.001)
  return notes.length >= 4 && agreement > 0.6 ? Math.atan2(y, x) / (2 * Math.PI) : 0
}

function nearest(pitch: number, allowed: number[]) {
  const low = Math.ceil(pitch - 6)
  let best = low
  for (let midi = low; midi < low + 12; midi++)
    if (allowed.includes(mod(midi, 12)) && Math.abs(midi - pitch) < Math.abs(best - pitch)) best = midi
  // A clearly intoned chromatic note is a choice, not a mistake.
  return allowed.length && Math.abs(best - pitch) <= 0.75 ? best : Math.round(pitch)
}

export type Harmony = "above" | "below"
function harmonize(midi: number, chord: number[], side: Harmony) {
  const direction = side === "above" ? 1 : -1
  for (let distance = 3; distance <= 9; distance++)
    if (chord.includes(mod(midi + direction * distance, 12))) return direction * distance
  return direction * 12
}

type Setting = { bpm: number; progression: string[] }
type Track = { time: number; step: number; pitch: Float32Array }
export type Phrase = {
  samples: Float32Array
  rate: number
  marks: Float64Array
  voiced: Uint8Array
  track: Track
  notes: (VocalNote & { target: number; chord: number[] })[]
  correction: Float32Array
}

const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1] ?? 0

// Isolated errors removed, one-frame gaps closed and one-frame blips dropped.
function contour(frames: PitchFrame[]) {
  return Float32Array.from(frames, (frame, i) => {
    const near = frames.slice(Math.max(0, i - 2), i + 3).flatMap((f) => (f.pitch ? [f.pitch] : []))
    return near.length >= 3 ? median(near) : near.length === 2 ? frame.pitch : 0
  })
}

// Judge each note against its own surroundings, so that a verse sung softly
// is tuned as carefully as the chorus.
function evenLevels(frames: PitchFrame[]) {
  const peak = frames.reduce((p, f) => Math.max(p, f.level), 0)
  return frames.map((f, i) => {
    let near = peak * 0.05
    for (let j = Math.max(0, i - 25); j <= Math.min(frames.length - 1, i + 25); j++)
      near = Math.max(near, frames[j].level)
    // The tracker has already weighed the evidence: a sung frame is certain.
    return { ...f, level: f.level / near, clarity: f.pitch ? 1 : 0 }
  })
}

const valueAt = (track: Track, curve: Float32Array, seconds: number) => {
  const position = clamp((seconds - track.time) / track.step, 0, curve.length - 1)
  const i = Math.floor(position)
  const next = curve[Math.min(i + 1, curve.length - 1)]
  return curve[i] + (next - curve[i]) * (position - i)
}

// Where the vocal folds strike: the residual of a short linear prediction
// has the resonances of the mouth removed and only the excitation left.
function excitation(samples: Float32Array, rate: number) {
  const output = new Float32Array(samples.length)
  const size = Math.round(rate * 0.024)
  const hop = size >> 1
  const order = 18
  const frame = new Float64Array(size)
  for (let from = -hop; from < samples.length; from += hop) {
    let before = 0
    for (let i = 0; i < size; i++) {
      const x = samples[from + i] ?? 0
      frame[i] = (x - 0.95 * before) * (0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / size))
      before = x
    }
    const auto = Array.from({ length: order + 1 }, (_, lag) => {
      let sum = 0
      for (let i = lag; i < size; i++) sum += frame[i] * frame[i - lag]
      return sum
    })
    if (auto[0] < 1e-9) continue
    let error = auto[0] * 1.0001
    const a = [1]
    for (let i = 1; i <= order; i++) {
      let sum = auto[i]
      for (let j = 1; j < i; j++) sum += a[j] * auto[i - j]
      const k = -sum / error
      const next = a.slice()
      for (let j = 1; j < i; j++) next[j] = a[j] + k * a[i - j]
      next[i] = k
      a.splice(0, a.length, ...next)
      error *= 1 - k * k
    }
    // The windows of neighboring frames sum to one.
    for (let i = 0; i < size; i++) {
      let sum = 0
      for (let j = 0; j <= Math.min(order, i); j++) sum += a[j] * frame[i - j]
      if (from + i >= 0 && from + i < samples.length) output[from + i] += sum
    }
  }
  return output
}

// One mark per glottal cycle, to a fraction of a sample: a cycle rounded to
// whole samples would be heard as roughness on every high note. Unvoiced
// sound has no cycles, a fixed grid passes it through unchanged.
function pitchMarks(samples: Float32Array, rate: number, track: Track) {
  const { pitch, time, step } = track
  const marks: number[] = [],
    voiced: number[] = []
  const grid = rate * 0.005
  const strikes = excitation(samples, rate)
  function fill(until: number) {
    if (!marks.length) {
      marks.push(0)
      voiced.push(0)
    }
    const from = marks[marks.length - 1]
    const count = Math.max(1, Math.round((until - from) / grid))
    for (let i = 1; i < count; i++) {
      marks.push(from + ((until - from) * i) / count)
      voiced.push(0)
    }
  }
  const period = (frame: number) => rate / (440 * 2 ** ((pitch[frame] - 69) / 12))
  const frameAt = (sample: number) => (sample / rate - time) / step
  function follow(mark: number, direction: number, first: number, last: number) {
    const found: number[] = []
    while (true) {
      const size = period(clamp(Math.round(frameAt(mark)), first, last))
      const half = Math.round(size * 0.6)
      const center = Math.round(mark)
      const low = Math.floor(size * 0.84),
        high = Math.ceil(size * 1.17)
      if (
        center - half < 0 ||
        center + half >= samples.length ||
        center - half + Math.min(0, direction * high) < 0 ||
        center + half + Math.max(0, direction * high) >= samples.length
      )
        return found
      const match: number[] = []
      let best = 0
      for (let d = low; d <= high; d++) {
        const shift = direction * d
        let product = 0,
          energy = 1e-9
        for (let i = -half; i <= half; i++) {
          const b = samples[center + shift + i]
          product += samples[center + i] * b
          energy += b * b
        }
        match.push(product / Math.sqrt(energy))
        if (match[d - low] > match[best]) best = d - low
      }
      const a = match[best - 1],
        b = match[best],
        c = match[best + 1]
      const peak = a !== undefined && c !== undefined && a + c < 2 * b ? (0.5 * (a - c)) / (a - 2 * b + c) : 0
      mark += direction * (low + best + peak)
      const at = frameAt(mark)
      if (at < first - 0.5 || at > last + 0.5 || mark < grid || mark >= samples.length - grid) return found
      found.push(mark)
    }
  }
  // Slide the chain onto the strikes. All cycles near a mark vote for the
  // position inside the period, a single noisy one cannot move it.
  function anchor(cycles: number[]) {
    const bins = 48
    const energy = cycles.slice(0, -1).map((mark, k) => {
      const size = cycles[k + 1] - mark
      return Float64Array.from({ length: bins }, (_, b) => {
        let sum = 0
        const from = Math.floor(mark + (b * size) / bins)
        for (let i = from; i <= mark + ((b + 1) * size) / bins; i++) sum += (strikes[i] ?? 0) ** 2
        return sum
      })
    })
    let previous: number | undefined
    const offsets = energy.map((_, k) => {
      const votes = new Float64Array(bins)
      for (let i = Math.max(0, k - 6); i <= Math.min(energy.length - 1, k + 6); i++) {
        const total = energy[i].reduce((sum, x) => sum + x, 1e-12)
        for (let b = 0; b < bins; b++) votes[b] += energy[i][b] / total
      }
      const smooth = votes.map((x, b) => 0.5 * x + 0.25 * (votes[mod(b - 1, bins)] + votes[mod(b + 1, bins)]))
      let best = 0
      for (let b = 0; b < bins; b++) if (smooth[b] > smooth[best]) best = b
      let phase = best / bins
      if (previous === undefined) phase = phase > 0.5 ? phase - 1 : phase
      else phase = previous + clamp(mod(phase - previous + 0.5, 1) - 0.5, -0.02, 0.02)
      return (previous = phase)
    })
    if (!offsets.length) return cycles
    offsets.push(offsets.at(-1)!)
    return cycles.map((mark, k) => {
      const size = k + 1 < cycles.length ? cycles[k + 1] - mark : mark - cycles[k - 1]
      let sum = 0,
        count = 0
      for (let i = Math.max(0, k - 4); i <= Math.min(offsets.length - 1, k + 4); i++) {
        sum += offsets[i]
        count++
      }
      // Just after the strike, where the mouth rings the loudest.
      return mark + (sum / count + 0.2) * size
    })
  }
  for (let first = 0; first < pitch.length; first++) {
    if (!pitch[first]) continue
    let last = first
    while (last + 1 < pitch.length && pitch[last + 1]) last++
    // Start from the strongest pulse, where the cycle is unmistakable.
    const from = Math.max(0, Math.round((time + first * step) * rate))
    const to = Math.min(samples.length, Math.round((time + last * step) * rate) + 1)
    let start = from
    for (let i = from; i < to; i++) if (Math.abs(samples[i]) > Math.abs(samples[start])) start = i
    const cycles = anchor([
      ...follow(start, -1, first, last).reverse(),
      start,
      ...follow(start, 1, first, last),
    ]).filter((mark) => mark > (marks.at(-1) ?? 0) + 1 && mark < samples.length - 1)
    if (last - first >= 3 && cycles.length > 3) {
      fill(cycles[0])
      for (const mark of cycles) {
        marks.push(mark)
        voiced.push(1)
      }
    }
    first = last
  }
  fill(samples.length)
  marks.push(samples.length)
  voiced.push(0)
  return { marks: Float64Array.from(marks), voiced: Uint8Array.from(voiced) }
}

// Correct the center of each note and leave the vibrato, the scoop into it
// and the slides between notes to the singer.
function intonation(track: Track, notes: Phrase["notes"]) {
  const { pitch, time, step } = track
  const curve = new Float32Array(pitch.length)
  const known = new Uint8Array(pitch.length)
  const reach = Math.round(0.1 / step)
  for (const n of notes) {
    const first = clamp(Math.ceil((n.start - time) / step), 0, pitch.length - 1)
    const last = clamp(Math.floor((n.end - time) / step), 0, pitch.length - 1)
    const center: number[] = []
    for (let i = first; i <= last; i++) {
      let sum = 0,
        count = 0
      for (let j = Math.max(first, i - reach); j <= Math.min(last, i + reach); j++)
        if (pitch[j]) {
          sum += pitch[j]
          count++
        }
      center.push(count ? sum / count : n.midi)
    }
    // Speech and slides have no steady pitch: the less there is, the less
    // is corrected. A syllable shorter than a tenth of a second is left alone.
    const spread = Math.max(...center) - Math.min(...center)
    const strength = 0.9 * clamp((1.9 - spread) / 1.1, 0, 1) * clamp((n.end - n.start - 0.07) / 0.1, 0, 1)
    for (let i = first; i <= last; i++) {
      curve[i] = clamp(n.target - center[i - first], -1.3, 1.3) * strength
      known[i] = 1
    }
  }
  // Glide across short joins and relax to the original pitch elsewhere.
  for (let i = 0; i < curve.length; i++) {
    if (known[i]) continue
    let end = i
    while (end < curve.length && !known[end]) end++
    const before = i ? curve[i - 1] : 0
    const after = end < curve.length ? curve[end] : 0
    const joined = (end - i) * step < 0.12
    for (let j = i; j < end; j++) {
      const t = (j - i + 1) / (end - i + 1)
      curve[j] = joined
        ? before + (after - before) * t
        : before * Math.exp((-(j - i + 1) * step) / 0.04) + after * Math.exp((-(end - j) * step) / 0.04)
    }
    i = end - 1
  }
  return curve.map((_, i) => {
    let sum = 0,
      count = 0
    for (let j = Math.max(0, i - 2); j <= Math.min(curve.length - 1, i + 2); j++) {
      sum += curve[j]
      count++
    }
    return sum / count
  })
}

export function readPhrase(samples: Float32Array, rate: number, setting: Setting): Phrase {
  const frames = trackPitch(samples, rate)
  const pitch = contour(frames)
  const track = {
    pitch,
    time: frames[0]?.time ?? 0,
    step: frames.length > 1 ? (frames.at(-1)!.time - frames[0].time) / (frames.length - 1) : 0.01,
  }
  const scale = scaleOf(setting.progression)
  const heard = frames.length ? detectNotes(samples, rate, evenLevels(frames)) : []
  const offset = tuningOffset(heard)
  const notes = heard.map((n) => {
    // Measure from the middle of the note, where it has already settled.
    const bar = Math.floor((((n.start + n.end) / 2) * setting.bpm) / 240)
    const { root, tones } = chordAt(setting.progression[mod(bar, setting.progression.length)])
    const chord = tones.map((tone) => mod(root + tone, 12))
    return { ...n, chord, target: nearest(n.midi - offset, [...new Set([...scale, ...chord])]) }
  })
  return {
    samples,
    rate,
    track,
    notes,
    correction: intonation(track, notes),
    ...pitchMarks(samples, rate, track),
  }
}

export type Part = {
  harmony?: Harmony
  semitones?: number
  // How much of the intonation is corrected, from 0 to 1.
  tuning?: number
  // Length of the result compared with the take.
  stretch?: number
  // Another singer is another throat, never quite in time or in tune.
  formant?: number
  delay?: number
  looseness?: number
  seed?: number
}

// Band-limited reading between samples, transparent to the top of hearing.
const taps = 16
const phases = 512
const kernel = Float64Array.from({ length: (phases + 1) * taps }, (_, i) => {
  const x = (i % taps) - taps / 2 + 1 - Math.floor(i / taps) / phases
  if (Math.abs(x) >= taps / 2) return 0
  const window = 0.42 + 0.5 * Math.cos((2 * Math.PI * x) / taps) + 0.08 * Math.cos((4 * Math.PI * x) / taps)
  return x ? (Math.sin(Math.PI * x) / (Math.PI * x)) * window : 1
})
// Adds one cycle, or one breath of noise, under a window that rises before the
// center and falls after it. The source is padded by the length of the kernel.
type Grain = { at: number; left: number; right: number; center: number; scale: number }
const weights = new Float64Array(taps)
function overlay(output: Float32Array, weight: Float32Array, source: Float32Array, grain: Grain) {
  const { at, left, right, center, scale } = grain
  const weigh = (fraction: number) => {
    const row = Math.floor(fraction * phases) * taps
    const blend = fraction * phases - row / taps
    for (let k = 0; k < taps; k++) {
      const x = kernel[row + k]
      weights[k] = x + (kernel[row + taps + k] - x) * blend
    }
  }
  const half = (from: number, to: number, reach: number) => {
    // The cosine of evenly spaced angles, each from the two before it.
    const turn = Math.PI / reach
    const twice = 2 * Math.cos(turn)
    let now = Math.cos(turn * (from - at)),
      previous = Math.cos(turn * (from - at - 1))
    const start = center + (from - at) * scale + 1e-7
    // At the natural size, every sample falls between the same two.
    const still = scale === 1
    const fraction = start - Math.floor(start)
    const exact = still && fraction < 2e-6
    if (still && !exact) weigh(fraction)
    for (let n = from; n < to; n++) {
      const w = 0.5 + 0.5 * now
      const next = twice * now - previous
      previous = now
      now = next
      const position = still ? start + n - from : center + (n - at) * scale + 1e-7
      const i = Math.floor(position)
      if (i < -taps / 2 || i >= source.length - 1.5 * taps) continue
      let sum = 0
      if (exact) sum = source[i + taps]
      else {
        if (!still) weigh(position - i)
        const first = i + taps / 2 + 1
        for (let k = 0; k < taps; k++) sum += source[first + k] * weights[k]
      }
      output[n] += w * sum
      weight[n] += w
    }
  }
  const middle = clamp(Math.ceil(at), 0, output.length)
  half(Math.max(0, Math.ceil(at - left)), middle, left)
  half(middle, Math.min(output.length, Math.ceil(at + right)), right)
}

// Noise read from a slightly different place fades into itself with a dip,
// two hundred times a second. Look nearby for the spot that best continues
// what is already playing.
function continuation(source: Float32Array, playing: number, wanted: number, size: number) {
  const reach = Math.round(size)
  const from = Math.round(playing)
  const to = Math.round(wanted)
  let best = wanted,
    record = 0
  for (let d = -reach; d <= reach; d++) {
    let product = 0,
      energy = 1e-9
    for (let i = -reach; i <= reach; i += 2) {
      const x = source[to + d + i] ?? 0
      product += x * (source[from + i] ?? 0)
      energy += x * x
    }
    const match = product / Math.sqrt(energy)
    if (match > record) {
      record = match
      best = to + d
    }
  }
  return best
}

// Overlap-add of single cycles at new distances. With nothing to change,
// the windows of neighboring cycles sum to one and return the exact input.
export function sing(phrase: Phrase, part: Part = {}, source = phrase.samples) {
  const { marks, voiced, rate, track, notes, correction } = phrase
  const { harmony, semitones = 0, tuning = 1, stretch = 1 } = part
  const { formant = 1, delay = 0, looseness = 0, seed = 0 } = part
  const length = Math.round(source.length * stretch)
  const output = new Float32Array(length)
  const weight = new Float32Array(length)
  const padded = new Float32Array(source.length + 2 * taps)
  padded.set(source, taps)
  const intervals = notes.map((n) => (harmony ? harmonize(n.target, n.chord, harmony) : 0) + semitones)
  const drift = (t: number, k: number) =>
    looseness *
    (0.6 * Math.sin(2 * Math.PI * (0.31 + 0.07 * k) * t + seed * 2.4 + k) +
      0.4 * Math.sin(2 * Math.PI * (0.83 + 0.11 * k) * t + seed * 5.1 + 2 * k))
  let note = 0
  function ratio(t: number) {
    while (note + 1 < notes.length && notes[note + 1].start <= t) note++
    const shift = (intervals[note] ?? semitones) + tuning * valueAt(track, correction, t) + 0.09 * drift(t, 1)
    return 2 ** (shift / 12)
  }
  const grid = rate * 0.005
  const last = marks.length - 1
  let j = 0
  let next = 0
  let t = 0
  let before = 1
  let sung = false
  let played = 0
  // The last window opens at the very end and closes the one before it.
  while (t - before < length) {
    const from = t / stretch
    while (j < last && marks[j + 1] - from <= from - marks[j]) j++
    const cycle = !!voiced[j]
    let left = before,
      right: number,
      step: number,
      center = from
    if (cycle) {
      const shift = ratio(from / rate)
      // A higher voice closes its cycles sooner: keep the neighbors out.
      const width = formant * Math.max(1, shift)
      center = marks[j]
      right = (marks[j + 1] - marks[j]) / width
      if (sung) left = (marks[j] - marks[j - 1]) / width
      step = (marks[j + 1] - marks[j]) / shift
    } else {
      // Breaths and consonants move through the take continuously, so that a
      // slower tempo never repeats a click. Land exactly on the next cycle.
      if (next <= j) for (next = j + 1; next < last && !voiced[next];) next++
      const rest = Math.max(1, ((marks[next] ?? Infinity) - from) * stretch)
      step = right = rest < 1.5 * grid ? rest : grid
      // Keep reading where the last grain left off for as long as that is close
      // enough. The fewer the joins, the less there is to hear.
      const playing = played + before
      if (t && playing !== from)
        center =
          Math.abs(playing - from) < grid && !sung ? playing : continuation(source, playing, from, grid)
    }
    played = center
    const scale = cycle ? formant : 1
    const at = looseness || delay ? t + (delay + 0.006 * drift(t / rate, 2)) * rate : t
    overlay(output, weight, padded, { at, left, right, center, scale })
    t += step
    before = step
    sung = cycle
  }
  for (let i = 0; i < output.length; i++) if (weight[i] > 1.000001) output[i] /= weight[i]
  // Cycles moved far apart leave the fundamental thin. Give a lower voice back
  // the weight that a larger chest would have.
  const sunk = clamp((-semitones - 6) / 6, 0, 1)
  const sungAt = median([...track.pitch].filter((pitch) => pitch))
  if (!sunk || !sungAt) return output
  return biquad(
    output,
    rate,
    "highshelf",
    1.5 * 440 * 2 ** ((sungAt + semitones - 69) / 12),
    0.707,
    -4.5 * sunk,
  )
}
