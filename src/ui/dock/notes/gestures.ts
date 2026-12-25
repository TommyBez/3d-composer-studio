import type { PointerEvent as Press } from "react"
import type { Note } from "../../../music/session.ts"
import { clamp } from "../../../music/theory.ts"
import { animate } from "../../frames.ts"
import { drag } from "../../pointer.ts"
import {
  add,
  lineAfter,
  move,
  notesIn,
  remove,
  snap,
  softest,
  soundingLength,
  strokesIn,
  stretch,
  trim,
  weigh,
  type Hit,
} from "./editing.ts"
import { partOf } from "./editor.ts"
import type { Cursor, Page, Point, Running } from "./page.ts"
import { velocityAt } from "./paint.ts"

// What a pointer does from a press to its release. `move` is also called when
// the page scrolls under it, `click` when it never moved.
type Gesture = {
  cursor?: Cursor
  // Only the time counts: the page does not scroll up or down.
  flat?: boolean
  move?: (point: Point, keys: Keys) => void
  click?: () => void
  end?: () => unknown
}

export type Keys = { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; altKey: boolean }
const mac = /Mac|iP(hone|ad)/.test(navigator.platform)
// With these keys a click adds to the selection and nothing is written. A drag
// draws the rectangle of a new one, with Shift even when it starts on a note.
export const adds = (e: Keys) => e.shiftKey || e.metaKey || (e.ctrlKey && !mac)
// While a drag lasts this one leaves the notes where they are and moves copies of
// them, and the other forgets the grid.
export const copies = (e: Keys) => (mac ? e.altKey : e.ctrlKey)
const frees = (e: Keys) => (mac ? e.metaKey : e.altKey)
// All that a gesture changes is one step of undo, and never more than one gesture.
let count = 0
const step = () => "notes-" + ++count

type Last = { time: number; x: number; y: number; note?: Note; added?: boolean }
const lasts = new WeakMap<Page, Last>()

export function press(page: Page, e: Press<HTMLElement>) {
  const { editor, view } = page
  const rubbing = e.button === 2 || (e.button === 0 && e.ctrlKey && mac)
  if ((e.button && !rubbing) || page.gesture || !e.isPrimary) return
  const finger = (page.finger = e.pointerType === "touch")
  if (finger && page.moving) return
  page.measure()
  const point = page.point(e)
  // The scrollbars belong to the browser.
  if (point.x > view.width || point.y > view.height + page.look.lane) return
  page.scroller.focus({ preventScroll: true })
  if (editor.typing) editor.set({ typing: false })
  page.over()
  if (editor.refuse()) return

  if (point.y >= view.height)
    return rubbing ? undefined : run(page, e, () => weighing(page, point, e.shiftKey))
  if (rubbing) return run(page, e, () => erasing(page, point))

  const more = adds(e)
  const copying = copies(e)
  const hit = page.hit(point)
  const drawing = editor.tool === "draw" && !more
  // A finger also scrolls the page, except with the tool that selects.
  const wait = finger && editor.tool === "draw"
  const last = lasts.get(page)
  const near = !!last && Math.hypot(last.x - e.clientX, last.y - e.clientY) < (finger ? 24 : 6)
  const twice = near && e.timeStamp - last.time < 380
  const remember = (note?: Note, added = false) =>
    lasts.set(page, { time: e.timeStamp, x: e.clientX, y: e.clientY, note, added })

  if (!editor.pitched && drawing && !(hit && copying)) {
    lasts.delete(page)
    return run(page, e, () => painting(page, point), wait)
  }
  const write = () => writing(page, point, (note) => remember(note, true))
  // To copy a note one may take it by its edges too.
  const grab = (hit: Hit) =>
    hit.zone === "body" || copying ? moving(page, point, hit, copying) : resizing(page, point, hit)
  if (hit && !more) {
    const { note } = hit
    const again = twice && !last.added && !!last.note && editor.selected.has(note)
    remember(note)
    const take = (): Gesture => {
      const gesture = grab(hit)
      // Next to a note there is an empty place: a click writes there.
      if (hit.beside && drawing) return { ...gesture, click: () => void write() }
      if (!again) return gesture
      // The second click takes the note away, if the first did not write it. A
      // drag that begins just as soon still moves it.
      let gone = false
      return {
        ...gesture,
        click() {
          gone = true
          lasts.delete(page)
          editor.remove(new Set([note]))
        },
        end: () => gone || gesture.end?.(),
      }
    }
    return run(page, e, take, wait && !editor.selected.has(note))
  }
  if (drawing || (twice && !more && !last.note)) return run(page, e, write, wait)
  remember()
  const frame = () => framing(page, point, more, hit?.note)
  if (!hit || e.shiftKey) return run(page, e, frame, wait)
  // Whether it is a click, which chooses the note, or a drag is only known later.
  const choose = (): Gesture => {
    let gesture = frame()
    return {
      ...gesture,
      cursor: copying ? "copy" : "grab",
      move(at, keys) {
        if (gesture.cursor === "frame") gesture = grab(hit)
        gesture.move?.(at, keys)
      },
      end: () => gesture.end?.(),
    }
  }
  run(page, e, choose, wait)
}

