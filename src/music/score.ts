import { phrase } from "./phrase.ts"
import { figurePitches, keyboardVoicings } from "./voicing.ts"
import {
  audible,
  isPitched,
  loopBeats,
  trackIds,
  type Note,
  type Song,
  type Style,
  type TrackId,
} from "./session.ts"
import { chordAt, clamp, inRegister, mod, voiceChord, type Chord } from "./theory.ts"

export type Score = Record<TrackId, Note[]>
export const drumNames: Record<number, string> = {
  36: "Cassa",
  38: "Rullante",
  37: "Rim",
  41: "Tom",
  42: "Hi-hat",
  46: "Aperto",
  49: "Crash",
  54: "Tamb.",
  70: "Shaker",
}

// Arpeggio degrees continue upward across octaves.
function degree(tones: number[], index: number) {
  return tones[mod(index, tones.length)] + Math.floor(index / tones.length) * 12
}
const keys: Record<Style, number[]> = {
  Disco: [0, 3, 6, 9, 12, 14],
  House: [0, 3, 6, 10, 12, 14],
  Funk: [2, 4, 7, 10, 13, 15],
  "Lo-fi": [0, 6, 11],
  Techno: [2, 6, 10, 14],
  Ambient: [0, 9],
}
const bassSteps: Record<Style, number[]> = {
  Disco: [0, 2, 3, 6, 8, 10, 12, 14, 15],
  House: [0, 2, 6, 10, 11, 14],
  Funk: [0, 3, 5, 7, 8, 11, 12, 15],
  "Lo-fi": [0, 6, 9, 14],
  Techno: [2, 6, 10, 14],
  Ambient: [0, 10],
}
const arpShapes = [
  [0, 1, 2, 3, 4, 3, 2, 1],
  [0, 2, 4, 3, 5, 4, 2, 3],
  [4, 3, 2, 0, 1, 2, 3, 1],
  [0, 3, 2, 4, 1, 2, 4, 5],
]

// Give a single pianist a left hand. Use the first written attack rather
// than filling a rest on beat one. The low note sustains while the right
// hand answers. A bassist, another keyboard or explicit MIDI takes priority.
function addLeftHand(song: Song, id: TrackId, chords: Chord[], part: Note[]) {
  if (id !== "piano" && id !== "harmony") return
  const channel = song.tracks[id]
  if (song.tracks.bass.enabled || song.tracks[id === "piano" ? "harmony" : "piano"].enabled) return
  if (channel.instrument !== "piano" && channel.instrument !== "rhodes") return
  if (channel.figure && /[1-8]/.test(channel.figure)) return
  for (const [i, chord] of chords.entries()) {
    const first = part.find((n) => n.at >= i * 4 && n.at < i * 4 + 4)
    if (!first) continue
    const at = first.at
    const space = (i + 1) * 4 - at
    const pitch = inRegister(chord.bass, channel.instrument === "piano" ? 34 : 37)
    const length = Math.min(space * 0.89, Math.max(first.length, 2.4))
    const velocity = first.velocity * (channel.instrument === "rhodes" ? 0.77 : 0.97)
    part.push({ at, length, pitch, velocity })
  }
}

type Memo = Partial<Record<TrackId, { key: unknown[]; notes: Note[] }>>
const written: Memo = {}
const played: Memo = {}
// Songs are edited by copy, so identical inputs are the same musical part.
// Keep the last one of each track: moving a fader must not arrange it again,
// and an unchanged part keeps its identity. The arrays are shared, never edit them.
function remember(memo: Memo, id: TrackId, key: unknown[], make: () => Note[]) {
  const last = memo[id]
  if (last?.key.every((value, i) => value === key[i])) return last.notes
  const notes = make()
  memo[id] = { key, notes }
  return notes
}

// Every field read by arrange() must be listed in this key.
export function arrangeTrack(song: Song, id: TrackId): Note[] {
  const { notes, figure, pattern, variant, instrument } = song.tracks[id]
  const { bass, piano, harmony } = song.tracks
  // Only the two keyboards listen to the rest of the rhythm section.
  const others = id === "piano" || id === "harmony"
  const key = [
    song.progression,
    song.style,
    notes,
    figure,
    pattern,
    variant,
    instrument,
    others && bass.enabled,
    others && piano.enabled,
    others && harmony.enabled,
  ]
  return remember(written, id, key, () => arrange(song, id))
}

