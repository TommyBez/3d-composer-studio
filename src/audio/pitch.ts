import { midiPitch } from "../music/theory.ts"
import type { PitchFrame } from "../voice/melody.ts"
import { biquad } from "./polish.ts"

// The pitch of a whole recorded take, after Boersma's method: every frame
// proposes several periods, or none, and the smoothest path through all of
// them wins. Breathy, low and creaky syllables stay on the melody, where a
// frame-by-frame decision would drop them or jump an octave.

const lowest = 62
const highest = 1100
const candidates = 8
const costs = { voicing: 0.4, silence: 0.02, octave: 0.015, jump: 0.35, change: 0.12 }

type Candidate = { hz: number; strength: number; clarity: number }

function smoothest(proposals: Candidate[][]) {
  let totals: number[] = []
  const origins = proposals.map((found, i) => {
    const previous = proposals[i - 1] ?? []
    const from: number[] = []
    totals = found.map((next, n) => {
      let best = previous.length ? -Infinity : 0
      for (const [k, last] of previous.entries()) {
        const cost =
          !last.hz && !next.hz
            ? 0
            : !last.hz || !next.hz
              ? costs.change
              : costs.jump * Math.abs(Math.log2(last.hz / next.hz))
        if (totals[k] - cost > best) {
          best = totals[k] - cost
          from[n] = k
        }
      }
      return next.strength + best
    })
    return from
  })
  let k = totals.indexOf(Math.max(...totals))
  const path: Candidate[] = []
  for (let i = proposals.length - 1; i >= 0; i--) {
    path.push(proposals[i][k])
    k = origins[i][k]
  }
  return path.reverse()
}

export function trackPitch(samples: Float32Array, rate: number): PitchFrame[] {
  const factor = Math.max(1, Math.floor(rate / 11000))
  let input = biquad(samples, rate, "highpass", 55)
  if (factor > 1)
    for (const q of [0.54, 1.31]) input = biquad(input, rate, "lowpass", (0.4 * rate) / factor, q)
  const data = Float32Array.from({ length: Math.floor(input.length / factor) }, (_, i) => input[i * factor])
  const slow = rate / factor
  const size = Math.round((3 * slow) / lowest)
  const longest = Math.min(Math.ceil(slow / lowest), size - 2)
  const shortest = Math.floor(slow / highest)
  const window = Float64Array.from(
    { length: size },
    (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / size),
  )
  const correlate = (x: Float64Array, lag: number) => {
    let sum = 0
    for (let i = lag; i < size; i++) sum += x[i] * x[i - lag]
    return sum
  }
  // Dividing by the window's own correlation removes its taper.
  const taper = Float64Array.from(
    { length: longest + 2 },
    (_, lag) => correlate(window, lag) / correlate(window, 0),
  )
  const hop = Math.round(slow * 0.01)
  const loudest = data.reduce((peak, x) => Math.max(peak, Math.abs(x)), 1e-9)
  const frame = new Float64Array(size)
  const r = new Float64Array(longest + 2)

  const proposals: Candidate[][] = []
  const levels: number[] = []
  for (let center = 0; center < data.length; center += hop) {
    const start = center - (size >> 1)
    let mean = 0
    for (let i = 0; i < size; i++) mean += data[start + i] ?? 0
    mean /= size
    let peak = 0,
      power = 0
    for (let i = 0; i < size; i++) {
      const x = (data[start + i] ?? 0) - mean
      peak = Math.max(peak, Math.abs(x))
      frame[i] = x * window[i]
      power += frame[i] * frame[i]
    }
    levels.push(Math.sqrt(power / size))
    // Silence proposes "unvoiced" with more confidence.
    const quiet = Math.max(0, 2 - peak / loudest / (costs.silence / (1 + costs.voicing)))
    const found: Candidate[] = [{ hz: 0, strength: costs.voicing + quiet, clarity: 0 }]
    if (power > 1e-12) {
      for (let lag = shortest - 1; lag <= longest + 1; lag++)
        r[lag] = correlate(frame, lag) / power / taper[lag]
      for (let lag = shortest; lag <= longest; lag++) {
        const a = r[lag - 1],
          b = r[lag],
          c = r[lag + 1]
        if (b < 0.3 || b < a || b <= c) continue
        const offset = (0.5 * (a - c)) / (a - 2 * b + c)
        const clarity = Math.min(1, b - 0.25 * (a - c) * offset)
        const hz = slow / (lag + offset)
        found.push({
          hz,
          clarity,
          strength: clarity + costs.octave * Math.log2(hz / lowest),
        })
      }
      found.sort((x, y) => (y.hz ? y.strength : 9) - (x.hz ? x.strength : 9))
      found.length = Math.min(found.length, candidates)
    }
    proposals.push(found)
  }
  // A first pass finds the range of this singer, the second stays inside it.
  // Without it the hiss of an "s" can pass for a very high note.
  const sung = smoothest(proposals).flatMap(({ hz, clarity }) => (hz && clarity > 0.7 ? [hz] : []))
  const middle = sung.sort((x, y) => x - y)[sung.length >> 1]
  const within = ({ hz }: Candidate) => !hz || !middle || (hz > middle / 2.4 && hz < middle * 2.7)
  const steps = smoothest(proposals.map((found) => found.filter(within)))
  return steps.map(({ hz, clarity }, i) => ({
    time: (i * hop) / slow,
    level: levels[i],
    pitch: hz ? midiPitch(hz) : 0,
    clarity,
  }))
}
