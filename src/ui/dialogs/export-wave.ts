import { surface } from "../arranger/clip.ts"

// A file in slices: the highest peak of each channel and the level of both,
// from 0 to 1.
export type Outline = {
  seconds: number
  left: Float32Array
  right: Float32Array
  level: Float32Array
}
const slices = 1440

const turn = () => new Promise((resolve) => setTimeout(resolve))

// Ten minutes of music are many samples: read them in short turns, so that the
// page keeps answering.
export async function outlineOf(audio: AudioBuffer, signal: AbortSignal): Promise<Outline> {
  const channels = [audio.getChannelData(0), audio.getChannelData(audio.numberOfChannels - 1)]
  const peaks = channels.map(() => new Float32Array(slices))
  const level = new Float32Array(slices)
  let until = performance.now() + 6
  for (let i = 0; i < slices; i++) {
    const from = Math.floor((i * audio.length) / slices)
    const to = Math.max(from + 1, Math.floor(((i + 1) * audio.length) / slices))
    let sum = 0
    for (const [c, samples] of channels.entries()) {
      let peak = 0
      for (let at = from; at < to; at++) {
        const x = samples[at]
        sum += x * x
        if (x > peak) peak = x
        else if (-x > peak) peak = -x
      }
      peaks[c][i] = peak
    }
    level[i] = Math.sqrt(sum / (2 * (to - from)))
    if (performance.now() > until) {
      await turn()
      signal.throwIfAborted()
      until = performance.now() + 6
    }
  }
  return { seconds: audio.duration, left: peaks[0], right: peaks[1], level }
}

const highest = (values: Float32Array, from: number, to: number) => {
  let most = 0
  for (let i = from; i < to; i++) most = Math.max(most, values[i])
  return most
}
// The slices under a point of the drawing, from 0 to 1.
export function levelsAt({ left, right }: Outline, part: number) {
  const at = Math.min(slices - 1, Math.max(0, Math.floor(part * slices)))
  return [highest(left, Math.max(0, at - 1), at + 2), highest(right, Math.max(0, at - 1), at + 2)] as const
}

const margin = 3
// Half of the travel is 6 dB below the top.
export const halves = (height: number) => [(height + 2 * margin) / 4, (3 * height - 2 * margin) / 4]

// Left channel above the middle, right channel below: the peaks, and inside
// them the level one hears.
export function drawOutline(
  canvas: HTMLCanvasElement,
  outline: Outline | undefined,
  width: number,
  height: number,
  // Where bars and repeats begin, in pixels.
  { bars, repeats }: { bars: number[]; repeats: number[] },
) {
  const context = surface(canvas, width, height)
  const middle = height / 2
  const reach = middle - margin
  const lines = (color: string, places: number[]) => {
    context.fillStyle = color
    for (const x of places) context.fillRect(Math.round(x) - 0.5, 0, 1, height)
  }
  lines("#1d1d22", bars)
  lines("#3a3a45", repeats)
  context.fillStyle = "#26262d"
  for (const y of halves(height)) context.fillRect(0, Math.round(y) - 0.5, width, 1)
  if (outline) {
    const { left, right, level } = outline
    const columns = Math.max(1, Math.round(width * Math.min(devicePixelRatio, 2)))
    const shape = (above: Float32Array, below: Float32Array, color: string) => {
      const span = (i: number) => [
        Math.floor((i * slices) / columns),
        Math.max(Math.floor((i * slices) / columns) + 1, Math.floor(((i + 1) * slices) / columns)),
      ]
      context.fillStyle = color
      context.beginPath()
      context.moveTo(0, middle)
      for (let i = 0; i < columns; i++) {
        const [from, to] = span(i)
        context.lineTo(((i + 0.5) / columns) * width, middle - highest(above, from, to) * reach)
      }
      context.lineTo(width, middle)
      for (let i = columns - 1; i >= 0; i--) {
        const [from, to] = span(i)
        context.lineTo(((i + 0.5) / columns) * width, middle + highest(below, from, to) * reach)
      }
      context.fill()
    }
    shape(left, right, "#5f5e69")
    shape(level, level, "#d2d1cc")
  }
  context.fillStyle = outline ? "#121215" : "#33333c"
  context.fillRect(0, middle - 0.5, width, 1)
}

// Round moments to write under the wave, no closer than `room` pixels to each
// other and to the end, which has a time of its own.
export function moments(seconds: number, width: number, room = 74) {
  const steps = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300]
  const step = steps.find((step) => (step / seconds) * width >= room) ?? 600
  const count = Math.floor((seconds - 1e-6) / step) + 1
  return Array.from({ length: count }, (_, i) => i * step).filter(
    (at) => (1 - at / seconds) * width > room || at === 0,
  )
}