function arrange(song: Song, id: TrackId): Note[] {
  const part = song.tracks[id]
  const beats = loopBeats(song)
  if (part.notes)
    return part.notes
      .filter((n) => n.at < beats)
      .map((n) => ({ ...n, length: Math.min(n.length, beats - n.at) }))
  if (id === "vocal") return []
  const notes: Note[] = []
  const { style } = song
  const soft = style === "Lo-fi" || style === "Ambient"
  const v = part.variant
  const chords = song.progression.map(chordAt)
  if (id === "lead" && !part.figure) return phrase(chords, style, v)
  const hands =
    id === "harmony" || id === "piano"
      ? keyboardVoicings(chords, id, part.instrument, song.tracks.bass.enabled)
      : []
  if ((id === "piano" || id === "harmony") && part.pattern) {
    const { strokes, period } = part.pattern
    for (let offset = 0; offset < beats; offset += period)
      for (const stroke of strokes) {
        const at = offset + stroke.at
        if (at >= beats) continue
        const voices = hands[Math.floor(at / 4)]
        voices.forEach((pitch, index) =>
          notes.push({
            at,
            length: Math.min(stroke.length, beats - at),
            pitch,
            velocity: stroke.velocity * (index === voices.length - 1 ? 1 : 0.91),
          }),
        )
      }
    addLeftHand(song, id, chords, notes)
    return notes.sort((a, b) => a.at - b.at || a.pitch - b.pitch)
  }
  const isLive = part.instrument === "live"
  function add(tick: number, count: number, pitch: number, velocity: number) {
    if (tick >= beats * 4) return
    notes.push({
      at: tick / 4,
      length: Math.min(count / 4, beats - tick / 4),
      pitch,
      velocity: clamp(velocity, 0.05, 1),
    })
  }
  function bar(chord: Chord, i: number) {
    const start = i * 16
    const odd = (i + v) % 2
    const last = i === chords.length - 1
    const voices = hands[i]
    // An octave response needs room on the neck. Prefer the E string
    // register when an upper answer is present in the phrase.
    const climbing = part.figure
      ? /[5-8]/.test(part.figure)
      : !["Disco", "Ambient", "Techno"].includes(style) || v % 3 !== 0
    const root = inRegister(chord.bass, part.instrument === "sub" || climbing ? 28 : 33)
    const next = chords[(i + 1) % chords.length]
    // Chord-relative lines generated by the composer. Retain the grid itself,
    // so later chord changes reharmonize the phrase without another inference.
    if (part.figure && id !== "drums") {
      const base = id === "bass" ? root : inRegister(chord.root, id === "lead" ? 62 : id === "arp" ? 65 : 50)
      const pitches = figurePitches(chord, chords)
      const gridOffset = (i * 16) % part.figure.length
      const grid = part.figure.slice(gridOffset, gridOffset + 16)
      for (let j = 0; j < 16; j++) {
        const char = grid[j]
        if (char === "." || char === "-") continue
        let length = 1
        while (grid[j + length] === "-") length++
        const velocity =
          (j % 4 === 0 ? 0.91 : j % 2 === 0 ? 0.77 : 0.71) + 0.038 * Math.cos(i * 3.1 + j * 0.71)
        if (id === "percussion") add(start + j, 1, part.instrument === "tamb" ? 54 : 70, velocity)
        else if (char === "x" && (id === "harmony" || id === "piano")) {
          voices.forEach((pitch, k) =>
            add(start + j, length * 0.91, pitch, velocity * (k === voices.length - 1 ? 0.97 : 0.85)),
          )
        } else {
          const index = char === "x" ? 0 : Number(char) - 1
          const interval = degree(pitches, index)
          const actualRoot = id === "bass" && index % 4 !== 0 ? inRegister(chord.root, base - 5) : base
          const gate = id === "bass" ? (length === 1 ? 0.83 : 0.94) : id === "arp" ? 0.72 : 0.91
          add(start + j, length * gate, actualRoot + interval, velocity)
        }
      }
      return
    }
    switch (id) {
      case "harmony": {
        const pattern =
          v % 3 === 1
            ? [0, 6, 10]
            : v % 3 === 2 || style === "House"
              ? [0, 10]
              : style === "Funk"
                ? odd
                  ? [0, 5, 7, 10, 14]
                  : [0, 3, 7, 10, 14]
                : style === "Techno"
                  ? [2, 6, 10, 14]
                  : [0]
        const sustained = pattern.length === 1 && ["synth", "pad", "strings"].includes(part.instrument)
        const sameAsPrevious = i > 0 && song.progression[i] === song.progression[i - 1]
        if (sustained && sameAsPrevious) break
        let tie = 1
        if (sustained) while (song.progression[i + tie] === song.progression[i]) tie++
        pattern.forEach((t, index) => {
          const gap = (pattern[index + 1] ?? 16 * tie) - t
          const length = pattern.length <= 2 ? gap * 0.993 : gap * [0.76, 0.46, 0.61, 0.8, 0.44][index]
          const emphasis = pattern.length === 1 ? 0.81 : [0.88, 0.61, 0.76, 0.81, 0.59][index]
          voices.forEach((pitch, j) => {
            const weight = j === voices.length - 1 ? 1 : j === 0 ? 0.92 : 0.87
            add(start + t, length, pitch, emphasis * weight)
          })
        })
        break
      }
      case "bass": {
        const groove = part.instrument === "electric"
        if (style === "Disco" && v % 3 === 0) {
          // Long first note, two clipped answers and room for the backbeat.
          // The last pickup anticipates the fifth of the new root.
          const basic = [
            [0, 2.64, 0.94],
            [3, 1.13, 0.91],
            [6, 1.14, 0.97],
          ]
          const pickup = last
            ? [
                [12, 0.87, 0.87],
                [13, 2.73, 0.85],
              ]
            : odd
              ? [
                  [13, 1.17, 0.93],
                  [15, 0.86, 0.81],
                ]
              : [
                  [11, 1.12, 0.84],
                  [13, 1.18, 0.94],
                  [15, 0.82, 0.83],
                ]
          for (const [t, length, accent] of [...basic, ...pickup]) {
            const fifth = inRegister(next.bass + 7, root - 5)
            const walk =
              last && t === 13 && chord.bass !== next.bass
                ? root + figurePitches(chord, chords)[3] - 12
                : root
            const pitch = t === 15 && odd && chord.bass !== next.bass ? fifth : walk
            add(start + t, length, pitch, accent)
          }
          break
        }
        const sequence = bassSteps[style]
        const pitches = [0, 12, 0, 7, 12, 0, 7, 12, 10, 0]
        sequence.forEach((t, j) => {
          let interval = pitches[(j + v * 2 + odd) % pitches.length]
          if (t % 8 === 0) interval = 0
          if (interval === 10) interval = chord.tones[3] ?? chord.tones[1]
          if (interval === 7) interval = chord.tones[2]
          if (style === "Techno" || style === "Ambient") interval = v % 2 && j === 2 ? 12 : 0
          const pitch = t === 15 && chord.root !== next.root ? inRegister(next.bass - 1, 31) : root + interval
          const ghost = groove && (t === 7 || t === 11)
          const gap = (sequence[j + 1] ?? 16) - t
          const gate = ghost ? 0.44 : soft ? 0.91 : groove ? (t % 4 === 0 ? 0.77 : 0.56) : 0.76
          add(start + t, gap * gate, pitch, ghost ? 0.36 : t % 4 === 0 ? 0.97 : t % 2 === 0 ? 0.8 : 0.68)
        })
        break
      }
      case "piano": {
        const pattern = v % 3 === 1 ? [0, 2, 5, 8, 11, 14] : v % 3 === 2 ? [0, 4, 7, 10, 12] : keys[style]
        const accents = odd ? [0.8, 0.84, 0.64, 0.76, 0.87, 0.61] : [0.91, 0.73, 0.81, 0.66, 0.85, 0.73]
        pattern.forEach((t, j) => {
          const space = (pattern[j + 1] ?? 16) - t
          const width = Math.min(space * (soft ? 0.91 : odd ? 0.65 : 0.77), soft ? 8 : 2.39)
          const level = accents[j % accents.length]
          voices.forEach((p, k) =>
            add(start + t, width, p, level * (k === voices.length - 1 ? 1.02 : k === 0 ? 0.94 : 0.89)),
          )
        })
        break
      }
      case "arp": {
        const tones = voiceChord(chord, 71)
        const crystal = part.instrument === "bell" && !soft
        const shape = crystal && v % 4 === 0 ? [0, 2, 3, 4, 6, 5, 3, 1] : arpShapes[v % arpShapes.length]
        const stride = soft ? 2 : 1
        for (let t = 0; t < 16; t += stride) {
          const turn = odd && t >= 8
          const index = shape[(t / stride + (turn ? 2 : 0)) % shape.length]
          const accent = [0.84, 0.49, 0.61, 0.68, 0.53, 0.74, 0.56, 0.45][(t / stride) % 8]
          if (!soft && last && t === 15) continue
          add(start + t, stride * (soft ? 0.91 : 0.61), degree(tones, index), accent * (crystal ? 1.09 : 1))
        }
        break
      }
      case "percussion": {
        const shaker = part.instrument === "shaker"
        for (let t = 0; t < 16; t += soft ? 4 : 1) {
          if (v % 2 && t % 8 === 0) continue
          // The returning stroke of the wrist lands between the accents.
          if (!shaker && t % 2 && (t % 4 === 3 || (odd && t === 9))) continue
          const hand = t % 4 === 2 ? 0.97 : t % 4 === 0 ? (t % 8 === 0 ? 0.43 : 0.32) : shaker ? 0.34 : 0.27
          add(start + t, shaker ? 0.84 : 1.45, shaker ? 70 : 54, hand)
        }
        break
      }
      case "drums": {
        const kicks =
          style === "Funk" || v % 3 === 1
            ? [0, 3, 6, 10, 12]
            : soft || v % 3 === 2
              ? [0, 6, 10]
              : [0, 4, 8, 12]
        for (const t of kicks) add(start + t, 1.8, 36, t % 4 ? 0.81 : 0.99)
        for (const t of style === "Ambient" ? [8] : [4, 12]) add(start + t, 1.5, 38, t === 4 ? 0.9 : 0.97)
        const stride = style === "Funk" ? 1 : style === "Ambient" ? 4 : 2
        for (let t = 0; t < 16; t += stride) {
          const open = t % 8 === 6 && !soft && (!isLive || t === 14 || odd)
          add(
            start + t,
            open ? 1.8 : 0.65,
            open ? 46 : 42,
            open
              ? 0.58
              : t % 4 === 2
                ? 0.78
                : t % 2 === 0
                  ? style === "Disco"
                    ? t % 8 === 4
                      ? 0.28
                      : 0.47
                    : 0.56
                  : 0.35,
          )
        }
        if (isLive && !soft) {
          if (style === "Disco") {
            if (odd) add(start + 9, 0.69, 38, 0.61)
            if (last) {
              add(start + 14, 0.72, 38, 0.69)
              add(start + 15, 0.79, 38, 0.57)
            } else if (!odd) add(start + 1, 0.48, 42, 0.35)
          } else {
            add(start + (odd ? 7 : 11), 0.6, 38, 0.26)
            if (last) {
              add(start + 13, 0.75, 38, 0.43)
              add(start + 15, 0.97, 41, 0.63)
            }
          }
          if (i === 0) add(0, 6, 49, 0.33)
        }
      }
    }
  }
  chords.forEach(bar)
  addLeftHand(song, id, chords, notes)
  return notes.sort((a, b) => a.at - b.at || a.pitch - b.pitch)
}

