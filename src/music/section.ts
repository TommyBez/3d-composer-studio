import { restBars } from "./bars.ts"
import { isWritten } from "./edits.ts"
import { early, wholePart } from "./score.ts"
import { loopBeats, setTrack, type Note, type Song, type TrackId } from "./session.ts"

// Some bars of the song, in beats from its beginning.
export type Section = { from: number; to: number }

export const wholeSong = (song: Song): Section => ({ from: 0, to: loopBeats(song) })
export const within = ({ from, to }: Section, beat: number) => beat >= from && beat < to
const isWhole = (song: Song, { from, to }: Section) => !from && to === loopBeats(song)

// What is left of a section when bars go.
export function fitted(section: Section, song: Song): Section | undefined {
  const end = loopBeats(song)
  if (section.to <= end) return section
  return section.from < end ? { ...section, to: end } : undefined
}

// The bars around a beat that somebody would want to hear again: four of them,
// or fewer in a short song.
export function sectionAt(song: Song, beat: number): Section {
  const bars = song.progression.length
  const size = bars > 7 ? 4 : bars > 2 ? 2 : 1
  const first = Math.floor(beat / 4 / size) * size
  return { from: first * 4, to: Math.min(first + size, bars) * 4 }
}

// Its bars, counted from zero.
export const barsOf = ({ from, to }: Section) =>
  Array.from({ length: (to - from) / 4 }, (_, i) => from / 4 + i)

// The song as if there were only those bars.
export const songOf = (song: Song, section: Section): Song =>
  isWhole(song, section)
    ? song
    : { ...song, progression: song.progression.slice(section.from / 4, section.to / 4) }

// A note as it is heard when a section repeats, from the beginning of it. An
// attack that comes a little early is the first of the next bar. What was already
// sounding comes in with the section, unless it is a stroke.
export type Heard = Pick<Note, "at" | "length"> & { note: Note }
export function heardIn(notes: Note[], { from, to }: Section, strokes: boolean): Heard[] {
  return notes.flatMap((note) => {
    const { at, length } = note
    const [start, end] = [Math.max(at, from), Math.min(at + length, to)]
    if (at >= to - early || end <= start) return []
    if (at < from - early && (strokes || end < from + 0.1)) return []
    // Its expression is spread evenly over a sung note.
    const points = note.expression?.length ?? 0
    const [first, last] = [start, end].map((beat) => Math.round(((beat - at) / length) * points))
    const whole = !points || last - first === points
    const heard = whole ? note : { ...note, expression: note.expression!.slice(first, last) }
    return [{ at: start - from, length: end - start, note: heard }]
  })
}

// The part of a track without what is written in a section, for something else to
// take its place. What was held into it stops there.
function around(notes: Note[], { from, to }: Section) {
  const inside = (n: Note) => n.at >= from - early && n.at < to - early
  return notes
    .filter((n) => !inside(n))
    .map((n) => (n.at < from && n.at + n.length > from ? { ...n, length: from - n.at } : n))
}

// New notes in place of those of a section, counted from its beginning. The rest
// of the part stays, and so do its silent bars.
export function written(song: Song, id: TrackId, notes: Note[], section: Section): Song {
  const part = song.tracks[id]
  // Nobody has heard the automatic part of a track that was off.
  const before = part.notes ?? (isWritten(part) || part.enabled ? wholePart(song, id) : [])
  const { from } = section
  const next = [...around(before, section), ...notes.map((n) => ({ ...n, at: n.at + from }))]
  next.sort((a, b) => a.at - b.at || a.pitch - b.pitch)
  return restBars(setTrack(song, id, { enabled: true, notes: next }), id, barsOf(section), false)
}