// Follows the pointer. A finger that may be about to scroll the page begins its
// gesture with a tap, or by resting for a moment.
function run(page: Page, e: Press<HTMLElement>, begin: () => Gesture, wait = false) {
  const { editor, finger } = page
  const { s, id } = editor
  const slack = finger ? 9 : 3
  let last: PointerEvent = e.nativeEvent
  // They may change while the pointer is still.
  let keys: Keys = last
  let moved = false
  let gesture: Gesture | undefined
  let rest = 0
  let still: (() => void) | undefined
  let part = editor.part
  const before = part
  // Somebody else has changed the notes: an undo, the AI, another track.
  const lost = () => s.locked || partOf(s, id) !== part
  const start = () => {
    window.clearTimeout(rest)
    if (lost()) return stop()
    own.begun = true
    gesture = begin()
    part = editor.part
    page.cursor(gesture.cursor ?? "")
  }
  const again = (now = keys) => {
    keys = now
    if (!gesture || !moved) return
    if (lost()) return stop()
    gesture.move?.(page.point(last), keys)
    part = editor.part
  }
  function stop() {
    window.clearTimeout(rest)
    still?.()
    // First of all, or a mistake below would leave the page busy for ever.
    if (page.gesture === own) page.gesture = undefined
    if (editor.id !== id || !page.scroller.isConnected) return
    page.select()
    gesture?.end?.()
    gesture = undefined
    page.hover(finger ? undefined : last)
  }
  function cancel() {
    const changed = part !== before && !lost()
    stop()
    if (changed) s.undo()
  }
  const own: Running = { again, stop, cancel, begun: false }
  page.gesture = own
  if (wait) rest = window.setTimeout(start, 260)
  else start()
  drag(e, {
    move(dx, dy, event) {
      last = event
      if (page.gesture !== own) return
      if (!moved && Math.hypot(dx, dy) < slack) return
      if (!moved) {
        still = animate((_, elapsed) => page.pull(last, elapsed, gesture?.flat) && again())
        // After a drag the next press is a first click.
        lasts.delete(page)
      }
      moved = true
      // It was the beginning of a scroll.
      if (!gesture) return stop()
      again(event)
    },
    end(event, cancelled) {
      if (page.gesture !== own) return
      if (event.type === "pointerup") last = event
      if (!cancelled && !gesture) start()
      if (!cancelled && !moved && !lost()) gesture?.click?.()
      stop()
    },
  })
}

