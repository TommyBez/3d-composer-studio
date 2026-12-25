import { place } from "../../../music/bars.ts"
import { entry, hitNames, kitHits, type SynthSound } from "../../../music/catalog.ts"
import { maxNotes } from "../../../music/notation.ts"
import { roleOf, type Instrument, type Note, type TrackId } from "../../../music/session.ts"
import { clamp, noteName } from "../../../music/theory.ts"

// What the editor does to a part, without a page: lists of notes go in, new
// lists come out. A note is never changed in place, and what starts after the
// end of the loop is never touched: it comes back when the song grows.
export type Edit = { notes: Note[]; selected: Note[] }
type Selection = ReadonlySet<Note>

// How many lines each beat has.
export const grids = {
  "1/4": 1,
  "1/8": 2,
  "1/8 triplets": 3,
  "1/16": 4,
  "1/16 triplets": 6,
  "1/32": 8,
} as const
export type Grid = keyof typeof grids

// The octaves from C0 to B8, all that a file can hold.
export const lowest = 12
export const highest = 119
export const softest = 1 / 127

/* Time */

const near = 1e-6
// All the grids meet on 48 lines a beat: a sum of steps falls exactly on them.
function tidy(beat: number) {
  const line = Math.round(beat * 48) / 48
  return Math.abs(line - beat) < near ? line : beat
}
export const lineBefore = (beat: number, per: number) => Math.floor(beat * per + near) / per
export const lineAfter = (beat: number, per: number) => Math.ceil(beat * per - near) / per
export const nearestLine = (beat: number, per: number) => Math.round(beat * per) / per
const lastLine = (beats: number, per: number) => (beats * per - 1) / per

// Where a time dragged from `from` to `to` lands: on a line, or back where it
// was, so that a note between the lines can change pitch without being moved.
export function snap(from: number, to: number, per?: number) {
  if (!per) return to
  const line = nearestLine(to, per)
  return Math.abs(from - to) <= Math.abs(line - to) ? from : line
}
// The next line in a direction. A note between the lines reaches the closest first.
export function step(from: number, by: number, per: number) {
  const line = by < 0 ? lineBefore(from - 2 * near, per) : lineAfter(from + 2 * near, per)
  return line + (by - Math.sign(by)) / per
}

// The row of a pitch. Those of a keyboard follow each other, without a search.
export function rowOf(rows: readonly number[], pitch: number) {
  const row = rows[0] - pitch
  return rows[row] === pitch ? row : rows.indexOf(pitch)
}

/* Changes */

export const inOrder = (notes: Note[]) => notes.sort((a, b) => a.at - b.at || a.pitch - b.pitch)
export const soundingLength = (note: Note, beats: number) => Math.min(note.length, beats - note.at)

function changed(notes: Note[], selected: Selection, change: (note: Note) => Note): Edit {
  const edited: Note[] = []
  const next = notes.map((note) => {
    if (!selected.has(note)) return note
    const copy = change(note)
    edited.push(copy)
    return copy
  })
  return { notes: inOrder(next), selected: edited }
}
const unchanged = (notes: Note[], selected: Selection): Edit => ({ notes, selected: [...selected] })

// Moves the selection by some beats and some rows. It stops as a whole where the
// first of its notes meets the edge of the loop or the last row.
export function move(
  notes: Note[],
  selected: Selection,
  { by, down }: { by: number; down: number },
  { beats, rows, least }: { beats: number; rows: readonly number[]; least: number },
): Edit {
  let [first, last, top, bottom] = [Infinity, 0, Infinity, 0]
  for (const { at, pitch } of selected) {
    first = Math.min(first, at)
    last = Math.max(last, at)
    top = Math.min(top, rowOf(rows, pitch))
    bottom = Math.max(bottom, rowOf(rows, pitch))
  }
  by = clamp(by, -first, Math.max(0, beats - least - last))
  down = clamp(down, -top, rows.length - 1 - bottom)
  if (!selected.size || (Math.abs(by) < near && !down)) return unchanged(notes, selected)
  return changed(notes, selected, (n) => ({
    ...n,
    at: tidy(n.at + by),
    pitch: rows[rowOf(rows, n.pitch) + down],
  }))
}

// Moves the ends. No note becomes shorter than `least`, unless it already was.
export function stretch(notes: Note[], selected: Selection, by: number, beats: number, least: number): Edit {
  if (Math.abs(by) < near) return unchanged(notes, selected)
  return changed(notes, selected, (n) => {
    const length = soundingLength(n, beats)
    return { ...n, length: tidy(clamp(length + by, Math.min(length, least), beats - n.at)) }
  })
}

// Moves the starts, while the ends stay where they are.
export function trim(notes: Note[], selected: Selection, by: number, beats: number, least: number): Edit {
  if (Math.abs(by) < near) return unchanged(notes, selected)
  return changed(notes, selected, (n) => {
    const length = soundingLength(n, beats)
    const at = tidy(clamp(n.at + by, 0, n.at + length - Math.min(length, least)))
    return { ...n, at, length: tidy(n.length + n.at - at) }
  })
}

