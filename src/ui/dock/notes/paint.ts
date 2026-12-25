import type { Section } from "../../../music/section.ts"
import type { Note } from "../../../music/session.ts"
import { chordAt, clamp, mod, noteName } from "../../../music/theory.ts"
import { surface } from "../../arranger/clip.ts"
import { noteBox, rowOf, soundingLength, thinnest, type View } from "./editing.ts"

export type Look = {
  color: string
  // Whether the track is part of what one hears.
  heard: boolean
  progression: string[]
  // Lines for each beat.
  per: number
  // From beat to beat, where the track is silent.
  rests: [from: number, to: number][]
  // What the instrument can play, as written.
  range?: readonly [low: number, high: number]
  // Height of the lane of the velocities, none when there is no room for it.
  lane: number
  repeated?: Repeated
}
// The bars that go round, or that would.
export type Repeated = { section?: Section; cycling: boolean }

const ground = "#121215"
const silent = "#5d5c68"
const font = "650 9px 'Manrope Variable', system-ui, sans-serif"
const white = (alpha: number) => `rgb(255 255 255 / ${alpha})`
const black = (alpha: number) => `rgb(0 0 0 / ${alpha})`
const isBlack = (pitch: number) => [1, 3, 6, 8, 10].includes(mod(pitch, 12))

function mix(a: string, b: string, amount: number) {
  const [x, y] = [a, b].map((color) => parseInt(color.slice(1), 16))
  const part = (shift: number) => {
    const [from, to] = [(x >> shift) & 255, (y >> shift) & 255]
    return Math.round(from + (to - from) * amount)
  }
  return "#" + ((part(16) << 16) | (part(8) << 8) | part(0)).toString(16).padStart(6, "0")
}

// The colour of the track, lighter the harder a note is played, in few enough
// steps to draw all the notes of a step at once.
const steps = 14
const palettes = new Map<string, string[]>()
function palette(color: string) {
  let shades = palettes.get(color)
  if (!shades) {
    shades = Array.from({ length: steps + 1 }, (_, i) => {
      const part = i / steps
      const shade = mix(ground, color, 0.3 + 0.7 * Math.min(1, part / 0.84))
      return part > 0.84 ? mix(shade, "#ffffff", (part - 0.84) * 1.6) : shade
    })
    palettes.set(color, shades)
  }
  return shades
}
// Over the hardest stroke of the lane, for the head of its stem.
const headRoom = 9
const shadeOf = (velocity: number) => Math.round(clamp(velocity, 0, 1) * steps)
// One bar in so many has room for its number.
const everyOf = (bar: number) => [1, 2, 4, 8, 16].find((n) => n * bar >= 34) ?? 32

