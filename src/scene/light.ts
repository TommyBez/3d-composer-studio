import type { Song } from "../music/session.ts"
import { chordAt, clamp, mod } from "../music/theory.ts"

// The light at the end of the tunnel takes its hue from the harmony. Keys that
// are a fifth apart have neighbouring hues, and a minor one has that of the major
// with the same notes. The chords of a song only turn it a little around that of
// its key: one colour at a time, never a rainbow. From C, then G, D, A…
const hues = [250, 270, 290, 318, 350, 20, 45, 70, 165, 185, 205, 228]

// Two colours for each bar: the heart of the light, and what it becomes as it
// falls on the wall. Red, green and blue of the first, then of the second.
const songs = new WeakMap<string[], Float32Array>()
function huesOf(progression: string[]) {
  const cached = songs.get(progression)
  if (cached) return cached
  const chords = progression.map((name) => {
    const { root, tones } = chordAt(name)
    const minor = tones.includes(3)
    return { minor, place: mod((root + (minor ? 3 : 0)) * 7, 12) }
  })
  const home = chords[0].place
  const result = new Float32Array(chords.length * 6)
  chords.forEach(({ minor, place }, bar) => {
    const hue = hues[home] + (mod(place - home + 6, 12) - 6) * 9 + (minor ? -4 : 4)
    result.set(rgb(minor ? 0.66 : 0.7, 0.1, hue), bar * 6)
    result.set(rgb(minor ? 0.4 : 0.43, 0.115, hue), bar * 6 + 3)
  })
  songs.set(progression, result)
  return result
}

// From lightness, chroma and hue as the eye measures them.
function rgb(lightness: number, chroma: number, hue: number) {
  const a = chroma * Math.cos((hue * Math.PI) / 180)
  const b = chroma * Math.sin((hue * Math.PI) / 180)
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((c) => {
    const linear = clamp(c, 0, 1)
    return linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055
  })
}

export type Light = { core: Float32Array; deep: Float32Array; level: number }
export const newLight = (): Light => ({ core: new Float32Array(3), deep: new Float32Array(3), level: 0 })

// The light at an instant of the loop. It passes from a chord to the next in
// half a beat, swells with each of them, and with the kick when it is playing.
export function lightAt(out: Light, song: Song, beat: number, kick: number, power: number) {
  const bars = song.progression.length
  const colors = huesOf(song.progression)
  const bar = Math.floor(mod(beat, bars * 4) / 4)
  const into = mod(beat, 4)
  const before = mod(bar - 1, bars)
  const turn = clamp(into / 0.5, 0, 1)
  const mix = turn * turn * (3 - 2 * turn)
  for (let i = 0; i < 3; i++) {
    out.core[i] = colors[before * 6 + i] * (1 - mix) + colors[bar * 6 + i] * mix
    out.deep[i] = colors[before * 6 + 3 + i] * (1 - mix) + colors[bar * 6 + 3 + i] * mix
  }
  const swell = Math.exp(-into * 0.9) * mix + Math.exp(-(into + 4) * 0.9) * (1 - mix)
  out.level = 1 + power * (0.3 * swell + 0.28 * kick - 0.1)
}
