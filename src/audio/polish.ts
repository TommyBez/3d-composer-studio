import { clamp } from "../music/theory.ts"

// The channel strip of a recorded voice. It works offline on the whole take,
// so every threshold is relative to how this singer, at this distance from
// this microphone, actually sounds.

type Shape = "highpass" | "lowpass" | "peaking" | "highshelf"
export function biquad(input: Float32Array, rate: number, shape: Shape, hz: number, q = 0.707, db = 0) {
  const w = (2 * Math.PI * Math.min(hz, rate * 0.46)) / rate
  const cos = Math.cos(w)
  const alpha = Math.sin(w) / (2 * q)
  const a = 10 ** (db / 40)
  const root = 2 * Math.sqrt(a) * alpha
  const [b0, b1, b2, a0, a1, a2] =
    shape === "highpass"
      ? [(1 + cos) / 2, -1 - cos, (1 + cos) / 2, 1 + alpha, -2 * cos, 1 - alpha]
      : shape === "lowpass"
        ? [(1 - cos) / 2, 1 - cos, (1 - cos) / 2, 1 + alpha, -2 * cos, 1 - alpha]
        : shape === "peaking"
          ? [1 + alpha * a, -2 * cos, 1 - alpha * a, 1 + alpha / a, -2 * cos, 1 - alpha / a]
          : [
              a * (a + 1 + (a - 1) * cos + root),
              -2 * a * (a - 1 + (a + 1) * cos),
              a * (a + 1 + (a - 1) * cos - root),
              a + 1 - (a - 1) * cos + root,
              2 * (a - 1 - (a + 1) * cos),
              a + 1 - (a - 1) * cos - root,
            ]
  const output = new Float32Array(input.length)
  let x1 = 0,
    x2 = 0,
    y1 = 0,
    y2 = 0
  for (let i = 0; i < input.length; i++) {
    const x = input[i]
    const y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0
    x2 = x1
    x1 = x
    y2 = y1
    y1 = y
    output[i] = y
  }
  return output
}

const decibels = (gain: number) => 20 * Math.log10(Math.max(gain, 1e-6))
const amplitude = (db: number) => 10 ** (db / 20)
const hop = 0.005

// Level in decibels every five milliseconds, all channels together. The window
// spans several cycles of the lowest voice. A shorter one would follow each
// cycle and turn the gain itself into a rough, audible modulation.
function levels(channels: Float32Array[], rate: number, seconds = 0.045) {
  const step = rate * hop
  const half = Math.round((rate * seconds) / 2)
  const window = Float64Array.from(
    { length: 2 * half + 1 },
    (_, i) => 0.5 + 0.5 * Math.cos((Math.PI * (i - half)) / (half + 1)),
  )
  const length = channels[0].length
  return Float32Array.from({ length: Math.ceil(length / step) }, (_, k) => {
    const center = Math.round((k + 0.5) * step)
    let sum = 0,
      weight = 1e-12
    for (let i = Math.max(-half, -center); i <= half && center + i < length; i++) {
      const w = window[i + half]
      weight += w * channels.length
      for (const data of channels) sum += w * data[center + i] * data[center + i]
    }
    return decibels(Math.sqrt(sum / weight))
  })
}

// Mean power while someone is singing, ignoring the pauses.
function singingLevel(curve: Float32Array) {
  const mean = (values: Float32Array) =>
    10 * Math.log10(values.reduce((sum, db) => sum + 10 ** (db / 10), 0) / Math.max(1, values.length))
  const gate = mean(curve.filter((db) => db > -65)) - 12
  return mean(curve.filter((db) => db > gate))
}

// Attack and release in seconds, for a curve of gains in decibels.
function follow(target: Float32Array, down: number, up: number) {
  let state = target[0] ?? 0
  return target.map((value) => {
    state += (value - state) * (1 - Math.exp(-hop / (value < state ? down : up)))
    return state
  })
}

