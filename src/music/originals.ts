import { degree, figurePitches } from "./voicing.ts"
import { isDrummer, isFingered, isSustained, type Player } from "./technique.ts"
import { entry, type SynthSound } from "./catalog.ts"
import type { Style } from "./session.ts"
import { inRegister, voiceChord, type Chord } from "./theory.ts"

// The arrangements of the six original styles. They are written in code and
// not as patterns, and old songs count on every note: do not retouch them.
const keys: Partial<Record<Style, number[]>> = {
  Disco: [0, 3, 6, 9, 12, 14],
  House: [0, 3, 6, 10, 12, 14],
  Funk: [2, 4, 7, 10, 13, 15],
  "Lo-fi": [0, 6, 11],
  Techno: [2, 6, 10, 14],
  Ambient: [0, 9],
}
const bassSteps: Partial<Record<Style, number[]>> = {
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

// One bar of a part.
interface Bar extends Player {
  i: number
  start: number
  chord: Chord
  next: Chord
  // Every other bar answers the previous one.
  odd: number
  last: boolean
  style: Style
  soft: boolean
  v: number
}

function harmony({ i, start, hands, odd, style, v, channel, song, add }: Bar) {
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
  const sustained =
    pattern.length === 1 && (channel.instrument === "synth" || isSustained(channel.instrument))
  const { progression } = song
  if (sustained && i > 0 && progression[i] === progression[i - 1]) return
  let tie = 1
  if (sustained) while (progression[i + tie] === progression[i]) tie++
  const voices = hands[i]
  pattern.forEach((t, index) => {
    const gap = (pattern[index + 1] ?? 16 * tie) - t
    const length = pattern.length <= 2 ? gap * 0.993 : gap * [0.76, 0.46, 0.61, 0.8, 0.44][index]
    const emphasis = pattern.length === 1 ? 0.81 : [0.88, 0.61, 0.76, 0.81, 0.59][index]
    voices.forEach((pitch, j) => {
      const weight = j === voices.length - 1 ? 1 : j === 0 ? 0.92 : 0.87
      add(start + t, length, pitch, emphasis * weight)
    })
  })
}

function bass({ start, chord, next, chords, odd, last, style, soft, v, channel, add }: Bar) {
  const climbing = !["Disco", "Ambient", "Techno"].includes(style) || v % 3 !== 0
  const root = inRegister(chord.bass, channel.instrument === "sub" || climbing ? 28 : 33)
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
      const moves = chord.bass !== next.bass
      const walk = last && t === 13 && moves ? root + figurePitches(chord, chords)[3] - 12 : root
      add(start + t, length, t === 15 && odd && moves ? fifth : walk, accent)
    }
    return
  }
  const sequence = bassSteps[style]!
  const pitches = [0, 12, 0, 7, 12, 0, 7, 12, 10, 0]
  const groove = isFingered(channel.instrument)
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
}

function piano({ i, start, hands, odd, style, soft, v, add }: Bar) {
  const pattern = v % 3 === 1 ? [0, 2, 5, 8, 11, 14] : v % 3 === 2 ? [0, 4, 7, 10, 12] : keys[style]!
  const accents = odd ? [0.8, 0.84, 0.64, 0.76, 0.87, 0.61] : [0.91, 0.73, 0.81, 0.66, 0.85, 0.73]
  const voices = hands[i]
  pattern.forEach((t, j) => {
    const space = (pattern[j + 1] ?? 16) - t
    const width = Math.min(space * (soft ? 0.91 : odd ? 0.65 : 0.77), soft ? 8 : 2.39)
    const level = accents[j % accents.length]
    voices.forEach((p, k) =>
      add(start + t, width, p, level * (k === voices.length - 1 ? 1.02 : k === 0 ? 0.94 : 0.89)),
    )
  })
}

function arp({ start, chord, odd, last, soft, v, channel, add }: Bar) {
  const tones = voiceChord(chord, 71)
  const crystal = channel.instrument === "bell" && !soft
  const shape = crystal && v % 4 === 0 ? [0, 2, 3, 4, 6, 5, 3, 1] : arpShapes[v % arpShapes.length]
  const stride = soft ? 2 : 1
  for (let t = 0; t < 16; t += stride) {
    const turn = odd && t >= 8
    const index = shape[(t / stride + (turn ? 2 : 0)) % shape.length]
    const accent = [0.84, 0.49, 0.61, 0.68, 0.53, 0.74, 0.56, 0.45][(t / stride) % 8]
    if (!soft && last && t === 15) continue
    add(start + t, stride * (soft ? 0.91 : 0.61), degree(tones, index), accent * (crystal ? 1.09 : 1))
  }
}

function percussion({ start, odd, soft, v, channel, add }: Bar) {
  const tambourine = channel.instrument === "tamb"
  const [hit] = entry(channel.instrument as SynthSound).hits!
  for (let t = 0; t < 16; t += soft ? 4 : 1) {
    if (v % 2 && t % 8 === 0) continue
    // The returning stroke of the wrist lands between the accents.
    if (tambourine && t % 2 && (t % 4 === 3 || (odd && t === 9))) continue
    const hand = t % 4 === 2 ? 0.97 : t % 4 === 0 ? (t % 8 === 0 ? 0.43 : 0.32) : tambourine ? 0.27 : 0.34
    add(start + t, tambourine ? 1.45 : 0.84, hit, hand)
  }
}

function drums({ i, start, odd, last, style, soft, v, channel, add }: Bar) {
  const drummer = isDrummer(channel.instrument)
  const kicks =
    style === "Funk" || v % 3 === 1 ? [0, 3, 6, 10, 12] : soft || v % 3 === 2 ? [0, 6, 10] : [0, 4, 8, 12]
  for (const t of kicks) add(start + t, 1.8, 36, t % 4 ? 0.81 : 0.99)
  for (const t of style === "Ambient" ? [8] : [4, 12]) add(start + t, 1.5, 38, t === 4 ? 0.9 : 0.97)
  const downbeat = (t: number) => (style === "Disco" ? (t % 8 === 4 ? 0.28 : 0.47) : 0.56)
  const stride = style === "Funk" ? 1 : style === "Ambient" ? 4 : 2
  for (let t = 0; t < 16; t += stride) {
    if (t % 8 === 6 && !soft && (!drummer || t === 14 || odd)) add(start + t, 1.8, 46, 0.58)
    else add(start + t, 0.65, 42, t % 4 === 2 ? 0.78 : t % 2 === 0 ? downbeat(t) : 0.35)
  }
  if (!drummer || soft) return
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

const parts = { harmony, bass, piano, arp, percussion, drums }

export function playOriginal(player: Player, role: keyof typeof parts) {
  const { chords, channel, song } = player
  chords.forEach((chord, i) =>
    parts[role]({
      ...player,
      i,
      start: i * 16,
      chord,
      next: chords[(i + 1) % chords.length],
      odd: (i + channel.variant) % 2,
      last: i === chords.length - 1,
      style: song.style,
      soft: song.style === "Lo-fi" || song.style === "Ambient",
      v: channel.variant,
    }),
  )
}
