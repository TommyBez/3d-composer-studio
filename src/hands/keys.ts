import { entry, kitHits, type SynthSound } from "../music/catalog.ts"
import { swung } from "../music/score.ts"
import { isPitched, loopBeats, roleOf, type Note, type Song, type TrackId } from "../music/session.ts"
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

// General MIDI has several numbers for the same piece of a kit.
const alike: Record<number, number> = {
  ...{ 35: 36, 40: 38, 43: 41, 47: 45, 50: 48, 52: 49, 55: 49, 57: 49, 59: 51, 54: 42, 31: 37, 69: 42 },
}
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

// The line that was meant. A player follows what is heard, so a line counts from
// where the swing of the song puts it.
export function nearestLine(song: Song, beat: number, grid: number) {
  if (!grid) return Math.max(0, beat)
  const around = Math.round(beat / grid)
  const heard = (line: number) => {
    const at = line * grid
    return Math.abs(at * 4 - Math.round(at * 4)) < 0.01 ? swung(song, at) : at
  }
  const [line] = [around - 1, around, around + 1].sort(
    (a, b) => Math.abs(heard(a) - beat) - Math.abs(heard(b) - beat),
  )
  return Math.max(0, line) * grid
}

// A key held while the song played, in beats since it started.
export type Played = { pitch: number; from: number; to: number; velocity: number }

// The part with what was played on top. A note played twice on the same line, on
// two laps of the loop, is the last one.
export function withPlayed(song: Song, id: TrackId, part: Note[], played: Played[], grid: number): Note[] {
  const loop = loopBeats(song)
  const pitched = isPitched(id)
  const round = (n: number) => +n.toFixed(4)
  const fresh = new Map<string, Note>()
  for (const { pitch, from, to, velocity } of played) {
    const start = nearestLine(song, from, grid)
    const at = round(mod(start, loop))
    // Long notes end on a line as well. A short one stays as short as it was.
    const end = grid && to - from >= grid * 0.75 ? Math.max(start + grid, nearestLine(song, to, grid)) : 0
    const length = pitched ? round(clamp((end || start + to - from) - start, 0.06, loop - at)) : 0.24
    fresh.set(pitch + "@" + at, { pitch, at, length, velocity: +clamp(velocity, 0.01, 1).toFixed(3) })
  }
  const replaced = (n: Note) => fresh.has(n.pitch + "@" + round(n.at))
  return [...part.filter((n) => !replaced(n)), ...fresh.values()].sort(
    (a, b) => a.at - b.at || a.pitch - b.pitch,
  )
}