// Move a gain curve earlier: the take is already known, nothing arrives late.
const ahead = (curve: Float32Array, frames: number) =>
  curve.map((_, i) => curve[Math.min(curve.length - 1, i + frames)])

function applyGain(data: Float32Array, rate: number, curve: Float32Array): Float32Array {
  const size = rate * hop
  // Round the corners of the curve, or each of them would be a faint click.
  const at = (k: number) => curve[clamp(k, 0, curve.length - 1)]
  return data.map((x, i) => {
    const position = i / size - 0.5
    const k = Math.floor(position)
    const f = position - k
    const [a, b, c, d] = [
      (1 - f) ** 3 / 6,
      (3 * f ** 3 - 6 * f * f + 4) / 6,
      (-3 * f ** 3 + 3 * f * f + 3 * f + 1) / 6,
      f ** 3 / 6,
    ]
    return x * amplitude(a * at(k - 1) + b * at(k) + c * at(k + 1) + d * at(k + 2))
  })
}

// Lower the room between phrases without cutting the breaths off.
function quietPauses(data: Float32Array, rate: number) {
  const curve = levels([data], rate)
  const active = singingLevel(curve)
  const floor = [...curve].sort((a, b) => a - b)[Math.floor(curve.length * 0.08)]
  const threshold = Math.min(Math.max(floor + 9, active - 46), active - 24)
  const reduction = curve.map((db) => Math.max(-16, Math.min(0, (db - threshold) * 1.2)))
  return applyGain(data, rate, ahead(follow(reduction, 0.09, 0.006), 4))
}

// A hand on the fader: bring quiet words up and shouted ones down.
function rideLevel(data: Float32Array, rate: number) {
  const curve = levels([data], rate)
  const active = singingLevel(curve)
  const reach = Math.round(0.24 / hop)
  let gain = 0
  const ride = curve.map((_, i) => {
    let sum = 0,
      count = 0
    for (let j = Math.max(0, i - reach); j <= Math.min(curve.length - 1, i + reach); j++)
      if (curve[j] > active - 20) {
        sum += curve[j]
        count++
      }
    if (count > reach * 0.3) gain = clamp((active - 1 - sum / count) * 0.6, -6, 7)
    return gain
  })
  return applyGain(data, rate, follow(ride, 0.09, 0.09))
}

function compress(data: Float32Array, rate: number) {
  const curve = levels([data], rate)
  const threshold = singingLevel(curve) - 5
  const knee = 6
  const reduction = curve.map((db) => {
    const over = db - threshold
    const bent = over < -knee / 2 ? 0 : over > knee / 2 ? over : (over + knee / 2) ** 2 / (2 * knee)
    return -bent * (1 - 1 / 3)
  })
  return applyGain(data, rate, ahead(follow(reduction, 0.006, 0.09), 1))
}

// Average spectrum of sung passages, in five broad bands. Every microphone
// colors the voice: go halfway towards the balance of a finished vocal.
function balance(data: Float32Array, rate: number) {
  const band = (input: Float32Array, low: number, high: number) =>
    biquad(biquad(input, rate, "highpass", low), rate, "lowpass", high)
  const whole = levels([data], rate)
  const active = singingLevel(whole)
  const measure = (low: number, high: number) => {
    const curve = levels([band(data, low, high)], rate).filter((_, i) => whole[i] > active - 15)
    return 10 * Math.log10(curve.reduce((sum, db) => sum + 10 ** (db / 10), 0) / Math.max(1, curve.length))
  }
  const body = measure(400, 1000)
  function correction(low: number, high: number, wanted: number, most: number) {
    if (high > rate * 0.46) return 0
    const found = measure(low, high) - body
    // An empty band holds only noise. There is nothing to bring out.
    return found < -38 ? 0 : clamp((wanted - found) * 0.5, -4, most)
  }
  const mud = correction(180, 380, -3, 2)
  const presence = correction(2500, 5000, -8, 5)
  const air = correction(6500, 12000, -13, 5)
  let output = biquad(data, rate, "peaking", 270, 0.9, mud)
  output = biquad(output, rate, "peaking", 3500, 0.75, presence)
  return biquad(output, rate, "highshelf", 9000, 0.707, air)
}

