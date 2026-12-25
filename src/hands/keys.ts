import { entry, kitAlias, kitHits, type SynthSound } from "../music/catalog.ts"
import { swung } from "../music/score.ts"
import {
  isPitched,
  loopBeats,
  roleOf,
  secondsPerBeat,
  type Note,
  type Song,
  type TrackId,
} from "../music/session.ts"
import { clamp, mod } from "../music/theory.ts"

// The white keys of a piano from A, the black ones in the row above, as in the
// other studios. These are places on the keyboard and not letters, so that every
// national layout can play.
export const pianoKeys = [
  ...["KeyA", "KeyW", "KeyS", "KeyE", "KeyD", "KeyF", "KeyT", "KeyG", "KeyY", "KeyH", "KeyU", "KeyJ"],
  ...["KeyK", "KeyO", "KeyL", "KeyP", "Semicolon", "Quote"],
]
export const padKeys = [
  ...["KeyA", "KeyS", "KeyD", "KeyF", "KeyG", "KeyH", "KeyJ"],
  ...["KeyQ", "KeyW", "KeyE", "KeyR", "KeyT", "KeyY", "KeyU"],
]
// What a beat is made of lies under the fingers, the rest one row above.
const kit = [36, 38, 42, 46, 39, 41, 48, 49, 51, 37, 44, 45, 53, 56]

export const lowest = 12
export const highest = 107

export function piecesOf(song: Song, id: TrackId): readonly number[] {
  return roleOf(id) === "drums" ? kit : (entry(song.tracks[id].instrument as SynthSound).hits ?? [])
}

// The note under a key of the computer, if there is one.
export function noteUnder(code: string, song: Song, id: TrackId, base: number): number | undefined {
  if (!isPitched(id)) return piecesOf(song, id)[padKeys.indexOf(code)]
  const step = pianoKeys.indexOf(code)
  return step >= 0 && base + step <= highest ? base + step : undefined
}

// What a kit does not have is played on the piece that comes closest.
const alike: Record<number, number> = { ...kitAlias, 54: 42, 31: 37, 69: 42 }
// The note a MIDI keyboard asks for. Percussion answers from any key: its few
// strokes have numbers that no small keyboard reaches.
export function noteFrom(midi: number, song: Song, id: TrackId): number | undefined {
  if (isPitched(id)) return midi >= lowest && midi <= highest ? midi : undefined
  if (roleOf(id) === "drums") return kitHits.includes(midi) ? midi : alike[midi]
  const pieces = piecesOf(song, id)
  return pieces.includes(midi) ? midi : pieces[mod(midi, pieces.length || 1)]
}

// Spacing of the lines to which the notes played are moved, in beats. Zero
// leaves them where they were played.
export const grids = [
  { value: 0.5, name: "1/8" },
  { value: 1 / 3, name: "1/8 triplets" },
  { value: 0.25, name: "1/16" },
  { value: 1 / 6, name: "1/16 triplets" },
  { value: 0.125, name: "1/32" },
  { value: 0, name: "As played" },
]

// When a line of the grid is heard, with the swing of the song. A note a hair
// away from it is not on the line.
const beside = 0.0026
const heard = (song: Song, at: number) =>
  Math.abs(at * 4 - Math.round(at * 4)) < 0.01 ? swung(song, at) : at

// The line that was meant. A player follows what is heard, so a line counts from
// where the swing of the song puts it.
export function nearestLine(song: Song, beat: number, grid: number) {
  if (!grid) return Math.max(0, beat)
  const around = Math.round(beat / grid)
  const [line] = [around - 1, around, around + 1].sort(
    (a, b) => Math.abs(heard(song, a * grid) - beat) - Math.abs(heard(song, b * grid) - beat),
  )
  return Math.max(0, line) * grid
}

// A key held while the song played, in beats since it started.
export type Played = { pitch: number; from: number; to: number; velocity: number }

const shortest = 0.06
const round = (n: number) => +n.toFixed(4)

// How a key becomes a note of the song, and the beat at which the song will have
// finished playing it, on the same lap.
export function noteOf(
  song: Song,
  id: TrackId,
  { pitch, from, to, velocity }: Played,
  grid: number,
): { note: Note; over: number } {
  const loop = loopBeats(song)
  const pitched = isPitched(id)
  let start = nearestLine(song, from, grid)
  // Whoever anticipates the first beat by an instant, and holds the key over it,
  // means that beat: at the end of the loop the note would last that instant.
  const first = Math.ceil(from / loop) * loop
  const early = first - from
  const near = pitched && to - first > early ? 0.15 : 0.08
  if (first > 0 && early < near && early * secondsPerBeat(song) < 0.08) start = first
  let at = round(mod(start, loop))
  if (loop - at < shortest) {
    at = 0
    start = Math.ceil(start / loop) * loop
  }
  // Long notes end on a line as well. A short one stays as short as it was.
  const end = grid && to - from >= grid * 0.75 ? Math.max(start + grid, nearestLine(song, to, grid)) : 0
  const lasts = end ? end - start : grid ? to - from : to - start
  // As played is as played: on a line, the swing would move it once more.
  if (!grid && heard(song, at) !== at) at = round(Math.round(at * 4) / 4 + beside)
  const length = pitched ? round(clamp(lasts, shortest, loop - at)) : 0.24
  return {
    note: { pitch, at, length, velocity: +clamp(velocity, 0.01, 1).toFixed(3) },
    over: Math.max(heard(song, start) + length, heard(song, start + length)),
  }
}

// The part with new notes on top. A note played twice on the same line, on two
// laps of the loop, is the last one.
export function withNotes(part: Note[], notes: Note[]): Note[] {
  const place = (n: Note) => n.pitch + "@" + round(n.at)
  const fresh = new Map(notes.map((note) => [place(note), note]))
  return [...part.filter((n) => !fresh.has(place(n))), ...fresh.values()].sort(
    (a, b) => a.at - b.at || a.pitch - b.pitch,
  )
}
