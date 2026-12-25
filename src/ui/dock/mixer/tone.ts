import { clamp } from "../../../music/theory.ts"

// What a tone control does to every frequency, in dB. The shapes are those of
// the usual filters of second order, before they are made digital.
export type Band = { kind: "low" | "bell" | "high"; hz: number; q: number }

const size = (re: number, im: number) => re * re + im * im

export function response({ kind, hz, q }: Band, db: number, at: number) {
  if (!db) return 0
  const a = 10 ** (db / 40)
  const w = at / hz
  if (kind === "bell") return 10 * Math.log10(size(1 - w * w, (w * a) / q) / size(1 - w * w, w / (a * q)))
  const slope = (Math.sqrt(a) / q) * w
  // A shelf and its mirror image: only the end that moves is different.
  const [near, far] = [size(a - w * w, slope), size(1 - a * w * w, slope)]
  return 20 * Math.log10(a) + 10 * Math.log10(kind === "low" ? near / far : far / near)
}

// A point of a logarithmic axis from 20 Hz to 20 kHz.
export const frequencyAt = (x: number) => 20 * 1000 ** x
export const placeOf = (hz: number) => clamp(Math.log(hz / 20) / Math.log(1000), 0, 1)

// The curve of some bands as a line from left to right, `points` heights in dB.
export const curve = (bands: readonly Band[], gains: readonly number[], points: number) =>
  Array.from({ length: points }, (_, i) => {
    const at = frequencyAt(i / (points - 1))
    return bands.reduce((sum, band, b) => sum + response(band, gains[b], at), 0)
  })

// Of a track, up to 12 dB, and of the whole song, up to 6.
export const stripBands: readonly Band[] = [
  { kind: "low", hz: 120, q: 0.7 },
  { kind: "bell", hz: 1000, q: 0.7 },
  { kind: "high", hz: 8000, q: 0.7 },
]
export const masterBands: readonly Band[] = [
  { kind: "low", hz: 100, q: 0.7 },
  { kind: "bell", hz: 900, q: 0.5 },
  { kind: "high", hz: 9000, q: 0.7 },
]
