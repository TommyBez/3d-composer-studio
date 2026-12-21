import type { PianoPattern, Song } from "../music/session.ts"
import { loopBeats, secondsPerBeat } from "../music/session.ts"
import { clamp, mod } from "../music/theory.ts"
import type { VocalNote } from "./melody.ts"

export type Strike = { start: number; level: number; duration: number }

// A consonant can restart a syllable without a pitch change or even a
// complete moment of silence. Track the onset in three frequency bands.
export function detectStrikes(data: Float32Array, rate: number, notes: VocalNote[]): Strike[] {
  if (!notes.length) return []
  const pitches = notes.map((n) => n.midi).sort((a, b) => a - b)
  const center = pitches[pitches.length >> 1]
  // Preserve actual melodic lines on the piano.
  if (
    pitches.filter((n) => Math.abs(center - n) > 1.65).length > pitches.length * 0.18 ||
    pitches.at(-1)! - pitches[0] > 3.15
  )
    return []
  const hop = Math.round(rate * 0.005)
  const time = hop / rate
  const n = Math.floor(data.length / hop)
  const low = 1 - Math.exp((-2 * Math.PI * 570) / rate)
  const high = 1 - Math.exp((-2 * Math.PI * 2400) / rate)
  const bands = [new Float32Array(n), new Float32Array(n), new Float32Array(n)]
  const peaks = [0, 0, 0]
  let a = 0,
    b = 0
  for (let i = 0; i < n; i++) {
    let bass = 0,
      body = 0,
      top = 0
    for (let k = i * hop; k < (i + 1) * hop; k++) {
      const x = data[k]
      a += low * (x - a)
      b += high * (x - b)
      bass += a * a
      body += (b - a) ** 2
      top += (x - b) ** 2
    }
    bands[0][i] = Math.sqrt(bass)
    bands[1][i] = Math.sqrt(body)
    bands[2][i] = Math.sqrt(top)
    for (let j = 0; j < 3; j++) peaks[j] = Math.max(peaks[j], bands[j][i])
  }
  const energy = Float32Array.from(
    bands[0],
    (x, i) =>
      (0.1 * x) / (peaks[0] || 1) +
      (0.35 * bands[1][i]) / (peaks[1] || 1) +
      (0.55 * bands[2][i]) / (peaks[2] || 1),
  )
  const average = (start: number, size: number) => {
    let sum = 0
    for (let i = start; i < start + size; i++) sum += energy[i] || 0
    return sum / size
  }
  const strength = Float32Array.from(energy, (_, i) => {
    const history = average(i - 10, 9)
    const diff = average(i - 2, 4) - history
    return Math.max(0, diff * (0.5 + 0.092 / (history + 0.093)))
  })
  const hits: number[] = []
  for (let i = 1; i < n - 1; i++) {
    if (strength[i] < 0.095 || strength[i] < strength[i - 1] || strength[i] < strength[i + 1]) continue
    if (average(i - 1, 8) < 0.14) continue
    const t = i * time
    if (!notes.some((note) => t >= note.start - 0.133 && t < note.end + 0.08)) continue
    const previous = hits.at(-1)
    if (previous !== undefined && (i - previous) * time < 0.12) {
      if (strength[i] > strength[previous]) hits[hits.length - 1] = i
    } else hits.push(i)
  }
  const span = notes.at(-1)!.end - notes[0].start
  if (hits.length < 3 || hits.length < 0.7 * notes.length || hits.length > Math.ceil(span / 0.115) + 1)
    return []
  return hits.map((i, k) => {
    let end = i + 5
    const max = Math.min(n, hits[k + 1] ?? n, i + 100)
    const level = average(i - 1, 8)
    while (end < max && average(end, 5) > level * 0.32) end++
    return { start: Math.max(0, (i - 3) * time), level, duration: (end - i) * time }
  })
}

// Store performed chord attacks, not fixed pitches. Each cycle will voice
// them against the current harmony, including when a take starts mid-loop.
export function pianoPattern(
  hits: Strike[],
  song: Song,
  offset = 0,
  align = false,
): PianoPattern | undefined {
  if (hits.length < 2) return
  const unit = secondsPerBeat(song)
  const origin = align ? hits[0].start : 0
  const beats = loopBeats(song)
  const frames = hits
    .map((hit) => ({ ...hit, at: Math.round(((hit.start - origin) * 4) / unit) / 4 }))
    .filter((h) => h.at < beats)
  const last = frames.at(-1)
  if (!last) return
  const closes =
    frames.length >= 5 &&
    last.at > 0 &&
    last.at % 4 === 0 &&
    frames[0].at === 0 &&
    last.duration < unit * 1.35
  const period = closes ? last.at : Math.floor(last.at / 4) * 4 + 4
  const peak = Math.max(...frames.map((h) => h.level))
  const strokes: PianoPattern["strokes"] = []
  for (const [i, hit] of frames.entries()) {
    if (hit.at >= period) continue
    const gap = (frames[i + 1]?.at ?? period) - hit.at
    if (gap <= 0) continue
    const length = clamp((hit.duration / unit) * 0.82, 0.115, Math.min(0.94, gap * 0.87))
    const velocity = 0.42 + 0.496 * Math.sqrt(hit.level / Math.max(peak, 0.001))
    strokes.push({ at: mod(hit.at + offset, period), length, velocity })
  }
  if (strokes.length >= 2) return { period, strokes: strokes.sort((a, b) => a.at - b.at) }
}
