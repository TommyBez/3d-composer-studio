import { loopBeats, secondsPerBeat, type Song } from "../music/session.ts"
import { clamp, mod } from "../music/theory.ts"

// In a playing score the sky, specular reflections, clock and travelling
// rings all turn an integer number of times per loop. For very short clips
// a slow sway avoids a fast flash of colour on each return to bar one.
export function lighting(song: Song, beat: number, time: number, power: number) {
  const length = loopBeats(song)
  const seconds = length * secondsPerBeat(song)
  const cycle = mod(beat, length) / length
  const turn = cycle * 2 * Math.PI
  const tide = turn * Math.max(1, Math.round(seconds / 10))
  const travel = clamp(seconds / 7.5, 0.18, 1)
  const idle = 1 - power
  const warmth = (0.5 - 0.5 * Math.cos(tide)) * travel
  const drift =
    0.6 +
    (0.58 * Math.sin(tide) + 0.23 * Math.sin(2 * tide + 0.38)) * travel +
    0.32 * idle * Math.sin(time * 0.17)
  const spin =
    seconds >= 4 ? turn * Math.round((seconds * 0.82 + length * 0.22) / (2 * Math.PI)) : Math.sin(turn) * 0.23
  return {
    warmth,
    drift,
    spin: spin + 0.51 * idle * Math.sin(time * 0.61),
    phase: cycle,
    glint: turn * Math.round(length / 9) + 0.6 * idle * Math.sin(time * 0.39),
  }
}