// As above, every field read by feel() must be listed.
function perform(song: Song, id: TrackId) {
  const notes = arrangeTrack(song, id)
  const { instrument, octave } = song.tracks[id]
  const key = [notes, song.progression, song.style, song.bpm, song.swing, instrument, octave]
  return remember(played, id, key, () => feel(song, id, notes))
}

// Deterministic timing and touch. Each gesture shares a pulse, with a small
// spread between the fingers. MIDI, the scene and both audio paths use it.
function feel(song: Song, id: TrackId, notes: Note[]) {
  const part = song.tracks[id]
  const acoustic = part.instrument === "live"
  const keyboard = id === "piano" || id === "harmony"
  const grid = part.instrument === "machine" || song.style === "Techno"
  const soft = song.style === "Lo-fi"
  const timing = song.bpm / 60000
  const loop = loopBeats(song)
  let finger = 0
  // A cymbal cannot be both open and closed on the same stroke. Keep the
  // written lanes independent so removing an open hit restores the closed one.
  if (id === "drums") {
    const open = new Set(notes.filter((n) => n.pitch === 46).map((n) => n.at))
    if (open.size) notes = notes.filter((n) => n.pitch !== 42 || !open.has(n.at))
  }
  return notes
    .map((note, index) => {
      const step = Math.round(note.at * 4)
      finger = index && note.at === notes[index - 1].at ? finger + 1 : 0
      const noise = Math.sin(9.327 * step + note.pitch * 2.19 + 1.7)
      const group = Math.sin(17.91 * step + 1.1)
      const swing = step % 2 ? song.swing * 0.14 : 0
      let shift = 0
      let level = 1
      if (!grid) {
        if (keyboard) {
          shift = (id === "piano" ? 6 : 2) + group * 2.9 + finger * (1.9 + group * 0.6)
          level = 1 + noise * 0.047 + group * 0.028
        } else if (id === "bass" && part.instrument === "electric") {
          shift = (soft ? 16 : 7) + noise * 3.9 + (step % 4 ? 5 : 0)
          level = 1 + noise * 0.032
        } else if (id === "percussion") {
          shift = group * 5.7 + (step % 2 === 0 ? -4 : 1)
          level = 1 + noise * 0.14
        } else if (id === "drums" && acoustic) {
          const snare = note.pitch === 38 || note.pitch === 37
          const hat = note.pitch === 42 || note.pitch === 46
          shift = snare
            ? (soft ? 24 : song.style === "Funk" ? 11 : 6) + group * 3.4
            : hat
              ? noise * 4
              : noise * 1.6
          level = 1 + noise * (hat ? 0.12 : snare ? 0.061 : 0.027)
          if (hat && step % 8 === 2) level *= 1.08
        } else if (id === "lead" || id === "arp") {
          shift = part.notes ? 0 : noise * 3 + 3
          level = part.notes ? 1 : 1 + noise * 0.053
        }
      }
      const at = clamp(note.at + swing + shift * timing, 0, loop - 0.01)
      return {
        ...note,
        at,
        pitch: clamp(note.pitch + (isPitched(id) ? part.octave * 12 : 0), 12, 119),
        length: Math.min(note.length, loop - at),
        velocity: clamp(note.velocity * level, 0.01, 1),
      }
    })
    .sort((a, b) => a.at - b.at || a.pitch - b.pitch)
}

