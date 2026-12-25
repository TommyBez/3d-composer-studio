import { maxNotes } from "../../../music/notation.ts"
import { wholePart } from "../../../music/score.ts"
import { isPitched, loopBeats, type Note, type TrackId } from "../../../music/session.ts"
import { clamp, mod, plural } from "../../../music/theory.ts"
import type { LogEntry, Studio } from "../../../studio.ts"
import {
  add,
  copy,
  described,
  grids,
  highest,
  hitRows,
  humanize,
  isLoose,
  lineBefore,
  lowest,
  move,
  paste,
  quantize,
  raise,
  remove,
  rowOf,
  soundingLength,
  step,
  stretch,
  strokeLength,
  transpose,
  type Clip,
  type Edit,
  type Grid,
} from "./editing.ts"

export type Tool = "draw" | "select"
const keys = Array.from({ length: highest - lowest + 1 }, (_, i) => highest - i)
const nothing: Note[] = []
const nobody: ReadonlySet<Note> = new Set()

// Notes after the end of a loop that became shorter are kept, out of sight.
const inside = new WeakMap<Note[], { beats: number; notes: Note[] }>()
function insideLoop(part: Note[], beats: number) {
  let last = inside.get(part)
  if (last?.beats !== beats) {
    const notes = part.every((n) => n.at < beats) ? part : part.filter((n) => n.at < beats)
    inside.set(part, (last = { beats, notes }))
  }
  return last.notes
}

// With what is written in the bars where the track rests: it may play them again.
export const partOf = (s: Studio, id: TrackId) => {
  const channel = s.song.tracks[id]
  return channel ? (channel.notes ?? wholePart(s.song, id)) : nothing
}

// The part that is open, what is selected in it and every way to change it by
// hand. How the editor is set outlives the panel: another track, or the same one
// tomorrow, finds it as it was left.
export class Editor {
  tool: Tool = "draw"
  grid: Grid = "1/16"
  // Of the last note that was used: the next one will be like it.
  length = 0.5
  velocity = 107 / 127
  // Width of a bar and height of a row. Zero is what suits the part.
  zoom = 0
  row = 0
  allPieces = false
  id: TrackId = "lead"
  part: Note[] = nothing
  selected = nobody
  // The selection is only what was just added: a new one takes its place.
  fresh = false
  // Where the keyboard writes, shown while it is used.
  cursor = { at: 0, pitch: 60 }
  typing = false
  clip?: Clip
  // The scroll of the page: time is common to all tracks, height is not.
  left = 0
  tops = new Map<TrackId, number>()
  // What the page does for a command that comes from elsewhere.
  reveal: (note: Pick<Note, "at" | "pitch">) => void = () => {}
  say: (text: string) => void = () => {}
  private song?: string
  // The last thing written in the history of the song that was looked at.
  private read?: LogEntry
  private untold = false
  private chosen = new WeakMap<Note[], ReadonlySet<Note>>()
  private listeners = new Set<() => void>()

  constructor(readonly s: Studio) {}
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  set(patch: Partial<Pick<Editor, "tool" | "grid" | "length" | "zoom" | "row" | "allPieces" | "typing">>) {
    Object.assign(this, patch)
    this.listeners.forEach((listener) => listener())
  }

  get beats() {
    return loopBeats(this.s.song)
  }
  get per() {
    return grids[this.grid]
  }
  get pitched() {
    return isPitched(this.id)
  }
  get notes() {
    return insideLoop(this.part, this.beats)
  }
  get rows(): readonly number[] {
    const { id, notes, allPieces, s } = this
    return this.pitched ? keys : hitRows(id, s.song.tracks[id].instrument, notes, allPieces)
  }
  get written() {
    return !!this.s.song.tracks[this.id]?.notes
  }

