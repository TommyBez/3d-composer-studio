import { clamp } from "../music/theory.ts"

export const toDb = (gain: number) => 20 * Math.log10(gain)
export const fromDb = (db: number) => 10 ** (db / 20)

// The travel of a fader for a gain up to 1: halfway down is -12 dB, so that the
// range one mixes in takes most of it.
export const faderGain = (position: number) => clamp(position, 0, 1) ** 2
export const faderPosition = (gain: number) => Math.sqrt(clamp(gain, 0, 1))

export function showDb(db: number, digits = 1) {
  if (!(db > -96)) return "-∞"
  const text = db.toFixed(digits)
  return +text > 0 ? "+" + text : +text === 0 ? (0).toFixed(digits) : text
}
export const showPan = (pan: number) => {
  const n = Math.round(Math.abs(pan) * 100)
  return n === 0 ? "C" : n + (pan < 0 ? " L" : " R")
}
export const showPercent = (value: number) => Math.round(value * 100) + "%"

// What the meters draw with, as in tokens.css. Asking the page for its colours
// has it laid out on the spot, even before it is shown for the first time.
export const inks = {
  ground: "#212127",
  edge: "#32323b",
  text: "#f3f2ef",
  taken: "#b4b3bc",
  good: "#46c98b",
  warm: "#f4b740",
  hot: "#ff5a52",
}

// Height of a level on a meter from -60 to 0 dB. Like the meters of a console,
// the last 20 dB take more than half of it.
const marks = [
  [-60, 0],
  [-40, 0.15],
  [-30, 0.27],
  [-20, 0.44],
  [-10, 0.68],
  [0, 1],
]
export function meterHeight(db: number) {
  if (!(db > marks[0][0])) return 0
  for (let i = 1; i < marks.length; i++) {
    const [from, low] = marks[i - 1]
    const [to, high] = marks[i]
    if (db <= to) return low + ((db - from) / (to - from)) * (high - low)
  }
  return 1
}
