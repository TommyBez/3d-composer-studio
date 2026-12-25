import type { Section } from "../../../music/section.ts"
import type { Note } from "../../../music/session.ts"
import { clamp, noteName } from "../../../music/theory.ts"
import { animate, type Runner } from "../../frames.ts"
import {
  bestTop,
  lineBefore,
  noteAt,
  rowOf,
  soundingLength,
  strokesIn,
  type Box,
  type View,
} from "./editing.ts"
import type { Editor } from "./editor.ts"
import { adds, copies, type Keys } from "./gestures.ts"
import {
  drawGround,
  drawLight,
  drawNotes,
  drawRuler,
  headOf,
  markRuler,
  velocityAt,
  type Look,
} from "./paint.ts"

// A place on the page: from the corner of the view, and in the music.
export type Point = { x: number; y: number; beat: number; row: number }
export type Cursor =
  "draw" | "erase" | "grab" | "grabbing" | "copy" | "start" | "end" | "frame" | "level" | ""
// What a gesture in progress lets others do with it.
export type Running = {
  begun: boolean
  // Follows the page that scrolls, and the keys that are pressed on the way.
  again: (keys?: Keys) => void
  stop: () => void
  // Puts back what it has changed.
  cancel: () => void
}

// Everything that is on the page without React: it is drawn only when something
// changed, and moves with the music by itself.
export class Page {
  view: View = { beats: 16, rows: [], beat: 40, row: 12, left: 0, top: 0, width: 0, height: 0 }
  look: Look = { color: "#ffffff", heard: true, progression: [], per: 4, rests: [], lane: 0 }
  // The elements, given by the component.
  scroller!: HTMLDivElement
  ground!: HTMLCanvasElement
  ink!: HTMLCanvasElement
  light!: HTMLCanvasElement
  ruler!: HTMLCanvasElement
  side!: HTMLElement
  heads!: HTMLElement
  frame!: HTMLElement
  caret!: HTMLElement
  runner!: Runner
  value!: HTMLElement
  finger = false
  gesture?: Running
  // When a hand has last moved the page, which then goes on by itself.
  private swept = -Infinity
  private pointer?: Parameters<Page["hover"]>[0]
  private hovered?: Note
  // What a press would write, and the note whose place is lit on the ruler.
  private ghost?: Note
  private marked?: Pick<Note, "at" | "length">
  private named?: Element
  private blank = false
  private rest?: ReturnType<typeof setTimeout>
  private sounding: Note[] = []
  private lit = new Set<Element>()
  private playing = { beat: 0, on: false, since: 0, lap: { from: 0, to: 16 }, follow: false, left: 0 }
  // 1 when the notes have changed, 2 when everything has.
  private stale = 0
  private drawn: { notes?: Note[]; selected?: ReadonlySet<Note> } = {}
  // The notes there were before the take that is being played.
  private before?: ReadonlySet<Note>
  private box?: Box
  private rect = { left: 0, top: 0 }

  constructor(readonly editor: Editor) {}

  /* Drawing */