let strip: HTMLCanvasElement | undefined
// Rows, beats and, in each bar, the notes of its chord: where a melody can go.
export function drawGround(canvas: HTMLCanvasElement, view: View, look: Look) {
  const { beats, rows, beat, row, left, top, width, height, stroke } = view
  const { color, progression, per, range, lane } = look
  const context = surface(canvas, width, height + lane)
  const end = Math.min(width, beats * beat - left)
  const firstRow = Math.max(0, Math.floor(top / row))
  const lastRow = Math.min(rows.length - 1, Math.floor((top + height - 1) / row))
  const firstBar = Math.max(0, Math.floor(left / beat / 4))
  const lastBar = Math.min(beats / 4 - 1, Math.floor((left + width) / beat / 4))
  context.save()
  context.beginPath()
  context.rect(0, 0, end, height)
  context.clip()

  if (stroke === undefined) {
    for (let i = firstRow; i <= lastRow; i++) {
      const y = i * row - top
      if (isBlack(rows[i])) {
        context.fillStyle = black(0.3)
        context.fillRect(0, y, end, row)
      }
      if (range && (rows[i] < range[0] || rows[i] > range[1])) {
        context.fillStyle = black(0.34)
        context.fillRect(0, y, end, row)
      }
    }
    context.fillStyle = color
    for (let bar = firstBar; bar <= lastBar; bar++) {
      const { root, bass, tones } = chordAt(progression[bar])
      const fits = new Set(tones.map((tone) => mod(root + tone, 12)))
      const x = bar * 4 * beat - left
      for (let i = firstRow; i <= lastRow; i++) {
        const name = mod(rows[i], 12)
        if (!fits.has(name) && name !== bass) continue
        context.globalAlpha = name === root ? 0.15 : 0.085
        context.fillRect(x, i * row - top, 4 * beat, row)
      }
    }
    context.globalAlpha = 1
    for (let i = firstRow; i <= lastRow + 1; i++) {
      const name = mod(rows[i] ?? 0, 12)
      // Between two octaves, and between the two white keys that touch.
      if (name !== 11 && name !== 4) continue
      context.fillStyle = white(name === 11 ? 0.11 : 0.035)
      context.fillRect(0, i * row - top, end, 1)
    }
  } else {
    for (let i = firstRow; i <= lastRow; i++) {
      context.fillStyle = white(0.05)
      context.fillRect(0, (i + 1) * row - top - 1, end, 1)
    }
  }

  // Cells to press for the drums, lines for the melodies.
  const cell = beat / per
  const cells = stroke !== undefined && cell >= 8
  const every = everyOf(beat * 4)
  if (cells) {
    // The rows are all alike: one is drawn, and copied to the others.
    const line = surface((strip ??= document.createElement("canvas")), width, row)
    const from = Math.max(0, Math.floor((left / beat) * per))
    for (const odd of [0, 1]) {
      line.beginPath()
      for (let i = from; i < beats * per && i * cell < left + width; i++)
        if (Math.floor(i / per + 1e-6) % 2 === odd)
          line.roundRect(i * cell - left + 1, 2, cell - 2, row - 5, 2.5)
      line.fillStyle = white(odd ? 0.032 : 0.062)
      line.fill()
    }
    for (let i = firstRow; i <= lastRow; i++) context.drawImage(strip, 0, i * row - top, width, row)
  }
  for (let i = Math.max(1, Math.ceil((left / beat) * per)); i < beats * per; i++) {
    const x = Math.round(i * cell - left)
    if (x > width) break
    const [numbered, bar, whole] = [4 * per * every, 4 * per, per].map((n) => i % n === 0)
    if (!whole && (cell < 7 || cells)) continue
    if (whole && !bar && beat < 7) continue
    context.fillStyle = white(numbered ? 0.17 : bar || (whole && !cells) ? 0.07 : 0.03)
    context.fillRect(x, 0, 1, height)
  }
  const { section, cycling } = look.repeated ?? {}
  if (section && cycling) {
    const [from, to] = [section.from, section.to].map((at) => Math.round(at * beat - left))
    context.fillStyle = white(0.035)
    context.fillRect(from, 0, to - from, height)
    context.fillStyle = white(0.3)
    for (const x of [from, to]) context.fillRect(x, 0, 1, height)
  }
  context.restore()

  if (!lane) return
  context.fillStyle = black(0.24)
  context.fillRect(0, height, end, lane)
  context.fillStyle = white(0.09)
  context.fillRect(0, height, end, 1)
  // Where there is room, a few levels to aim at.
  context.fillStyle = white(0.045)
  if (lane > 90)
    for (const level of [0.25, 0.5, 0.75, 1])
      context.fillRect(0, Math.round(height + lane - 1 - level * (lane - headRoom)), end, 1)
  for (let bar = Math.max(1, firstBar); bar <= lastBar; bar++) {
    context.fillStyle = white(bar % every ? 0.03 : 0.09)
    context.fillRect(Math.round(bar * 4 * beat - left), height, 1, lane)
  }
}

export const rulerHeight = 21
const figures = "500 10.5px 'IBM Plex Mono', ui-monospace, monospace"
const [plain, quiet] = ["#b4b3bc", "#9897a2"]