// Moves the note that was taken, or a copy of it, with all the selection if it is
// part of it.
function moving(page: Page, from: Point, { note }: Hit, copying: boolean): Gesture {
  const { editor } = page
  if (!editor.selected.has(note)) editor.select([note])
  editor.hear(note)
  page.name(note)
  const carry = shift(page, from, note, step())
  return {
    cursor: copying ? "copy" : "grabbing",
    move(point, keys) {
      page.cursor(copies(keys) ? "copy" : "grabbing")
      carry(point, keys, copies(keys))
    },
    click() {
      editor.select([note])
      editor.use(note)
    },
    end: () => editor.say(editor.describe()),
  }
}
function shift(page: Page, from: Point, note: Note, key: string) {
  const { editor } = page
  const { part, selected } = editor
  const place = part.filter((n) => selected.has(n)).indexOf(note)
  let [lastBy, lastDown, lastCopying] = [0, 0, false]
  return (point: Point, keys: Keys, copying = false) => {
    const { per } = page.look
    const { beats, rows } = page.view
    const by = snap(note.at, note.at + point.beat - from.beat, frees(keys) ? undefined : per) - note.at
    const down = Math.round(point.row - from.row)
    if (by === lastBy && down === lastDown && copying === lastCopying) return
    lastBy = by
    lastCopying = copying
    const moved = move(part, selected, { by, down }, { beats, rows, least: Math.min(1 / per, 0.25) })
    const edit = copying && moved.notes !== part ? add(part, moved.selected) : moved
    if (!edit || !editor.apply(edit, key)) return
    const copy = edit.selected[place]
    page.name(copy)
    if (down !== lastDown) editor.hear(copy)
    lastDown = down
  }
}

function resizing(page: Page, from: Point, { note, zone }: Hit): Gesture {
  const { editor } = page
  if (!editor.selected.has(note)) editor.select([note])
  const { part, selected, beats } = editor
  const place = part.filter((n) => selected.has(n)).indexOf(note)
  const edge = zone === "start" ? note.at : note.at + soundingLength(note, beats)
  const key = step()
  let last = 0
  let copy = note
  return {
    cursor: zone === "start" ? "start" : "end",
    flat: true,
    move(point, keys) {
      const { per } = page.look
      const free = frees(keys)
      const by = snap(edge, edge + point.beat - from.beat, free ? undefined : per) - edge
      if (by === last) return
      last = by
      const least = free ? 0.05 : 1 / per
      const edit = (zone === "start" ? trim : stretch)(part, selected, by, beats, least)
      if (!editor.apply(edit, key)) return
      copy = edit.selected[place]
      page.name(copy)
    },
    click() {
      editor.select([note])
      editor.use(note)
    },
    end() {
      if (last) editor.use(copy)
      editor.say(editor.describe())
    },
  }
}

// A new note is there at once. The same press goes on to the right to make it
// longer, or up and down to look for its pitch.
function writing(page: Page, from: Point, added: (note: Note) => void): Gesture {
  const { editor } = page
  const cell = page.cell(from)
  if (!cell || editor.full()) return {}
  const { beats } = editor
  const { per } = page.look
  const note = { ...cell, length: page.newLength(cell.at), velocity: editor.velocity }
  const before = editor.part
  const key = step()
  if (!editor.apply(add(before, [note]), key, true)) return {}
  added(note)
  editor.hear(note)
  page.name(note)
  editor.say("Added " + editor.describe())
  let move: Gesture["move"]
  let copy: Note = note
  function longer({ beat }: Point, keys: Keys) {
    const end = frees(keys) ? beat : lineAfter(beat, per)
    const length = Math.min(Math.max(note.length, end - note.at), beats - note.at)
    if (length === copy.length) return
    copy = { ...note, length }
    if (editor.apply(add(before, [copy]), key, true)) page.name(copy)
  }
  const gesture: Gesture = {
    cursor: "draw",
    move(point, keys) {
      const [dx, dy] = [point.x - from.x, point.y - from.y]
      gesture.flat ??= Math.abs(dx) >= Math.abs(dy)
      move ??= gesture.flat ? longer : shift(page, from, note, key)
      move(point, keys)
    },
    end: () => editor.use(copy),
  }
  return gesture
}

