import { memo, useEffect, useRef } from "react"
import { kitHits } from "../../music/catalog.ts"
import { arrangeTrack } from "../../music/score.ts"
import { audible, isPitched, loopBeats, trackIds, type Note, type Song } from "../../music/session.ts"
import { clamp } from "../../music/theory.ts"
import { surface } from "../arranger/clip.ts"
import { trackColor } from "../instruments.ts"
import "./sketch.css"

// Where a note stands in its lane, from the top: 0 to 1.
function heights(notes: Note[], pitched: boolean) {
  if (!pitched) return ({ pitch }: Note) => Math.max(0, kitHits.indexOf(pitch)) / (kitHits.length - 1)
  const pitches = notes.map((n) => n.pitch)
  const [low, high] = [Math.min(...pitches), Math.max(...pitches)]
  const range = Math.max(high - low, 12)
  return ({ pitch }: Note) => 0.5 - (pitch - (low + high) / 2) / range
}

// A whole song in the size of a stamp, with a lane for each track one hears.
function drawSong(context: CanvasRenderingContext2D, song: Song, width: number, height: number) {
  const ids = trackIds(song).filter((id) => audible(song, id))
  const beat = width / loopBeats(song)
  const lane = height / ids.length
  const gap = lane > 5 ? 1 : 0
  const size = clamp(lane / 6, 1, 2.5)
  ids.forEach((id, i) => {
    const notes = arrangeTrack(song, id)
    context.fillStyle = trackColor(id)
    context.globalAlpha = id === "vocal" ? 0.6 : 0.14
    context.fillRect(0, i * lane, width, lane - gap)
    if (!notes.length) return
    const at = heights(notes, isPitched(id))
    for (const note of notes) {
      const length = isPitched(id) ? note.length * beat - 0.5 : 1.5
      const top = i * lane + 1 + at(note) * (lane - gap - size - 2)
      context.globalAlpha = 0.4 + 0.6 * note.velocity
      context.fillRect(note.at * beat, top, Math.max(1, length), size)
    }
  })
}

// One bar of drums and bass in sixteenths, as on the keys of a drum machine:
// it tells two styles apart better than a whole arrangement would.
const rows = [[42, 44, 46, 49, 51, 53], [37, 38, 39, 41, 45, 48], [36]]
function drawGroove(context: CanvasRenderingContext2D, song: Song, width: number, height: number) {
  const gap = 2
  const beat = 3
  const wide = (width - 12 * gap - 3 * (gap + beat)) / 16
  const tall = (height - rows.length * gap) / (rows.length + 1)
  const cell = (step: number, row: number, level: number, color: string) => {
    context.fillStyle = level ? color : "#212127"
    context.globalAlpha = level ? 0.35 + 0.65 * level : 1
    context.beginPath()
    const x = step * (wide + gap) + Math.floor(step / 4) * beat
    context.roundRect(x, row * (tall + gap), wide, tall, 1.5)
    context.fill()
  }
  for (const [row, pitches] of [...rows, undefined].entries()) {
    const id = pitches ? "drums" : "bass"
    const levels = Array<number>(16).fill(0)
    for (const { at, pitch, velocity } of arrangeTrack(song, id)) {
      const step = Math.floor(at * 4 + 0.01) - 16
      if (step in levels && (!pitches || pitches.includes(pitch)))
        levels[step] = Math.max(levels[step], velocity)
    }
    levels.forEach((level, step) => cell(step, row, level, trackColor(id)))
  }
}

// Arranging a song takes up to some milliseconds: only those in view are drawn,
// and no more in a frame than one does not notice.
const budget = 6
const waiting = new Set<() => void>()
let frame = 0
function work() {
  frame = 0
  const end = performance.now() + budget
  for (const draw of waiting) {
    waiting.delete(draw)
    draw()
    if (performance.now() > end) break
  }
  if (waiting.size) frame = requestAnimationFrame(work)
}
function soon(draw: () => void) {
  waiting.add(draw)
  frame ||= requestAnimationFrame(work)
}

export const Sketch = memo(function Sketch({
  song,
  groove,
}: {
  song: Song | (() => Song)
  groove?: boolean
}) {
  const element = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = element.current!
    let [width, height] = [0, 0]
    function draw() {
      const drawn = typeof song === "function" ? song() : song
      ;(groove ? drawGroove : drawSong)(surface(canvas, width, height), drawn, width, height)
      canvas.classList.add("drawn")
    }
    const size = new ResizeObserver(([{ contentRect }]) => {
      ;({ width, height } = contentRect)
      if (width && height) soon(draw)
    })
    const sight = new IntersectionObserver(
      ([{ isIntersecting }]) => {
        if (!isIntersecting) return
        sight.disconnect()
        size.observe(canvas)
      },
      { rootMargin: "120px" },
    )
    sight.observe(canvas)
    return () => {
      waiting.delete(draw)
      sight.disconnect()
      size.disconnect()
    }
  }, [song, groove])
  return <canvas ref={element} className={"song-sketch" + (groove ? " groove" : "")} aria-hidden="true" />
})
