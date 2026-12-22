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

const vowels = [
  [730, 1090, 2440],
  [530, 1840, 2480],
  [390, 1990, 2550],
  [570, 840, 2410],
]
export const errors = [-0.38, 0.31, -0.22, 0.42, 0.12, -0.41, 0.35, -0.3, 0.27, -0.36, 0.4, -0.18]
// A voice with formants, vibrato, wrong intonation, uneven dynamics, an "s"
// before some syllables and the noise of a room.
export function singer(rate = 48000, mistakes = errors) {
  const pcm = new Float32Array(8 * rate)
  let seed = 41
  const noise = () => (seed = (seed * 16807) % 2147483647) / 1073741824 - 1
  for (const [i, n] of pitches.entries()) {
    const at = Math.round((i / 2) * rate)
    const loud = [0.3, 0.07, 0.18][i % 3]
    let phase = 0
    let previous = 0
    for (let j = 0; j < rate * 0.44; j++) {
      const t = j / rate
      const midi = n + mistakes[i] + 0.25 * Math.sin(2 * Math.PI * 5.5 * t) * Math.min(1, t / 0.15)
      const hz = frequency(midi)
      phase += (hz * Math.PI * 2) / rate
      let tone = 0
      for (let h = 1; h * hz < 6000; h++) {
        const f = h * hz
        const resonance = vowels[i % 4].reduce(
          (sum, c, k) => sum + 1 / (1 + ((f - c) / (60 + 40 * k)) ** 2),
          0.02,
        )
        tone += (resonance / h ** 0.7) * Math.sin(h * phase)
      }
      const envelope = Math.min(1, t / 0.03) * Math.min(1, (0.44 - t) / 0.05)
      pcm[at + j] += loud * tone * envelope
    }
    if (i % 2)
      for (let j = 0; j < rate * 0.05; j++) {
        const x = noise()
        pcm[at - Math.round(rate * 0.05) + j] +=
          0.16 * (x - previous) * Math.sin((Math.PI * j) / (rate * 0.05))
        previous = x
      }
  }
  return pcm.map((x) => x + 0.0012 * noise())
}