function framing(page: Page, from: Point, more: boolean, note?: Note): Gesture {
  const { editor, view } = page
  // What was only just written makes way for the first real choice.
  const kept = more && (!editor.fresh || note) ? editor.selected : new Set<Note>()
  return {
    cursor: "frame",
    move({ beat, row }) {
      const box = {
        from: clamp(Math.min(from.beat, beat), 0, view.beats),
        to: clamp(Math.max(from.beat, beat), 0, view.beats),
        top: clamp(Math.min(from.row, row), 0, view.rows.length),
        bottom: clamp(Math.max(from.row, row), 0, view.rows.length),
      }
      page.select(box)
      const next = new Set([...kept, ...notesIn(editor.notes, view, box)])
      if (next.size !== editor.selected.size || [...next].some((n) => !editor.selected.has(n)))
        editor.select(next)
    },
    click() {
      if (note) {
        editor.select(kept.has(note) ? [...kept].filter((n) => n !== note) : [...kept, note])
        return editor.hear(note)
      }
      if (!more) editor.select([])
      const cell = page.cell(from)
      if (cell) editor.cursor = cell
    },
    end: () => editor.say(editor.describe()),
  }
}

// On an empty cell the pointer writes strokes along the row, on a stroke it
// erases them. No cell is skipped, however fast it goes.
function painting(page: Page, from: Point): Gesture {
  const { editor } = page
  const first = page.cell(from)
  if (!first) return {}
  const there = page.strokes(from)
  const { per } = page.look
  const { pitch } = first
  const { beats } = editor
  const key = step()
  let last = Math.round(first.at * per)
  function visit(a: number, b: number) {
    const cells = Array.from({ length: Math.abs(b - a) + 1 }, (_, i) => (Math.min(a, b) + i) / per)
    const here = (at: number) => strokesIn(editor.part, pitch, at, per, beats)
    if (there.length) {
      const gone = new Set(cells.flatMap(here))
      if (gone.size) editor.apply(remove(editor.part, gone), key)
      return
    }
    const fresh = cells
      .filter((at) => at < beats && !here(at).length)
      .map((at) => ({ at, pitch, length: page.newLength(at), velocity: editor.velocity }))
    if (!fresh.length || editor.full(fresh.length)) return
    const edit = add(editor.part, fresh)
    if (!editor.apply(edit && { ...edit, selected: [] }, key)) return
    editor.hear(fresh.at(-1)!)
    editor.say("Added " + editor.describe(fresh))
  }
  if (there.length) {
    editor.apply({ ...remove(editor.part, new Set(there)), selected: [] }, key)
    editor.say("Erased " + editor.describe(there))
  } else visit(last, last)
  page.name({ ...first, length: 0 })
  return {
    cursor: there.length ? "erase" : "draw",
    flat: true,
    move({ beat }) {
      const cell = Math.floor(clamp(beat, 0, beats - 1 / per) * per + 1e-6)
      if (cell === last) return
      visit(last + Math.sign(cell - last), cell)
      last = cell
      page.name({ at: cell / per, pitch, length: 0 })
    },
  }
}

// The right button takes away all the notes it passes over.
function erasing(page: Page, from: Point): Gesture {
  const { editor, view } = page
  const key = step()
  let last = from
  function rub(point: Point) {
    const steps = Math.max(1, Math.ceil(Math.hypot(point.x - last.x, point.y - last.y) / 4))
    const gone = new Set<Note>()
    for (let i = 1; i <= steps; i++) {
      const x = last.x + ((point.x - last.x) * i) / steps
      const y = last.y + ((point.y - last.y) * i) / steps
      const note = page.hit({ ...point, x, y })?.note
      if (note) gone.add(note)
    }
    last = point
    if (!gone.size) return
    const selected = [...editor.selected].filter((n) => !gone.has(n))
    if (editor.apply({ ...remove(editor.part, gone), selected }, key)) editor.say("Erased " + gone.size)
  }
  rub(from)
  return { cursor: view.rows.length ? "erase" : "", move: rub }
}

