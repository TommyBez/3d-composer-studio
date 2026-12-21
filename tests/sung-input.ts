import { frequency } from "../src/music/theory.ts"

export const pitches = [55, 59, 62, 64, 62, 60, 59, 55, 57, 60, 64, 62]
export function melody(rate = 48000, leadIn = 0) {
  const pcm = new Float32Array(Math.round((8 + leadIn) * rate))
  for (const [i, n] of pitches.entries()) {
    const at = Math.round((leadIn + i / 2) * rate)
    let phase = 0
    for (let j = 0; j < rate * 0.438; j++) {
      const t = j / rate
      const midi = n + 0.062 * Math.sin(2 * Math.PI * 5.2 * t) - 0.31 * Math.exp(-t * 40)
      phase += (frequency(midi) * Math.PI * 2) / rate
      const tone =
        Math.sin(phase) + 0.43 * Math.sin(phase * 2) + 0.18 * Math.sin(phase * 3) + 0.08 * Math.sin(phase * 4)
      pcm[at + j] = 0.21 * tone * Math.min(1, t / 0.024) * Math.min(1, (0.438 - t) / 0.047)
    }
  }
  return pcm
}
