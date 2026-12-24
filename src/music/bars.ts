import { maxNotes } from "./notation.ts"
import { loopBeats, maxBars, setTrack, trackIds, type Note, type Song, type TrackId } from "./session.ts"
import { chordAt, mod, pitchNames } from "./theory.ts"

// Written notes and silent bars stay where they are in the music when the song
// grows or shrinks before them. Styles, figures and patterns follow the
// progression by themselves.
function eachPart(song: Song, move: (notes: Note[]) => Note[], shift: (bar: number) => number[]) {
  let next = song
  for (const id of trackIds(song)) {
    const { notes, rests } = song.tracks[id]
    if (notes) next = setTrack(next, id, { notes: move(notes) })
    if (rests) next = setTrack(next, id, { rests: rests.flatMap(shift) })
  }
  return next
}

// Repeats the bar `at` right after itself, with everything that is written in it.
export function repeatBar(song: Song, at: number): Song {
  const { progression } = song
  if (progression.length >= maxBars) throw new Error(`A song can have up to ${maxBars} bars.`)
  const from = at * 4
  const to = from + 4
  const next = eachPart(
    song,
    (notes) => {
      // A song that was longer keeps the notes after its end. The last ones
      // would leave the longest song there can be, and no file could hold them.
      const longer = notes
        .flatMap((n) => {
          if (n.at < from) return [n]
          if (n.at >= to) return [{ ...n, at: n.at + 4 }]
          return [n, { ...n, at: n.at + 4 }]
        })
        .filter((n) => n.at < maxBars * 4)
      if (longer.length > maxNotes) throw new Error(`A track can hold up to ${maxNotes} notes.`)
      return longer.sort((a, b) => a.at - b.at || a.pitch - b.pitch)
    },
    (bar) => (bar < at ? [bar] : bar > at ? [bar + 1] : [bar, bar + 1]),
  )
  return { ...next, progression: progression.toSpliced(at, 0, progression[at]) }
}

export function removeBar(song: Song, at: number): Song {
  const { progression } = song
  if (progression.length < 2) return song
  const from = at * 4
  const to = from + 4
  const next = eachPart(
    song,
    (notes) =>
      notes.flatMap((n) => {
        if (n.at >= to) return [{ ...n, at: n.at - 4 }]
        if (n.at >= from) return []
        // A note held through the bar loses only what sounded in it.
        const inside = Math.min(n.at + n.length, to) - from
        return [inside > 0 ? { ...n, length: Math.max(0.05, n.length - inside) } : n]
      }),
    (bar) => (bar < at ? [bar] : bar > at ? [bar - 1] : []),
  )
  return { ...next, progression: progression.toSpliced(at, 1) }
}

export function changeChord(song: Song, at: number, chord: string): Song {
  return { ...song, progression: song.progression.with(at, chord) }
}

// Other chords, and with them another length. A bar that goes takes its rests
// away, a new one starts without.
export function changeChords(song: Song, progression: string[]): Song {
  const bars = Math.min(song.progression.length, progression.length)
  let next = song
  for (const id of trackIds(song)) {
    const { rests } = song.tracks[id]
    if (rests?.some((bar) => bar >= bars))
      next = setTrack(next, id, { rests: rests.filter((bar) => bar < bars) })
  }
  return { ...next, progression }
}

export const isResting = (song: Song, id: TrackId, bar: number) => !!song.tracks[id].rests?.includes(bar)

// Silences a track in some bars, counted from zero, or lets it play there again.
// What is written in them is not touched.
export function restBars(song: Song, id: TrackId, bars: number[], on = true): Song {
  const { rests = [] } = song.tracks[id]
  const changed = bars.filter((bar) => song.progression[bar] && isResting(song, id, bar) !== on)
  if (!changed.length) return song
  return setTrack(song, id, {
    rests: on ? [...rests, ...changed] : rests.filter((bar) => !changed.includes(bar)),
  })
}

// Where a track is silent, from beat to beat within the loop. The score already
// leaves its notes out: this is for a recorded voice and for whoever draws.
export function restSpans(song: Song, id: TrackId) {
  const spans: [from: number, to: number][] = []
  for (const bar of song.tracks[id].rests ?? []) {
    if (!song.progression[bar]) break
    const last = spans.at(-1)
    if (last?.[1] === bar * 4) last[1] += 4
    else spans.push([bar * 4, bar * 4 + 4])
  }
  return spans
}
// The same bars counted from one, "1-4 16".
export const restText = (song: Song, id: TrackId) =>
  restSpans(song, id)
    .map(([from, to]) => (to - from > 4 ? from / 4 + 1 + "-" : "") + to / 4)
    .join(" ")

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