const together = (a: Note, b: Note) => a.pitch === b.pitch && Math.abs(a.at - b.at) < 0.01

// New notes take the place of those that would sound at the very same moment.
export function add(notes: Note[], fresh: Note[]): Edit | undefined {
  // There may be thousands: each is compared only with those of its beat.
  const beats = new Map<number, Note[]>()
  for (const note of fresh) {
    const beat = Math.floor(note.at)
    const others = beats.get(beat)
    if (others) others.push(note)
    else beats.set(beat, [note])
  }
  const taken = (note: Note) =>
    [note.at - 0.01, note.at + 0.01].some((at) =>
      beats.get(Math.floor(at))?.some((other) => together(note, other)),
    )
  const kept = notes.filter((n) => !taken(n))
  if (!fresh.length || kept.length + fresh.length > maxNotes) return
  return { notes: inOrder([...kept, ...fresh]), selected: fresh }
}
export const remove = (notes: Note[], gone: Selection): Edit => ({
  notes: notes.filter((n) => !gone.has(n)),
  selected: [],
})

export const isLoose = ({ at }: Note, per: number) => Math.abs(at - nearestLine(at, per)) > 1e-4
// A note that leans over the end stays on the last line of the loop.
export function quantize(notes: Note[], selected: Selection, per: number, beats: number): Edit {
  return changed(notes, selected, (n) =>
    isLoose(n, per) ? { ...n, at: Math.min(nearestLine(n.at, per), lastLine(beats, per)) } : n,
  )
}

// An octave that would not fit for all is not made at all.
export function transpose(notes: Note[], selected: Selection, by: number): Edit | undefined {
  for (const { pitch } of selected) if (pitch + by < lowest || pitch + by > highest) return
  return changed(notes, selected, (n) => ({ ...n, pitch: n.pitch + by }))
}

export function weigh(notes: Note[], selected: Selection, factor: number): Edit {
  if (Math.abs(factor - 1) < near) return unchanged(notes, selected)
  return changed(notes, selected, (n) => ({ ...n, velocity: clamp(n.velocity * factor, softest, 1) }))
}
// Louder or softer, all by the same amount.
export function raise(notes: Note[], selected: Selection, by: number): Edit {
  if (Math.abs(by) < near) return unchanged(notes, selected)
  return changed(notes, selected, (n) => ({ ...n, velocity: clamp(n.velocity + by, softest, 1) }))
}
// The small differences between the strokes of a hand.
export function humanize(notes: Note[], selected: Selection, random = Math.random): Edit {
  return changed(notes, selected, (n) => ({
    ...n,
    velocity: clamp(n.velocity * (0.86 + 0.26 * random()), 0.08, 1),
  }))
}

/* Copies */

// Notes counted from the line they start on, and where a repeat of them begins.
export type Clip = { notes: Note[]; span: number; pitched: boolean }

function extent(selected: Iterable<Note>) {
  let [first, last, end] = [Infinity, 0, 0]
  for (const { at, length } of selected) {
    first = Math.min(first, at)
    last = Math.max(last, at)
    end = Math.max(end, at + length)
  }
  return { first, last, end }
}

// Right after a few notes, on the next beat after a figure, on the next bar
// after a phrase. A tail that is held a little longer does not count.
export function copy(selected: Iterable<Note>, per: number, pitched: boolean): Clip & { from: number } {
  const { first, last, end } = extent(selected)
  const from = lineBefore(first, per)
  const length = end - from
  const [unit, tail] = length > 4.01 ? [4, 0.25] : length > 1.01 ? [1, 0.25] : [1 / per, 0.1 / per]
  let span = Math.max(1, Math.ceil((length - tail) / unit)) * unit
  while (span < last - from + near) span += unit
  return {
    notes: [...selected].map((n) => ({ ...n, at: n.at - from })),
    span: tidy(span),
    pitched,
    from,
  }
}
export function paste(notes: Note[], clip: Clip, at: number, beats: number) {
  const fresh = clip.notes.map((n) => ({ ...n, at: tidy(at + n.at) }))
  return add(
    notes,
    fresh.filter((n) => n.at < beats - near),
  )
}

/* Drums */

// The rows a beginner needs. The other pieces of the kit appear when a part
// uses them or on request.
const mainHits = [49, 46, 42, 41, 38, 36]
export function hitRows(id: TrackId, instrument: Instrument, notes: Note[], all: boolean) {
  const used = new Set(notes.map((n) => n.pitch))
  const kit = roleOf(id) === "drums"
  const own: readonly number[] = kit ? kitHits : (entry(instrument as SynthSound).hits ?? [])
  const shown = kit && !all ? own.filter((pitch) => mainHits.includes(pitch) || used.has(pitch)) : own
  // Strokes written for another instrument are still part of the music.
  return [...shown, ...[...used].filter((pitch) => !own.includes(pitch)).sort((a, b) => b - a)]
}