  // The song may have changed under the editor: another track, an undo, the AI.
  // An undo finds the selection of that time, any other change the same notes.
  // Called while the page is being rendered, it tells the others afterwards.
  follow(id: TrackId) {
    const part = partOf(this.s, id)
    if (id === this.id && part === this.part) return
    // Another song opens at its beginning, and each track where its notes are.
    if (this.s.project.id !== this.song) {
      this.song = this.s.project.id
      this.left = 0
      this.tops.clear()
    }
    const before = this.selected
    const same = id === this.id
    this.id = id
    this.part = part
    if (!same) this.cursor = { at: 0, pitch: middle(this.notes) }
    const places = new Set([...before].map((n) => n.pitch + " " + n.at))
    const kept = same && this.notes.filter((n) => places.has(n.pitch + " " + n.at))
    this.selected = (same && this.chosen.get(part)) || new Set(kept || [])
    this.fresh = false
    this.untold = true
  }
  // Returns whether there was something to tell.
  told() {
    if (!this.untold) return false
    this.untold = false
    this.listeners.forEach((listener) => listener())
    return true
  }
  // Returns whether what is new has just been sung: its notes arrive together.
  sung() {
    const [last] = this.s.history
    if (last === this.read) return false
    this.read = last
    return last?.source === "record"
  }
  select(notes: Iterable<Note>, fresh = false) {
    this.selected = new Set(notes)
    this.fresh = fresh
    this.chosen.set(this.part, this.selected)
    this.listeners.forEach((listener) => listener())
  }
  // Every change passes from here. Returns whether the song has taken it.
  apply(edit: Edit | undefined, key?: string, fresh = false) {
    const { s, id } = this
    if (!edit) return false
    if (edit.notes !== this.part) {
      s.track(id, { enabled: true, notes: edit.notes }, key)
      if (s.song.tracks[id]?.notes !== edit.notes) return false
      this.part = edit.notes
    }
    this.select(edit.selected, fresh)
    return true
  }
  hear(note: Pick<Note, "pitch" | "velocity"> & { length?: number }) {
    const { s, id } = this
    if (!s.playing && !s.locked) void s.engine.audition(id, { at: 0, length: 0.5, ...note })
  }
  describe(notes: Iterable<Note> = this.selected) {
    const [first, ...others] = notes
    if (!first) return "Nothing selected"
    const text = described(first.at, first.pitch, this.pitched)
    return others.length ? text + ", " + (others.length + 1) + " selected" : text
  }

  /* Commands. Without a selection those of the menu are about the whole part. */

  private get group() {
    return this.selected.size ? this.selected : new Set(this.notes)
  }
  private change(edit: Edit | undefined, done: string, key?: string) {
    if (edit && !this.selected.size) edit = { ...edit, selected: [] }
    if (this.apply(edit, key)) this.say(done)
  }
  get canQuantize() {
    return [...this.group].some((n) => isLoose(n, this.per))
  }
  quantize = () => {
    if (!this.canQuantize) return
    this.change(quantize(this.part, this.group, this.per, this.beats), "Quantized to " + this.grid)
  }
  octave(by: 1 | -1) {
    const edit = this.pitched ? transpose(this.part, this.group, by * 12) : undefined
    if (!edit) return this.say("There is no room for another octave")
    this.change(edit, by > 0 ? "One octave up" : "One octave down", "octave-" + this.id)
  }
  humanize = () => this.change(humanize(this.part, this.group), "Velocities humanized")
  // From 1 to 127, as everybody counts them. Of several notes it is the average.
  get level() {
    let sum = 0
    for (const { velocity } of this.selected) sum += velocity
    return (sum / this.selected.size) * 127
  }
  setLevel = (level: number) => {
    const edit = raise(this.part, this.selected, (level - this.level) / 127)
    if (this.apply(edit, "velocity-" + this.id)) this.velocity = level / 127
  }
  selectAll = () => {
    this.select(this.notes)
    this.say(this.notes.length ? plural(this.notes.length, "note") + " selected" : "No notes")
  }
  remove = (gone = this.selected) => {
    if (!gone.size) return
    const kept = [...this.selected].filter((n) => !gone.has(n))
    if (this.apply({ ...remove(this.part, gone), selected: kept }))
      this.say(plural(gone.size, "note") + " deleted")
  }
  clear = () => this.remove(new Set(this.notes))
  copy() {
    if (!this.selected.size) return false
    const { from, ...clip } = copy(this.selected, this.per, this.pitched)
    this.clip = clip
    // Pasting at once continues from here.
    this.cursor.at = mod(from + clip.span, this.beats)
    this.say(plural(clip.notes.length, "note") + " copied")
    return true
  }
  cut() {
    const from = Math.min(...[...this.selected].map((n) => n.at))
    if (!this.copy()) return
    this.remove()
    this.cursor.at = lineBefore(from, this.per)
  }
  paste(at = this.cursor.at) {
    const { clip, s, pitched } = this
    if (!clip) return
    if (clip.pitched !== pitched)
      return s.error(
        pitched
          ? "The strokes you copied belong to a percussion track."
          : "The notes you copied belong to a melodic track.",
      )
    this.place(clip, at)
  }
  duplicate = () => {
    if (!this.selected.size) return
    const { from, ...clip } = copy(this.selected, this.per, this.pitched)
    if (from + clip.span >= this.beats) return this.noRoom()
    this.place(clip, from + clip.span)
  }
  private place(clip: Clip, at: number) {
    const edit = paste(this.part, clip, at, this.beats)
    if (!this.apply(edit)) return this.full() || this.noRoom()
    this.cursor.at = mod(at + clip.span, this.beats)
    this.reveal(edit!.selected[0])
    this.say(plural(edit!.selected.length, "note") + " pasted")
  }
  // Whether a take is being recorded, which leaves the song as it is. The bar
  // that shows the recording hides the notices.
  refuse() {
    const { s } = this
    if (!s.locked) return false
    s.error("Finish recording before changing the song.")
    this.say("Finish recording before changing the song")
    return true
  }
  private noRoom() {
    this.s.notify("There is no room before the end of the loop")
  }
  // The most that a file can hold.
  full(more = 1) {
    if (this.part.length + more <= maxNotes) return false
    this.s.error(`A part can have up to ${maxNotes} notes.`)
    return true
  }