// The bars with their chords, and as one comes closer the beats and the
// sixteenths of each. The bar at the edge of the page keeps its name there until
// the next one pushes it away.
export function drawRuler(
  canvas: HTMLCanvasElement,
  { beats, beat, left, width }: Pick<View, "beats" | "beat" | "left" | "width">,
  progression: string[],
  { section, cycling }: Repeated = { cycling: false },
) {
  const context = surface(canvas, width, rulerHeight)
  const bar = beat * 4
  const bars = beats / 4
  if (section) {
    context.fillStyle = white(cycling ? 0.88 : 0.2)
    context.fillRect(section.from * beat - left, 0, (section.to - section.from) * beat, 3)
  }
  // Of so many bars only some are numbered.
  const every = everyOf(bar)
  const per = [16, 4, 1].find((n) => bar / n >= 9) ?? 1 / every
  for (let i = Math.max(1, Math.ceil((left / bar) * per)); i < bars * per; i++) {
    const at = i / per
    const x = Math.round(at * bar - left)
    if (x > width) break
    const [height, alpha] = !(at % every) ? [rulerHeight, 0.22] : (at * 4) % 1 ? [4, 0.14] : [8, 0.2]
    context.fillStyle = white(alpha)
    context.fillRect(x, rulerHeight - height, 1, height)
  }

  context.textBaseline = "middle"
  const middle = rulerHeight / 2 + 0.5
  const write = (text: string, x: number, font: string, colour: string) => {
    context.font = font
    context.fillStyle = colour
    context.fillText(text, x, middle)
  }
  const sizeOf = (text: string, font: string) => {
    context.font = font
    return context.measureText(text).width
  }
  // The longest name of a beat and of a sixteenth, with room around it.
  const [short, long] = [".4", ".4.4"].map((end) => sizeOf(bars + end, figures) + 32)
  const step = [0.25, 0.5].find((part) => part * beat >= long) ?? (beat >= short ? 1 : 4)
  for (let i = Math.floor(left / bar / every) * every; i < bars && i * bar < left + width; i += every) {
    const start = i * bar - left
    const number = String(i + 1)
    const chord = progression[i]
    const same = i > 0 && progression[i - 1] === chord
    const name = `${same ? 560 : 640} 11px 'Manrope Variable', system-ui, sans-serif`
    const wide = sizeOf(number, figures) + 7
    const whole = wide + sizeOf(chord, name)
    const named = bar >= 58 && whole + 13 <= bar
    const size = named ? whole : wide - 7
    const x = Math.min(Math.max(start, 0) + 7, start + every * bar - 6 - size)
    write(number, x, figures, plain)
    if (named) write(chord, x + wide, name, same ? quiet : plain)
    for (let at = step; at < 4; at += step) {
      const place = start + at * beat + 7
      if (place < x + size + 10) continue
      const part = (at % 1) * 4
      const label = number + "." + (Math.floor(at) + 1) + (part ? "." + (part + 1) : "")
      write(label, place, figures, quiet)
    }
  }
}
// The stretch of a note, at the foot of the ruler.
export function markRuler(
  canvas: HTMLCanvasElement,
  { beat, left }: View,
  { at, length }: Pick<Note, "at" | "length">,
  color: string,
) {
  const context = canvas.getContext("2d")!
  context.fillStyle = color
  context.fillRect(at * beat - left, rulerHeight - 2, Math.max(2, length * beat), 2)
}

const inView = (view: View, notes: Note[]) => {
  const from = view.left / view.beat
  const to = (view.left + view.width) / view.beat
  return notes.filter((n) => n.at <= to && n.at + Math.max(n.length, 0.5) >= from - 1)
}

function drawNames(context: CanvasRenderingContext2D, view: View, notes: Note[], light = false) {
  if (view.stroke !== undefined || view.row < 11) return
  context.font = font
  context.textBaseline = "middle"
  for (const note of notes) {
    const { x, y, width } = noteBox(view, note)
    // The name stays in view at the start of a long note.
    const from = Math.max(x, 0)
    if (x + width - from < 24) continue
    context.fillStyle = light || note.velocity > 0.42 ? "#101013" : "#f3f2ef"
    context.fillText(noteName(note.pitch), from + 5, y + view.row / 2 + 0.5)
  }
}

function shape(context: CanvasRenderingContext2D, view: View, note: Note, inset = 0) {
  const { x, y, width } = noteBox(view, note)
  // A strip of the ground stays between a note and the next.
  const [w, h] = [Math.max(3, width - 1), view.row - (view.stroke === undefined ? 1 : 4)]
  const top = view.stroke === undefined ? y : y + 1.5
  context.roundRect(x + inset, top + inset, w - inset * 2, h - inset * 2, Math.min(3, w / 3))
}

// A note too short to have round corners is a mark on whole pixels, as long as it
// lasts. From afar there are thousands of them. Returns whether it is one.
function mark(context: CanvasRenderingContext2D, view: View, note: Note) {
  const length = (view.stroke ?? soundingLength(note, view.beats)) * view.beat
  if (length >= thinnest) return false
  const box = noteBox(view, note)
  const [x, y] = [Math.round(box.x), Math.round(box.y)]
  // Two notes in a row stay apart, while strokes may fill their cells.
  const gap = view.stroke === undefined || length > 2.5 ? 1 : 0
  const width = Math.max(1, Math.round(length) - gap)
  if (view.stroke === undefined) context.fillRect(x, y, width, view.row - 2)
  else context.fillRect(x, y + 2, width, view.row - 5)
  return true
}

// From afar the heads of the stems are only their tips.
export const headOf = ({ beat }: View) => clamp(beat / 7, 1, 3)
function stem(view: View, { at, velocity }: Note, lane: number) {
  return {
    x: at * view.beat - view.left + headOf(view),
    y: view.height + lane - 1 - velocity * (lane - headRoom),
  }
}
// The velocity that a height in the lane stands for.
export const velocityAt = (view: View, lane: number, y: number) =>
  (view.height + lane - 1 - y) / (lane - headRoom)