// In the lane the pencil sets the velocity at its height, and goes on over the
// stems beside it to draw a crescendo. A selection keeps its proportions, and
// with the tool that selects only what was taken moves. With Shift only what was
// taken moves, a step every three pixels.
function weighing(page: Page, from: Point, fine: boolean): Gesture {
  const { editor, look, view } = page
  const grabbed = page.stem(from)
  const { part, notes } = editor
  const key = step()
  const heightOf = ({ y }: Point) => velocityAt(view, look.lane, y)
  let last = from
  // How far from the pointer the velocity is.
  let apart = grabbed ? grabbed.velocity - heightOf(from) : 0
  const levelAt = (point: Point) => clamp(heightOf(point) + apart, softest, 1)
  const slowly = (point: Point) => {
    apart = levelAt(last) + (last.y - point.y) / 3 / 127 - heightOf(point)
  }
  const finish = (note?: Note, velocity?: number) => {
    if (!note || velocity === undefined) return
    editor.velocity = velocity
    editor.hear({ ...note, velocity })
    editor.say(`Velocity ${Math.round(velocity * 127)}, ` + editor.describe([note]))
  }
  // All that starts together moves together, except for the pieces of a kit.
  const beside = (note: Note) =>
    notes.filter((n) => Math.abs(n.at - note.at) < 0.01 && (editor.pitched || n.pitch === note.pitch))
  if (grabbed && !editor.selected.has(grabbed)) editor.select(beside(grabbed))
  const chosen = editor.selected
  const wide = grabbed && [...chosen].some((n) => Math.abs(n.at - grabbed.at) > 0.01)

  if (grabbed && (wide || editor.tool === "select")) {
    let level: number | undefined
    return {
      cursor: "level",
      flat: true,
      move(point, { shiftKey }) {
        if (shiftKey) slowly(point)
        last = point
        level = levelAt(point)
        page.show(level)
        editor.apply(weigh(part, chosen, level / grabbed.velocity), key)
      },
      end: () => finish(grabbed, level),
    }
  }

  const levels = new Map<Note, number>()
  const write = () => {
    const selected: Note[] = []
    const next = part.map((n) => {
      const velocity = levels.get(n)
      const copy = velocity === undefined ? n : { ...n, velocity }
      if (chosen.has(n)) selected.push(copy)
      return copy
    })
    editor.apply({ notes: next, selected }, key)
  }
  // Far from the head of a stem the first press makes it jump there.
  const jumps = grabbed && !fine && Math.abs(apart) * look.lane >= 7
  if (jumps) apart = 0
  const placeOf = (n: Note) => n.at * view.beat - view.left + 3
  let touched = grabbed
  // The stem that was taken goes up and down until the pointer leaves it.
  let held = grabbed
  function paint(point: Point, slow = false) {
    if (slow) slowly(point)
    const [a, b] = [last, point]
    if (held && !slow && Math.abs(b.x - placeOf(held)) > (page.finger ? 18 : 8)) held = undefined
    const seen = new Set<number>()
    for (const n of notes) {
      const x = placeOf(n)
      const under = n === held
      const passed = x >= Math.min(a.x, b.x) - 1 && x <= Math.max(a.x, b.x) + 1
      if (!under && (!passed || (held && slow))) continue
      if (grabbed && !editor.pitched && n.pitch !== grabbed.pitch) continue
      if (seen.has(n.at)) continue
      seen.add(n.at)
      const part = a.x === b.x ? 1 : clamp((x - a.x) / (b.x - a.x), 0, 1)
      const y = under ? b.y : a.y + (b.y - a.y) * part
      const level = levelAt({ ...b, y })
      const group = beside(n)
      const loudest = Math.max(...group.map((other) => other.velocity))
      for (const other of group) levels.set(other, clamp((other.velocity * level) / loudest, softest, 1))
      touched = n
      page.show(level)
    }
    last = point
    if (levels.size) write()
  }
  if (jumps) paint(from)
  return {
    cursor: "level",
    flat: true,
    move: (point, { shiftKey }) => paint(point, shiftKey),
    end: () => finish(touched, touched && levels.get(touched)),
  }
}
