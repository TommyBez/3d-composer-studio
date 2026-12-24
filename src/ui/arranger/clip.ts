import { entry, kitHits, type SynthSound } from "../../music/catalog.ts"
import { isPitched, roleOf, type Note, type Song, type Take, type TrackId } from "../../music/session.ts"
import { clamp } from "../../music/theory.ts"

// The part of a loop that is on the page: pixels per bar, width and scroll.
export type Span = { bar: number; width: number; left: number }
type Surface = Span & {
  height: number
  bars: number
  color: string
  heard: boolean
  // Where the track is silent, from beat to beat.
  rests: [from: number, to: number][]
}

const silent = "#5d5c68"

// A backing store that matches the pixels of the screen, wiped clean.
export function surface(canvas: HTMLCanvasElement, width: number, height: number) {
  const ratio = Math.min(devicePixelRatio, 2)
  const [w, h] = [Math.max(1, Math.round(width * ratio)), Math.round(height * ratio)]
  if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h })
  const context = canvas.getContext("2d")!
  context.setTransform(ratio, 0, 0, ratio, 0, 0)
  context.clearRect(0, 0, width, height)
  return context
}

function ground(
  context: CanvasRenderingContext2D,
  { bar, bars, left, height, color, heard, rests }: Surface,
) {
  const x = (beat: number) => (beat / 4) * bar - left
  context.fillStyle = heard ? color : silent
  context.globalAlpha = heard ? 0.17 : 0.1
  context.beginPath()
  let start = 0
  for (const [from, to] of [...rests, [bars * 4, 0]]) {
    if (from > start) context.roundRect(x(start), 0, x(from) - x(start) - 1, height, 5)
    start = to
  }
  context.fill()
  // The bars, as folds of the same paper. From afar, one in four.
  context.globalAlpha = heard ? 0.2 : 0.14
  const silence = new Set(rests.flat())
  const step = bar < 16 ? 4 : 1
  for (let i = Math.max(1, Math.floor(left / bar / step)) * step; i < bars; i += step)
    if (!silence.has(i * 4) && !rests.some(([from, to]) => from < i * 4 && i * 4 < to))
      context.fillRect(Math.round(i * bar - left) - 0.5, 0, 1, height)
}

export function drawNotes(canvas: HTMLCanvasElement, song: Song, id: TrackId, notes: Note[], look: Surface) {
  const { width, height, bar, left, color, heard } = look
  const context = surface(canvas, width, height)
  ground(context, look)
  if (!notes.length) return
  context.fillStyle = heard ? color : silent
  const beat = bar / 4
  const visible = notes.filter((n) => (n.at + n.length) * beat >= left && n.at * beat <= left + width)
  if (isPitched(id)) {
    let [low, high] = [127, 0]
    for (const { pitch } of notes) {
      low = Math.min(low, pitch)
      high = Math.max(high, pitch)
    }
    const range = Math.max(high - low, 11)
    const middle = (high + low) / 2
    const inside = height - 12
    const size = clamp(inside / (range + 1), 2, 5)
    const least = clamp(beat / 2, 1, 2)
    for (const n of visible) {
      context.globalAlpha = 0.45 + 0.55 * n.velocity
      const y = height / 2 - ((n.pitch - middle) / range) * (inside - size) - size / 2
      context.fillRect(n.at * beat - left, y, Math.max(least, n.length * beat - 1), size)
    }
  } else {
    const kit =
      roleOf(id) === "drums" ? kitHits : [...(entry(song.tracks[id].instrument as SynthSound).hits ?? [])]
    const used = [...new Set(notes.map((n) => n.pitch))].sort((a, b) => kit.indexOf(a) - kit.indexOf(b))
    const size = Math.min(8, (height - 10) / used.length)
    const top = (height - size * used.length) / 2
    const wide = clamp(beat / 4 - 1.5, 1.5, 7)
    for (const n of visible) {
      context.globalAlpha = 0.35 + 0.65 * n.velocity
      context.fillRect(
        n.at * beat - left,
        top + used.indexOf(n.pitch) * size,
        wide,
        Math.max(1.5, size - 1.5),
      )
    }
  }
}

export function drawVoice(canvas: HTMLCanvasElement, take: Take, look: Surface) {
  const { width, height, bar, left, color, heard, rests } = look
  const context = surface(canvas, width, height)
  ground(context, look)
  context.fillStyle = heard ? color : silent
  context.globalAlpha = 0.9
  const { samples, beats } = take
  const perPixel = samples.length / ((beats * bar) / 4)
  const middle = height / 2
  for (let x = 0; x < width; x += 2) {
    const from = Math.floor((x + left) * perPixel)
    if (from >= samples.length) break
    const beat = ((x + left) / bar) * 4
    if (rests.some(([from, to]) => beat >= from && beat < to)) continue
    const to = Math.min(samples.length, Math.floor((x + left + 2) * perPixel))
    // A few points of each slice are enough to see the phrase.
    const step = Math.max(1, Math.floor((to - from) / 48))
    let peak = 0
    for (let i = from; i < to; i += step) peak = Math.max(peak, Math.abs(samples[i]))
    const size = Math.max(1, Math.min(1, peak * 1.3) * (height - 10))
    context.fillRect(x, middle - size / 2, 1.4, size)
  }
}
