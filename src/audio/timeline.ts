import type { Note } from "../music/session.ts"

// Enumerate the half-open interval [from,to), including the wrap to beat zero.
// When seeking, notes already held at the playhead are resumed at their offset.
export function occurrences<T extends Pick<Note, "at" | "length">>(
  notes: T[],
  size: number,
  from: number,
  to: number,
  resume: boolean,
  emit: (note: T, beat: number, offset: number) => void,
) {
  const base = Math.floor(from / size) * size
  const epsilon = 1e-8
  for (let loop = base; loop < to; loop += size) {
    for (const n of notes) {
      const beat = loop + n.at
      if (beat >= to - epsilon) break
      if (beat >= from - epsilon) emit(n, Math.max(beat, from), 0)
      else if (resume && beat + n.length > from + 0.005) emit(n, from, from - beat)
    }
  }
}