  // Draws in the next frame, however many things ask for it.
  request(all = false) {
    if (!this.stale) {
      const stop = animate(() => {
        stop()
        if (this.stale) this.paint(this.stale === 2)
      })
    }
    this.stale = Math.max(this.stale, all ? 2 : 1)
  }
  paint(all = true) {
    all ||= this.stale === 2
    this.stale = 0
    const { view, look, editor, drawn } = this
    if (!view.width || !this.scroller?.isConnected) return
    if (all) {
      drawGround(this.ground, view, look)
      this.drawRuler()
      // An element moved from here at every step would have the browser go through
      // all the layers of the page again: these two are scrolled.
      this.side.scrollTop = view.top
      this.heads.scrollLeft = view.left
    }
    // React and the selection may both ask for the same picture.
    const { notes, selected } = editor
    if (all || drawn.notes !== notes || drawn.selected !== selected) {
      drawNotes(this.ink, view, notes, selected, look)
      this.drawn = { notes, selected }
      this.drawLight()
    }
    this.drawCaret()
    this.drawFrame()
    this.place()
  }
  private drawLight() {
    const { sounding, hovered, ghost } = this
    const blank = !sounding.length && !hovered && !ghost
    if (blank && this.blank) return
    this.blank = blank
    drawLight(this.light, this.view, this.look, sounding, hovered, ghost)
  }
  private drawRuler() {
    const { view, look, marked } = this
    drawRuler(this.ruler, view, look.progression, look.repeated)
    if (marked) markRuler(this.ruler, view, marked, look.color)
  }
  private drawCaret() {
    const { editor, view, caret } = this
    const { at, pitch } = editor.cursor
    const row = rowOf(view.rows, pitch)
    caret.hidden = !editor.typing || row < 0
    if (caret.hidden) return
    const cell = view.beat / this.look.per
    this.set(caret, at * view.beat - view.left, row * view.row - view.top, cell, view.row)
  }
  private set(element: HTMLElement, x: number, y: number, width: number, height: number) {
    element.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`
    element.style.width = width.toFixed(1) + "px"
    element.style.height = height.toFixed(1) + "px"
  }
  // The rectangle of a selection being made.
  select(box?: Box) {
    this.box = box
    this.drawFrame()
  }
  private drawFrame() {
    const { box, frame, view } = this
    frame.hidden = !box
    if (!box) return
    const x = box.from * view.beat - view.left
    const y = box.top * view.row - view.top
    this.set(frame, x, y, (box.to - box.from) * view.beat, (box.bottom - box.top) * view.row)
  }

  /* Scrolling */

  // Opens where the notes are: those of the bars in view, if there are any.
  centre() {
    const { view, editor } = this
    const { notes } = editor
    const from = view.left / view.beat
    const near = notes.filter((n) => n.at + n.length > from && n.at < from + view.width / view.beat)
    const top = bestTop(near.length ? near : notes, view.rows, view.height / view.row)
    this.scrollTo(view.left, top * view.row)
  }
  // Whether there is at least one note between the first row and the last.
  get empty() {
    const { view, editor } = this
    return !editor.notes.some(({ pitch }) => {
      const y = rowOf(view.rows, pitch) * view.row - view.top
      return y > -view.row / 2 && y < view.height - view.row / 2
    })
  }

  // A finger on it now wants to stop it, and nothing else.
  get moving() {
    return performance.now() - this.swept < 100
  }
  scrolled = () => {
    const { scroller, view } = this
    if (view.left === scroller.scrollLeft && view.top === scroller.scrollTop) return
    this.swept = performance.now()
    view.left = scroller.scrollLeft
    view.top = scroller.scrollTop
    this.keep()
    this.gesture?.again()
    if (this.pointer && !this.gesture) this.settle(this.pointer)
    this.request(true)
  }
  // What is under the pointer is looked for again once the page is still.
  private settle(pointer: { clientX: number; clientY: number } & Keys) {
    this.hover()
    this.pointer = pointer
    clearTimeout(this.rest)
    this.rest = setTimeout(() => this.pointer === pointer && !this.gesture && this.hover(pointer), 90)
  }
  // The keys can be scrolled as well, by whoever reads the page aloud.
  besides = () => {
    const { side, view } = this
    if (side.scrollTop !== view.top) this.scrollTo(view.left, side.scrollTop)
  }
  scrollTo(left: number, top = this.view.top) {
    const { scroller, view } = this
    scroller.scrollTo({ left, top, behavior: "instant" })
    view.left = scroller.scrollLeft
    view.top = scroller.scrollTop
    this.keep()
    this.request(true)
  }
  private keep() {
    this.editor.left = this.view.left / this.view.beat
    this.editor.tops.set(this.editor.id, this.view.top / this.view.row)
  }
  // Brings a place into view, with something around it.
  reveal = ({ at, pitch }: Pick<Note, "at" | "pitch">) => {
    const { view } = this
    const x = at * view.beat
    const y = rowOf(view.rows, pitch) * view.row
    const [aside, above] = [Math.min(80, view.width / 5), Math.min(view.row * 2, view.height / 4)]
    const left =
      x < view.left ? x - aside : x > view.left + view.width - aside ? x - view.width + aside * 2 : view.left
    const top =
      y < view.top + above / 2
        ? y - above
        : y + view.row > view.top + view.height - above / 2
          ? y + view.row + above - view.height
          : view.top
    if (left !== view.left || top !== view.top) this.scrollTo(left, top)
  }
  // What is played by hand comes into view as it is written, moving the page no
  // more than it takes, and all together when the take ends.
  take(on: boolean) {
    const { editor, before, drawn } = this
    const { notes } = editor
    this.before = on ? (before ?? new Set(notes)) : undefined
    if (!before) return
    const played = notes.filter((n) => !before.has(n))
    if (!on) return this.gather(played)
    const known = new Set(drawn.notes)
    for (const note of played) if (!known.has(note)) this.include(note)
  }
  // Shows a note with a row beside it.
  private include({ pitch }: Note) {
    const { view } = this
    const y = rowOf(view.rows, pitch) * view.row
    const least = y + view.row - view.height
    if (y < view.top) this.scrollTo(view.left, y - view.row)
    else if (view.top < least) this.scrollTo(view.left, least + view.row)
  }
  // Shows all the rows of some notes, or their middle when they do not fit.
  gather(notes: Note[]) {
    const { view } = this
    const rows = notes.map(({ pitch }) => rowOf(view.rows, pitch))
    const [top, bottom] = [Math.min(...rows) * view.row, (Math.max(...rows) + 1) * view.row]
    if (top >= view.top && bottom <= view.top + view.height) return
    this.scrollTo(view.left, (top + bottom - view.height) / 2)
  }
  // Beyond the edge of the page a drag goes on, faster the farther it is.
  pull({ clientX, clientY }: { clientX: number; clientY: number }, elapsed: number, flat = false) {
    const { view, rect, finger } = this
    const margin = finger ? 22 : 0
    const beyond = (at: number, size: number) =>
      at < margin ? at - margin : at > size - margin ? at - size + margin : 0
    const speed = (distance: number) => clamp(distance * 0.012, -1.1, 1.1) * elapsed
    const x = speed(beyond(clientX - rect.left, view.width))
    const y = flat ? 0 : speed(beyond(clientY - rect.top, view.height))
    if (!x && !y) return false
    const before = [view.left, view.top]
    this.scrollTo(view.left + x, view.top + y)
    return before[0] !== view.left || before[1] !== view.top
  }

  /* The pointer */

  measure() {
    const { left, top } = this.scroller.getBoundingClientRect()
    this.rect = { left, top }
  }
  point({ clientX, clientY }: { clientX: number; clientY: number }): Point {
    const { view, rect } = this
    const [x, y] = [clientX - rect.left, clientY - rect.top]
    return { x, y, beat: (x + view.left) / view.beat, row: (y + view.top) / view.row }
  }
  // The cell of the grid under a point, where a new note would start.
  cell({ beat, row }: Point) {
    const { beats, rows } = this.view
    const { per } = this.look
    const pitch = rows[Math.floor(row)]
    if (pitch === undefined || beat < 0 || beat >= beats) return
    return { at: Math.min(lineBefore(beat, per), beats - 1 / per), pitch }
  }
  hit({ x, y }: Point) {
    const { editor, view, finger } = this
    if (y < 0 || y >= view.height) return
    return noteAt(editor.notes, view, x, y, { first: editor.selected, finger })
  }
  // The strokes that a press would erase: the one under the pointer and all
  // those of its cell, as several may have been written very close.
  strokes(point: Point) {
    const { editor, view, look } = this
    const under = this.hit(point)?.note
    const cell = this.cell(point)
    if (!cell) return []
    return strokesIn(editor.notes, cell.pitch, under?.at ?? cell.at, look.per, view.beats)
  }
  // The pieces of a small kit and their lane may not reach the end of the page.
  inLane({ y }: Point) {
    const { view, look } = this
    return y >= view.height && y <= view.height + look.lane
  }
  // The stem closest to a point of the lane.
  stem({ x, y }: Point) {
    const { editor, view, look, finger } = this
    let best: Note | undefined
    let least = finger ? 18 : 7
    let height = Infinity
    for (const note of editor.notes) {
      const aside = Math.abs(note.at * view.beat - view.left + headOf(view) - x)
      if (aside > least + 0.5) continue
      const above = Math.abs(velocityAt(view, look.lane, y) - note.velocity)
      if (aside < least - 0.5 || above < height) [best, height] = [note, above]
      least = Math.min(least, aside)
    }
    return best
  }
  cursor(kind: Cursor) {
    if (this.scroller.dataset.cursor !== kind) this.scroller.dataset.cursor = kind
  }
  over(note?: Note, ghost?: Note) {
    const [hovered, last] = [this.hovered, this.ghost]
    this.hovered = note
    this.ghost = ghost
    const same = ghost?.at === last?.at && ghost?.pitch === last?.pitch && ghost?.length === last?.length
    if (note !== hovered || !same) this.drawLight()
  }

  // What a press would do here is shown before it happens.
  hover(event?: { clientX: number; clientY: number } & Keys) {
    this.pointer = event
    const { editor, view } = this
    if (!event || editor.s.locked) {
      this.over()
      this.name()
      this.show()
      if (event) this.cursor("")
      return
    }
    const point = this.point(event)
    if (point.y >= view.height) {
      const note = point.x <= view.width && this.inLane(point) ? this.stem(point) : undefined
      this.over(note)
      this.name(note)
      this.show(note?.velocity)
      return this.cursor(note ? "level" : "")
    }
    this.show()
    const hit = this.hit(point)
    const cell = this.cell(point)
    const copying = !!hit && copies(event)
    const drawing = editor.tool === "draw" && !adds(event)
    const strokes = !editor.pitched && drawing && !copying ? this.strokes(point) : []
    const note = hit?.note ?? strokes[0]
    const place = cell && { ...cell, length: drawing ? this.newLength(cell.at) : 0, velocity: 1 }
    this.over(note, !note && drawing ? place : undefined)
    this.name(note ?? place)
    if (strokes.length) this.cursor("erase")
    else if (hit && !event.shiftKey) this.cursor(copying ? "copy" : hit.zone === "body" ? "grab" : hit.zone)
    else this.cursor(!cell ? "" : drawing ? "draw" : "frame")
  }
  // A key like Shift changes what a press or a drag does, before the pointer moves.
  modified = (e: KeyboardEvent) => {
    if (e.repeat || !/^(Shift|Control|Alt|Meta)$/.test(e.key)) return
    const { pointer, gesture } = this
    const { shiftKey, metaKey, ctrlKey, altKey } = e
    const keys = { shiftKey, metaKey, ctrlKey, altKey }
    if (gesture) gesture.again(keys)
    else if (pointer) this.hover({ clientX: pointer.clientX, clientY: pointer.clientY, ...keys })
  }
  newLength(at: number) {
    const { editor, view } = this
    return Math.min(editor.pitched ? editor.length : (view.stroke ?? 1), view.beats - at)
  }

  // The key of a row and the stretch of the ruler light up with the pointer.
  name(note?: Pick<Note, "at" | "pitch" | "length">) {
    const { view, marked } = this
    const key = note && this.side.querySelector(`[data-pitch="${note.pitch}"]`)
    if (key !== this.named) {
      this.named?.removeAttribute("data-near")
      key?.setAttribute("data-near", noteName(note!.pitch))
      this.named = key ?? undefined
    }
    const length = note && (view.stroke ?? soundingLength({ ...note, velocity: 1 }, view.beats))
    if (note?.at === marked?.at && length === marked?.length) return
    this.marked = note && { at: note.at, length: length! }
    this.drawRuler()
  }
  show(velocity?: number) {
    const text = velocity === undefined ? "" : String(Math.round(velocity * 127))
    if (this.value.textContent !== text) this.value.textContent = text
  }

  /* The music */

  // Called on every frame while the song plays, and whenever the head moves.
  // `since` changes when the music leaps, or changes its pace, but not with laps.
  play(at: number, on: boolean, since: number, lap: Section) {
    const { playing, editor } = this
    const leapt = on
      ? !playing.on || (since !== playing.since && Math.abs(at - playing.beat) > 0.5)
      : !playing.on && at !== playing.beat
    Object.assign(playing, { beat: at, on, since, lap })
    this.place()
    this.follow(leapt)
    const { heard, rests } = this.look
    const silent = !heard || rests.some(([from, to]) => playing.beat >= from && playing.beat < to)
    this.shine(on && !silent ? editor.notes : [])
  }
  // The page goes where the music starts or is taken, and turns when the music
  // leaves it. Whoever scrolls away stays there until the music comes by again.
  follow(leapt: boolean) {
    const { playing, view } = this
    if (!view.width) return
    const x = playing.beat * view.beat
    const seen = x >= view.left && x <= view.left + view.width - (playing.on ? 24 : 0)
    if (seen || leapt) playing.follow = true
    else if (this.gesture || playing.left !== view.left) playing.follow = false
    if (!seen && playing.follow && (leapt || playing.on)) {
      const left = clamp(x - 24, 0, Math.max(0, view.beats * view.beat - view.width))
      if (Math.abs(left - view.left) > 1) this.scrollTo(left)
    }
    playing.left = view.left
  }
  // The pointer has taken the music to a place that it sees already.
  sought(beat: number) {
    this.playing.beat = beat
  }
  private place() {
    const { view, editor } = this
    const { beat, on, lap } = this.playing
    const [from, to] = [lap.from, lap.to].map((at) => at * view.beat)
    this.runner.move(beat - lap.from, { beats: lap.to - lap.from, bpm: editor.s.song.bpm, from, to }, on)
  }
  // Lights the notes that sound and their keys, only when they change.
  private shine(notes: Note[]) {
    const { beat } = this.playing
    const { sounding, view } = this
    let count = 0
    let same = true
    for (const note of notes) {
      if (note.at > beat || note.at + (view.stroke ?? note.length) <= beat) continue
      if (sounding[count] !== note) {
        same = false
        sounding[count] = note
      }
      count++
    }
    if (same && count === sounding.length) return
    sounding.length = count
    this.drawLight()
    const keys = new Set<Element>()
    for (const { pitch } of sounding) {
      const key = this.side.querySelector(`[data-pitch="${pitch}"]`)
      if (key) keys.add(key)
    }
    for (const key of this.lit) if (!keys.has(key)) key.removeAttribute("data-lit")
    for (const key of keys) if (!this.lit.has(key)) key.setAttribute("data-lit", "")
    this.lit = keys
  }
}
