import { loopBeats, maxBars, setTrack, trackIds, type Note, type Song } from "./session.ts"
import { chordAt, mod, pitchNames } from "./theory.ts"

// Written notes stay in their bar when the song grows or shrinks before it.
// Styles, figures and patterns follow the progression by themselves.
function eachPart(song: Song, move: (notes: Note[]) => Note[]) {
  let next = song
  for (const id of trackIds(song)) {
    const { notes } = song.tracks[id]
    if (notes) next = setTrack(next, id, { notes: move(notes) })
  }
  return next
}

// Repeats the bar `at` right after itself, with everything that is written in it.
export function repeatBar(song: Song, at: number): Song {
  const { progression } = song
  if (progression.length >= maxBars) throw new Error(`A song can have up to ${maxBars} bars.`)
  const from = at * 4
  const to = from + 4
  const next = eachPart(song, (notes) =>
    notes
      .flatMap((n) => {
        if (n.at < from) return [n]
        if (n.at >= to) return [{ ...n, at: n.at + 4 }]
        return [n, { ...n, at: n.at + 4 }]
      })
      .sort((a, b) => a.at - b.at || a.pitch - b.pitch),
  )
  return { ...next, progression: progression.toSpliced(at, 0, progression[at]) }
}

export function removeBar(song: Song, at: number): Song {
  const { progression } = song
  if (progression.length < 2) return song
  const from = at * 4
  const to = from + 4
  const next = eachPart(song, (notes) =>
    notes.flatMap((n) => {
      if (n.at >= to) return [{ ...n, at: n.at - 4 }]
      if (n.at >= from) return []
      // A note held through the bar loses only what sounded in it.
      const inside = Math.min(n.at + n.length, to) - from
      return [inside > 0 ? { ...n, length: Math.max(0.05, n.length - inside) } : n]
    }),
  )
  return { ...next, progression: progression.toSpliced(at, 1) }
}

export function changeChord(song: Song, at: number, chord: string): Song {
  return { ...song, progression: song.progression.with(at, chord) }
}

// "2.3.1": bar, beat and sixteenth, from one.
export function place(beat: number) {
  const step = Math.max(0, Math.floor(beat * 4 + 1e-6))
  return [Math.floor(step / 16) + 1, (Math.floor(step / 4) % 4) + 1, (step % 4) + 1] as const
}
export const clock = (song: Song, beat: number) => {
  const seconds = (Math.max(0, beat) * 60) / song.bpm
  return Math.floor(seconds / 60) + ":" + (seconds % 60).toFixed(1).padStart(4, "0")
}
export const lengthOf = (song: Song) => clock(song, loopBeats(song))

// The chords one reaches for first in a key, plain and with their seventh.
export function chordIdeas(first: string) {
  const { root, tones } = chordAt(first)
  const steps: [number, string, string][] = tones.includes(3)
    ? [
        [0, "m", "m7"],
        [3, "", "maj7"],
        [5, "m", "m7"],
        [7, "", "7"],
        [8, "", "maj7"],
        [10, "", "7"],
      ]
    : [
        [0, "", "maj7"],
        [2, "m", "m7"],
        [4, "m", "m7"],
        [5, "", "maj7"],
        [7, "", "7"],
        [9, "m", "m7"],
      ]
  const name = (step: number, quality: string) => pitchNames[mod(root + step, 12)] + quality
  return [steps.map(([step, plain]) => name(step, plain)), steps.map(([step, , rich]) => name(step, rich))]
}