const silence: Note[] = []
export function score(song: Song): Score {
  const result = {} as Score
  for (const id of trackIds) result[id] = audible(song, id) ? perform(song, id) : silence
  return result
}

// A short excerpt preserves the player's dynamics, chord spread, octave
// and sung expression. Move the first attack to zero, skipping any rest.
export function auditionNotes(song: Song, id: TrackId, beat: number, selected?: Note): Note[] {
  if (id === "vocal") return []
  const beatsPerSecond = song.bpm / 60
  if (selected) {
    const pitch = selected.pitch + (isPitched(id) ? song.tracks[id].octave * 12 : 0)
    return [
      {
        ...selected,
        pitch: clamp(pitch, 12, 119),
        at: 0,
        length: Math.min(selected.length, 1.25 * beatsPerSecond),
      },
    ]
  }
  const notes = perform(song, id)
  if (!notes.length) return []
  const bar = Math.floor(beat / 4) * 4
  const start = (notes.find((n) => n.at >= bar - 0.045) ?? notes[0]).at
  const stop = start + Math.min(1.95, 1.15 * beatsPerSecond)
  return notes
    .filter((n) => n.at >= start && n.at < stop)
    .map((n) => ({
      ...n,
      at: n.at - start,
      length: Math.min(n.length, start + 1.45 * beatsPerSecond - n.at),
    }))
}