export function drawNotes(
  canvas: HTMLCanvasElement,
  view: View,
  notes: Note[],
  selected: ReadonlySet<Note>,
  look: Look,
) {
  const context = surface(canvas, view.width, view.height + look.lane)
  drawBody(context, view, notes, selected, look)
  if (look.lane) drawStems(context, view, notes, selected, look)
  // The bars where the track rests stay there, behind a veil.
  context.fillStyle = "rgb(18 18 21 / 0.74)"
  for (const [from, to] of look.rests)
    context.fillRect(from * view.beat - view.left, 0, (to - from) * view.beat, view.height + look.lane)
}

function drawBody(
  context: CanvasRenderingContext2D,
  view: View,
  notes: Note[],
  selected: ReadonlySet<Note>,
  { color, heard }: Look,
) {
  const shades = palette(heard ? color : silent)
  const shown = inView(view, notes)
  const buckets: Note[][] = Array.from({ length: steps + 1 }, () => [])
  for (const note of shown) buckets[shadeOf(note.velocity)].push(note)
  const chosen = shown.filter((n) => selected.has(n))

  context.save()
  context.beginPath()
  context.rect(0, 0, view.width, view.height)
  context.clip()
  // A thin edge keeps notes apart where they overlap.
  context.strokeStyle = ground
  context.lineWidth = 1
  buckets.forEach((notes, i) => {
    if (!notes.length) return
    context.fillStyle = shades[i]
    context.beginPath()
    for (const note of notes)
      if (rowOf(view.rows, note.pitch) >= 0 && !mark(context, view, note)) shape(context, view, note)
    context.fill()
    context.stroke()
  })
  drawNames(context, view, shown)
  if (chosen.length) {
    context.fillStyle = context.strokeStyle = "#ffffff"
    context.lineWidth = 1.5
    context.beginPath()
    for (const note of chosen) if (!mark(context, view, note)) shape(context, view, note, 0.75)
    context.stroke()
  }
  context.restore()
}

function drawStems(
  context: CanvasRenderingContext2D,
  view: View,
  notes: Note[],
  selected: ReadonlySet<Note>,
  { color, heard, lane }: Look,
) {
  const shades = palette(heard ? color : silent)
  const shown = inView(view, notes)
  const chosen = shown.filter((n) => selected.has(n))
  const floor = view.height + lane
  const size = headOf(view)
  // The softer ones in front, or a chord would hide them.
  const heads = shown.toSorted((a, b) => b.velocity - a.velocity)
  // From afar there is one stem in each column, the tallest, with all its tips.
  const drawTips = (notes: Note[], head: (n: Note) => string) => {
    const tips = notes.map((note) => {
      const { x, y } = stem(view, note, lane)
      return { note, x: Math.round(x - size), y: Math.round(y) - 1 }
    })
    const columns = new Set<number>()
    context.fillStyle = shades[2]
    for (const { x, y } of tips) {
      if (!columns.has(x)) context.fillRect(x, y, 1, floor - y)
      columns.add(x)
    }
    for (const { note, x, y } of tips) {
      context.fillStyle = head(note)
      context.fillRect(x, y, Math.round(size), 2)
    }
  }
  const draw = (notes: Note[], line: (n: Note) => string, head: (n: Note) => string) => {
    if (size < 2) return drawTips(notes, head)
    for (const note of notes) {
      const { x, y } = stem(view, note, lane)
      context.fillStyle = line(note)
      context.fillRect(x - 0.75, y, 1.5, floor - y)
      context.fillStyle = head(note)
      context.beginPath()
      context.arc(x, y, size, 0, Math.PI * 2)
      context.fill()
    }
  }
  const shade = ({ velocity }: Note) => shades[shadeOf(velocity)]
  const others = chosen.length ? heads.filter((n) => !selected.has(n)) : heads
  context.globalAlpha = chosen.length ? 0.5 : 1
  draw(others, shade, shade)
  context.globalAlpha = 1
  if (chosen.length)
    draw(
      heads.filter((n) => selected.has(n)),
      shade,
      () => "#ffffff",
    )
}

// What changes many times a second, on a sheet of its own: the notes that sound,
// the one under the pointer or the one that a press would write there.
export function drawLight(
  canvas: HTMLCanvasElement,
  view: View,
  { color, lane }: Look,
  sounding: Note[],
  hovered?: Note,
  ghost?: Note,
) {
  const context = surface(canvas, view.width, view.height + lane)
  context.beginPath()
  context.rect(0, 0, view.width, view.height)
  context.clip()
  if (sounding.length) {
    context.fillStyle = mix(color, "#ffffff", 0.62)
    context.beginPath()
    for (const note of sounding) shape(context, view, note)
    context.fill()
    drawNames(context, view, sounding, true)
  }
  for (const note of [hovered, ghost]) {
    if (!note) continue
    context.globalAlpha = note === ghost ? 0.3 : 0.16
    context.fillStyle = note === ghost ? color : "#ffffff"
    context.beginPath()
    shape(context, view, note)
    context.fill()
  }
}