// How long a stroke is written and drawn: it has no length of its own.
export const strokeLength = (per: number) => 1 / Math.max(per, 4)

// The strokes in the cell that starts at `at`. Each belongs to the nearest
// sixteenth, or to a finer cell, even when it leans over the end of the loop.
export function strokesIn(notes: Note[], pitch: number, at: number, per: number, beats: number) {
  const fine = Math.max(per, 4)
  const cell = (beat: number) => Math.min(beats * fine - 1, Math.round(beat * fine))
  return notes.filter((n) => n.pitch === pitch && n.at < beats && cell(n.at) === cell(at))
}

/* The page */

// What is in view, in pixels. The rows go from the top down.
export type View = {
  beats: number
  rows: readonly number[]
  // The size of a beat and of a row.
  beat: number
  row: number
  left: number
  top: number
  width: number
  height: number
  // The length of all notes, in beats, where they are strokes.
  stroke?: number
}
export type Zone = "start" | "body" | "end"
// `beside`: the point is in the empty cell after the note, close to its end.
export type Hit = { note: Note; zone: Zone; beside?: boolean }

// A short note is still something one can see and take.
export const thinnest = 5
export function noteBox(view: View, note: Note) {
  const { beat, row, left, top, beats, rows, stroke } = view
  const width = Math.max(thinnest, (stroke ?? soundingLength(note, beats)) * beat)
  const x = Math.min(note.at * beat, beats * beat - Math.min(width, thinnest + 1)) - left
  return { x, y: rowOf(rows, note.pitch) * row - top, width: Math.min(width, beats * beat - left - x) }
}

// The note under a point, and which part of it. An end can be taken a little
// outside too, where no other note begins. A finger needs more room than a mouse.
export function noteAt(
  notes: Note[],
  view: View,
  x: number,
  y: number,
  { first, finger = false }: { first?: Selection; finger?: boolean } = {},
): Hit | undefined {
  const pitch = view.rows[Math.floor((y + view.top) / view.row)]
  if (pitch === undefined) return
  const outside = finger ? 16 : 4
  let close: Note | undefined
  let found: Note | undefined
  // The last one is on top, except for those that are selected.
  for (let i = notes.length - 1; i >= 0; i--) {
    const note = notes[i]
    if (note.pitch !== pitch) continue
    const box = noteBox(view, note)
    if (x >= box.x && x <= box.x + box.width) {
      if (first?.has(note)) {
        found = note
        break
      }
      found ??= note
    } else if (x > box.x && x <= box.x + box.width + outside) close ??= note
  }
  if (!found)
    return close && view.stroke === undefined ? { note: close, zone: "end", beside: true } : undefined
  if (view.stroke !== undefined) return { note: found, zone: "body" }
  const { x: from, width } = noteBox(view, found)
  const edge = finger ? Math.min(12, width / 4) : Math.min(7, width / 3)
  if (x > from + width - edge) return { note: found, zone: "end" }
  if (x < from + edge && width > (finger ? 56 : 20)) return { note: found, zone: "start" }
  return { note: found, zone: "body" }
}

// Where to look at a part: the first of the rows that fit the page when most of
// the notes are in view, and in the middle of it.
export function bestTop(notes: Note[], rows: readonly number[], fit: number) {
  const size = Math.min(rows.length, Math.max(1, Math.floor(fit)))
  if (!notes.length) return Math.max(0, rowOf(rows, 60) - Math.floor(size / 2))
  const counts = rows.map(() => 0)
  for (const { pitch } of notes) counts[rowOf(rows, pitch)]++
  let sum = 0
  let most = -1
  let [from, to] = [0, 0]
  for (let i = 0; i < rows.length; i++) {
    sum += counts[i] - (counts[i - size] ?? 0)
    const first = i - size + 1
    if (first < 0) continue
    if (sum > most) {
      most = sum
      from = to = first
    } else if (sum === most && to === first - 1) to = first
  }
  return Math.floor((from + to) / 2)
}

// The notes that a rectangle touches, given in beats and rows.
export type Box = { from: number; to: number; top: number; bottom: number }
export function notesIn(notes: Note[], view: View, box: Box) {
  const { beats, rows, stroke } = view
  return notes.filter((n) => {
    const row = rowOf(rows, n.pitch)
    const end = n.at + (stroke ?? soundingLength(n, beats))
    return row + 1 > box.top && row < box.bottom && end > box.from && n.at < box.to
  })
}

/* Words */

// Here there is room for the names that a small grid shortens.
const longNames: Record<number, string> = { 44: "Pedal hat", 46: "Open hat", 54: "Tambourine" }
export const pieceName = (pitch: number) => longNames[pitch] ?? hitNames[pitch] ?? noteName(pitch)
export function described(at: number, pitch: number, pitched: boolean) {
  const [bar, beat, sixteenth] = place(at)
  const name = pitched ? noteName(pitch) : pieceName(pitch)
  return `${name}, bar ${bar} beat ${beat}` + (sixteenth > 1 ? `, sixteenth ${sixteenth}` : "")
}
