import { faderPosition, fromDb } from "../../levels.ts"

// Faders and meters of the desk share the scale of the fader: a level and a
// volume at the same height are the same number of dB.
export const travel = (db: number) => faderPosition(fromDb(db))
export const marks = [0, -3, -6, -12, -24, -48]

// Below this nothing can be seen any more.
const floor = -72

// Jumps up with the sound and falls 20 dB a second. The highest level of the
// last second and a half stays marked.
export type Needle = { level: number; peak: number; held: number }
export const needle = (): Needle => ({ level: -Infinity, peak: -Infinity, held: 0 })

// Returns whether the needle is still on its way.
export function swing(own: Needle, db: number, now: number, elapsed: number) {
  const fall = elapsed / 50
  own.level = Math.max(db > floor ? db : -Infinity, own.level - fall)
  if (own.level >= own.peak) {
    own.peak = own.level
    own.held = now
  } else if (now - own.held > 1500) own.peak = Math.max(own.level, own.peak - fall)
  if (own.level < floor) own.level = -Infinity
  if (own.peak < floor) own.peak = -Infinity
  return own.peak > floor
}
