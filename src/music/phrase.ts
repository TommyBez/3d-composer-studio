import { styleInfo, type Note, type Style } from "./session.ts"
import { mod, type Chord } from "./theory.ts"

// The manual variation button works even without a model. Explicit clips
// from voice, the editor and the composer always take precedence. The other
// styles bring their rhythms in the groove.
const entrances: Partial<Record<Style, number[][]>> = {
  Disco: [
    [0, 6, 9, 12, 14],
    [0, 3, 6, 10],
  ],
  House: [
    [2, 5, 8, 10, 14],
    [2, 5, 7, 10],
  ],
  Funk: [
    [0, 3, 5, 7, 12, 14],
    [2, 5, 8, 11, 13],
  ],
  "Lo-fi": [
    [0, 7, 10, 14],
    [0, 5, 9],
  ],
  Techno: [
    [2, 5, 10, 13, 14],
    [2, 5, 7, 10],
  ],
  Ambient: [
    [0, 10],
    [2, 8, 12],
  ],
}
const diatonic = [0, 2, 4, 5, 7, 9, 11]
export function scaleFor(chords: Chord[]) {
  // Infer the best shared collection, biasing equal scores to the first
  // chord's major or natural minor scale. Borrowed notes remain chord tones.
  const tonic = chords[0].root + (chords[0].tones.includes(3) ? 3 : 0)
  let score = -Infinity
  let scale = new Set<number>()
  for (let i = 0; i < 12; i++) {
    const pcs = new Set(diatonic.map((p) => mod(p + tonic + 7 * i, 12)))
    let weight = 0
    for (const c of chords)
      for (const interval of c.tones) {
        if (pcs.has(mod(c.root + interval, 12))) weight += interval === 0 ? 2 : 1
      }
    if (weight > score) {
      scale = pcs
      score = weight
    }
  }
  return scale
}

export function phrase(chords: Chord[], style: Style, variant: number): Note[] {
  const scale = scaleFor(chords)
  const { groove, calm } = styleInfo[style]
  const rhythm = groove?.lead ?? entrances[style]!
  const bars = chords.map((_, i) => rhythm[(i + Math.floor(variant / 4)) % rhythm.length])
  // A loop too short to leave the rest behind would be silent.
  if (!bars.some((bar) => bar.length)) bars[0] = rhythm.find((bar) => bar.length)!
  const line: Note[] = []
  const contours = [
    [0, -2, -4, -1, 2, 4],
    [0, 3, 5, 2, -1, -3],
    [0, -4, -2, 3, 1, -1],
    [0, 2, 0, -3, -5, -3],
  ]
  const shape = contours[variant % 4]
  const anchor = variant < 4 ? 76 : variant < 8 ? 71 : 78
  for (const [i, chord] of chords.entries()) {
    const reply = i % 2 === 1
    const final = i === chords.length - 1
    const group = i % 4
    const accent = group === 2 ? 2 : reply ? -2 : 0
    const strong = new Set(chord.tones.map((t) => mod(chord.root + t, 12)))
    const steps = bars[i]
    for (const [j, t] of steps.entries()) {
      const gap = (steps[j + 1] ?? 16) - t
      const end = j === steps.length - 1
      const cadence = final && end
      const pickup = j > 0 && !end && gap <= 3 && t % 4 !== 0
      const previous = line.at(-1)?.pitch
      // An answer inverts the opening contour. At the end of the phrase,
      // favour a note that resolves by a step or common tone into the repeat.
      const target =
        cadence && line.length
          ? line[0].pitch - 2
          : anchor + accent + (reply ? -1 : 1) * shape[j % shape.length]
      let pitch = 0,
        best = Infinity
      for (let candidate = 62; candidate <= 86; candidate++) {
        const pc = candidate % 12
        const direct = strong.has(pc)
        if (!direct && (!pickup || !scale.has(pc))) continue
        const delta = previous === undefined ? 0 : candidate - previous
        const leap = Math.max(0, Math.abs(delta) - 4)
        const repetition = delta === 0 && previous !== undefined ? 12 : 0
        const dissonance = !direct && (strong.has(mod(pc - 1, 12)) || strong.has((pc + 1) % 12)) ? 1.3 : 0
        const cost = (candidate - target) ** 2 + leap ** 2 * 3 + repetition + dissonance
        if (cost < best) {
          best = cost
          pitch = candidate
        }
      }
      const breathe = end && (reply || final)
      const gate = groove?.gate ?? (calm ? 0.91 : style === "Funk" ? 0.58 : pickup ? 0.96 : 0.81)
      const length = breathe ? Math.max(1, gap - (calm ? 2 : 1.75)) : gap * gate
      const velocity =
        (j === 0 ? 0.85 : pickup ? 0.63 : gap >= 4 ? 0.86 : 0.77) +
        0.035 * Math.sin((i + 1) * 1.17 + j * 0.94)
      line.push({ at: i * 4 + t / 4, pitch, velocity, length: length / 4 })
    }
  }
  return line
}
