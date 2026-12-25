import { maxNotes, maxStrokes } from "./notation.ts"
import {
  loopBeats,
  maxBars,
  setTrack,
  trackIds,
  type Channel,
  type Note,
  type PianoPattern,
  type Song,
  type Take,
  type TrackId,
} from "./session.ts"
import { chordAt, mod, pitchNames } from "./theory.ts"

// How a song changes around one of its bars.
type Change = {
  // The places a bar has afterwards.
  bars: (bar: number) => number[]
  notes: <T extends Timed>(notes: T[]) => T[]
}
type Timed = Pick<Note, "at" | "length">

// What is written stays where it is in the music when the song grows or shrinks
// before it. Styles follow the progression by themselves, and so does a rhythm
// of a single bar. A longer one is written out over the song first: every bar
// has its own part of it.
function eachPart(song: Song, change: Change) {
  const count = song.progression.length
  let next = song
  for (const id of trackIds(song)) {
    const { notes, figure, pattern, rests } = song.tracks[id]
    let patch: Partial<Channel> | undefined
    if (notes) {
      patch = { notes: change.notes(notes) }
      if (patch.notes!.length > maxNotes) throw new Error(`A track can hold up to ${maxNotes} notes.`)
    } else if (figure && figure.length > 16) patch = figureAfter(figure, count, change)
    else if (pattern && pattern.period > 4) patch = patternAfter(pattern, count, change)
    if (rests) patch = { ...patch, rests: rests.flatMap(change.bars) }
    if (patch) next = setTrack(next, id, patch)
  }
  return next
}
function figureAfter(figure: string, count: number, change: Change): Partial<Channel> {
  const bars = figure.match(/.{16}/g)!
  const all = Array.from({ length: Math.max(count, bars.length) }, (_, i) => bars[i % bars.length])
  const next = all.flatMap((bar, i) => change.bars(i).map(() => bar)).slice(0, maxBars)
  // Without attacks it would be no figure at all, and the style would play.
  return next.some((bar) => /[1-8x]/.test(bar)) ? { figure: next.join("") } : { notes: [] }
}
function patternAfter({ period, strokes }: PianoPattern, count: number, change: Change): Partial<Channel> {
  const bars = Math.max(count, period / 4)
  const laps = Array.from({ length: Math.ceil((bars * 4) / period) }, (_, lap) => lap * period)
  const all = laps.flatMap((from) => strokes.map((s) => ({ ...s, at: s.at + from })))
  const next = change.notes(all.filter((s) => s.at < bars * 4))
  if (next.length > maxStrokes) throw new Error(`A rhythm can hold up to ${maxStrokes} chords.`)
  const after = Array.from({ length: bars }, (_, i) => change.bars(i).length).reduce((a, b) => a + b, 0)
  return next.length ? { pattern: { period: Math.min(after, maxBars) * 4, strokes: next } } : { notes: [] }
}

const inTime = (a: Timed & { pitch?: number }, b: Timed & { pitch?: number }) =>
  a.at - b.at || (a.pitch ?? 0) - (b.pitch ?? 0)

const repeating = (at: number): Change => {
  const [from, to] = [at * 4, at * 4 + 4]
  return {
    bars: (bar) => (bar < at ? [bar] : bar > at ? [bar + 1] : [bar, bar + 1]),
    notes: (notes) =>
      notes
        .flatMap((n) => {
          if (n.at >= to) return [{ ...n, at: n.at + 4 }]
          // Its copy strikes the same key again.
          if (n.at >= from)
            return [
              { ...n, length: Math.min(n.length, 4) },
              { ...n, at: n.at + 4 },
            ]
          // What is held through the whole bar is held through both.
          const held = n.at + n.length > to - 1e-6
          return [held ? { ...n, length: Math.min(n.length + 4, maxBars * 4) } : n]
        })
        // A song that was longer keeps the notes after its end. The last ones
        // would leave the longest song there can be, and no file could hold them.
        .filter((n) => n.at < maxBars * 4)
        .sort(inTime),
  }
}
const removing = (at: number): Change => {
  const [from, to] = [at * 4, at * 4 + 4]
  return {
    bars: (bar) => (bar < at ? [bar] : bar > at ? [bar - 1] : []),
    notes: (notes) =>
      notes.flatMap((n) => {
        if (n.at >= to) return [{ ...n, at: n.at - 4 }]
        if (n.at >= from) return []
        // A note held through the bar loses only what sounded in it.
        const inside = Math.min(n.at + n.length, to) - from
        return [inside > 0 ? { ...n, length: Math.max(0.05, n.length - inside) } : n]
      }),
  }
}

// Repeats the bar `at` right after itself, with everything that is written in it.
export function repeatBar(song: Song, at: number): Song {
  const { progression } = song
  if (progression.length >= maxBars) throw new Error(`A song can have up to ${maxBars} bars.`)
  const next = eachPart(song, repeating(at))
  return { ...next, progression: progression.toSpliced(at, 0, progression[at]) }
}

export function removeBar(song: Song, at: number): Song {
  const { progression } = song
  if (progression.length < 2) return song
  return { ...eachPart(song, removing(at)), progression: progression.toSpliced(at, 1) }
}

// The recorded voice goes along with a song of `count` bars, where the bar `at`
// is repeated or removed. It is laid out as it is heard, over and over up to the
// end of the song, and joined again where it is cut.
export function takeAfter(take: Take, count: number, at: number, what: "repeat" | "remove"): Take {
  const { samples, sampleRate, bpm, beats } = take
  const place = (bar: number) => Math.round((bar * sampleRate * 4 * 60) / bpm)
  const length = Math.max(count, Math.ceil(beats / 4))
  const heard = laidOut(samples, place(length), Math.round(sampleRate / 250))
  const change = what === "repeat" ? repeating(at) : removing(at)
  const order = Array.from({ length }, (_, bar) => bar)
    .flatMap((bar) => change.bars(bar).map(() => bar))
    .slice(0, maxBars)
  const next = new Float32Array(place(order.length))
  const fade = Math.round(sampleRate / 100)
  for (const [i, bar] of order.entries()) {
    const [start, from] = [place(i), place(bar)]
    next.set(heard.subarray(from, from + place(i + 1) - start), start)
    if (!i || order[i - 1] === bar - 1) continue
    // The sound of the bar before goes on under the first instants of this one.
    const before = place(order[i - 1]) + start - place(i - 1)
    for (let j = 0; j < fade; j++)
      next[start + j] = (next[start + j] * j + (heard[before + j] ?? 0) * (fade - j)) / fade
  }
  return { samples: next, sampleRate, bpm, beats: order.length * 4 }
}
// A loop from its beginning, over and over. Its ends come and go in a moment.
export function laidOut(samples: Float32Array, length: number, ramp: number) {
  const out = new Float32Array(length)
  for (let start = 0; start < length; start += samples.length) {
    const count = Math.min(samples.length, length - start)
    out.set(samples.subarray(0, count), start)
    for (let j = 0; j < Math.min(ramp, count / 2); j++) {
      out[start + j] *= j / ramp
      out[start + count - j - 1] *= j / ramp
    }
  }
  return out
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