// Sibilants are bright and brief. Turn down only their band, only then.
function softenSibilants(data: Float32Array, rate: number): Float32Array {
  if (rate < 16000) return data
  const low = biquad(data, rate, "lowpass", 5200, 0.5)
  const high = data.map((x, i) => x - low[i])
  const threshold = singingLevel(levels([data], rate)) - 11
  const reduction = levels([high], rate, 0.02).map((db) => -clamp((db - threshold) * 0.75, 0, 11))
  const tamed = applyGain(high, rate, ahead(follow(reduction, 0.003, 0.035), 1))
  return low.map((x, i) => x + tamed[i])
}

export function polish(take: Float32Array, rate: number) {
  let voice: Float32Array = biquad(biquad(take, rate, "highpass", 82, 0.54), rate, "highpass", 82, 1.31)
  voice = quietPauses(voice, rate)
  voice = rideLevel(voice, rate)
  voice = balance(voice, rate)
  voice = compress(voice, rate)
  voice = softenSibilants(voice, rate)
  // A trace of analog density, mostly second harmonic.
  const drive = amplitude(-15 - singingLevel(levels([voice], rate)))
  return voice.map((x) => {
    const y = x * drive
    return Math.tanh(y + 0.12 * y * y)
  })
}

// Keep every peak under the ceiling by turning the whole passage down before
// it arrives. The waveform keeps its shape, there is nothing to hear as grit.
function limit(channels: Float32Array[], rate: number, ceiling: number) {
  const size = rate * hop
  const needed = new Float32Array(Math.ceil(channels[0].length / size))
  for (const data of channels)
    for (let i = 0; i < data.length; i++) {
      const k = Math.floor(i / size)
      const over = Math.abs(data[i]) / ceiling
      if (over > 1) needed[k] = Math.min(needed[k], -decibels(over))
    }
  // Every point of the final curve averages blocks at most four away, and
  // each of those already holds the lowest gain found that far around it.
  const lowest = needed.map((_, i) => Math.min(...needed.subarray(Math.max(0, i - 4), i + 5)))
  const at = (k: number) => lowest[clamp(k, 0, lowest.length - 1)]
  const gain = lowest.map((db, i) => (3 * db + 2 * (at(i - 1) + at(i + 1)) + at(i - 2) + at(i + 2)) / 9)
  for (const data of channels) data.set(applyGain(data, rate, gain))
}

// Same loudness for every timbre and every microphone.
export const vocalLoudness = -17
export function finish(channels: Float32Array[], rate: number) {
  const active = singingLevel(levels(channels, rate))
  if (!Number.isFinite(active) || active < -90) return false
  const gain = amplitude(vocalLoudness - active)
  for (const data of channels)
    for (let i = 0; i < data.length; i++) data[i] *= gain * Math.min(1, i / 96, (data.length - i) / 192)
  limit(channels, rate, 0.92)
  return true
}

// Where the backing should step aside: 0 in the pauses, −1 under the voice.
export const keyRate = 8000
export function presenceKey(channels: Float32Array[], rate: number) {
  const curve = levels(channels, rate)
  const active = singingLevel(curve)
  const open = curve.map((db) => -clamp((db - active + 22) / 14, 0, 1))
  const smooth = ahead(follow(open, 0.03, 0.2), 5)
  return Float32Array.from(
    { length: Math.max(1, Math.round((channels[0].length / rate) * keyRate)) },
    (_, i) => {
      const position = Math.min(i / (keyRate * hop), smooth.length - 1)
      const k = Math.floor(position)
      return smooth[k] + (smooth[Math.min(k + 1, smooth.length - 1)] - smooth[k]) * (position - k)
    },
  )
}