  /* The keyboard */

  // Moves the selection, or the cursor when nothing is selected.
  nudge(by: number, down: number) {
    const { beats, per, rows, cursor, selected } = this
    if (!selected.size) {
      if (by) cursor.at = clamp(step(cursor.at, by, per), 0, beats - 1 / per)
      const row = clamp(Math.max(0, rowOf(rows, cursor.pitch)) + down, 0, rows.length - 1)
      cursor.pitch = rows[row]
      if (down) this.hear({ pitch: cursor.pitch, velocity: this.velocity })
      this.reveal(cursor)
      this.set({ typing: true })
      return this.say(described(cursor.at, cursor.pitch, this.pitched))
    }
    const [first] = [...selected].sort((a, b) => a.at - b.at)
    const to = { by: by ? step(first.at, by, per) - first.at : 0, down }
    const edit = move(this.part, selected, to, { beats, rows, least: Math.min(1 / per, 0.25) })
    if (edit.notes === this.part || !this.apply(edit, "nudge-" + this.id)) return
    this.settle(edit.selected)
    this.hear(edit.selected[0])
    this.say(this.describe())
  }
  resize(by: number) {
    const { per, beats, selected } = this
    if (!selected.size || !this.pitched) return
    const [first] = selected
    const end = first.at + soundingLength(first, beats)
    const edit = stretch(this.part, selected, step(end, by, per) - end, beats, 1 / per)
    if (!this.apply(edit, "resize-" + this.id)) return
    this.settle(edit.selected)
    this.say(this.describe() + ", " + lengthName(edit.selected[0].length))
  }
  enter() {
    const { beats, per, cursor, pitched } = this
    if (this.full()) return
    const at = Math.min(cursor.at, beats - 1 / per)
    const length = pitched ? Math.min(this.length, beats - at) : strokeLength(per)
    const note = { at, pitch: cursor.pitch, length, velocity: this.velocity }
    if (!this.apply(add(this.part, [note]))) return
    this.settle([note])
    this.hear(note)
    this.say("Added " + this.describe())
  }
  // To the note before or after, in the order of time.
  walk(by: 1 | -1) {
    const { notes, selected, cursor } = this
    if (!notes.length) return this.say("No notes")
    const places = [...selected].map((n) => notes.indexOf(n))
    const next = notes.findIndex((n) => n.at >= cursor.at)
    const from = places.length
      ? by > 0
        ? Math.max(...places) + 1
        : Math.min(...places) - 1
      : (next < 0 ? notes.length : next) - (by < 0 ? 1 : 0)
    const note = notes[mod(from, notes.length)]
    this.select([note])
    this.use(note)
    this.settle([note])
    this.hear(note)
    this.say(this.describe())
  }
  // What was used last is what the next note looks like.
  use({ length, velocity }: Note) {
    if (this.pitched) this.length = length
    this.velocity = velocity
  }
  // The cursor waits at the end of the selection, ready to go on.
  private settle(notes: Note[]) {
    const [note] = notes
    const end = Math.max(...notes.map((n) => n.at + (this.pitched ? n.length : 1 / this.per)))
    this.cursor.at = mod(lineBefore(end, this.per), this.beats)
    this.cursor.pitch = note.pitch
    this.reveal(note)
    this.set({ typing: true })
  }
}

// A pitch in the middle of a part, where the keyboard starts.
function middle(notes: Note[]) {
  if (!notes.length) return 60
  let [low, high] = [highest, lowest]
  for (const { pitch } of notes) {
    low = Math.min(low, pitch)
    high = Math.max(high, pitch)
  }
  return Math.round((low + high) / 2)
}

const names: Record<number, string> = { 1: "one beat", 2: "two beats", 4: "one bar", 0.5: "half a beat" }
const lengthName = (length: number) => names[length] ?? +length.toFixed(2) + " beats"

const editors = new WeakMap<Studio, Editor>()
export function editorOf(s: Studio) {
  let editor = editors.get(s)
  if (!editor) editors.set(s, (editor = new Editor(s)))
  return editor
}
