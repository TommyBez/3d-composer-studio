import { laidOut } from "../../music/bars.ts"
import { maxNotes } from "../../music/notation.ts"
import {
  instruments,
  maxBars,
  roleOf,
  setTrack,
  styleGroups,
  styleInfo,
  trackIds,
  trackName,
  type Channel,
  type Project,
  type Song,
  type Style,
  type Take,
  type TrackId,
} from "../../music/session.ts"
import { parseChord, plural } from "../../music/theory.ts"

/* Styles */

type Found = { style: Style; by?: string }
export type FoundGroup = { group: string; styles: Found[] }

// Without accents, spaces and marks: "drum and bass" finds "Drum & bass".
const plain = (text: string) =>
  text
    .normalize("NFD")
    .toLowerCase()
    .replace(/&|\band\b/g, "n")
    .replace(/[^a-z0-9 ]/g, "")
const compact = (text: string) => plain(text).replaceAll(" ", "")

// Whether a style is usually played at this tempo.
const fits = (style: Style, word: string) => {
  const [slowest, fastest] = styleInfo[style].range
  return style !== "Free" && /^\d+$/.test(word) && +word >= slowest && +word <= fastest
}

// By name, by family and by tempo. An instrument is looked for only when no
// name matches, as "bass" is in every band.
export function findStyles(query: string): FoundGroup[] {
  const words = plain(query).split(" ").filter(Boolean)
  function search(match: (style: Style, word: string) => string | undefined): FoundGroup[] {
    return Object.entries(styleGroups).flatMap(([group, styles]) => {
      const found = (styles as readonly Style[]).flatMap((style): Found[] => {
        const own = compact(style + group)
        const by = words.map((word) => (own.includes(word) || fits(style, word) ? "" : match(style, word)))
        return by.includes(undefined) ? [] : [{ style, by: by.find(Boolean) }]
      })
      return found.length ? [{ group, styles: found }] : []
    })
  }
  const named = search(() => undefined)
  if (named.length) return named
  return search((style, word) => {
    const player = styleInfo[style].band.find(([, sound]) => compact(instruments[sound]).includes(word))
    return player && instruments[player[1]]
  })
}

const listed = (names: string[]) =>
  names.length > 1 ? names.slice(0, -1).join(", ") + " and " + names.at(-1) : names[0]
const list = (ids: TrackId[], song: Song) => {
  const names = ids.slice(0, ids.length > 5 ? 4 : 5).map((id) => trackName(id, song))
  if (ids.length > 5) names.push(ids.length - 4 + " more")
  return listed(names)
}

// Who has come with a band, who has gone and who plays something else.
export function playersChanged(before: Song, after: Song) {
  const heard = (song: Song) => trackIds(song).filter((id) => song.tracks[id].enabled)
  const [were, are] = [heard(before), heard(after)]
  const players = (ids: TrackId[], { tracks }: Song) =>
    listed(ids.map((id) => tracks[id].name ?? instruments[tracks[id].instrument]))
  const come = are.filter((id) => !were.includes(id))
  const gone = were.filter((id) => !are.includes(id))
  const left = gone.filter((id) => !after.tracks[id])
  const muted = gone.filter((id) => after.tracks[id])
  const others = are.filter(
    (id) => were.includes(id) && before.tracks[id].instrument !== after.tracks[id].instrument,
  )
  const plays = (id: TrackId) =>
    trackName(id, before) +
    (/^(harmony|drums)$/.test(roleOf(id)) ? " now play " : " now plays ") +
    instruments[after.tracks[id].instrument]
  const names = others.map((id) => trackName(id, before))
  return [
    come.length && players(come, after) + " joined.",
    left.length && players(left, before) + " left.",
    muted.length && players(muted, before) + (muted.length > 1 ? " are muted." : " is muted."),
    others.length &&
      (others.length > 3 ? listed(names) + " have a new sound" : others.map(plays).join(", ")) + ".",
  ]
    .filter(Boolean)
    .join(" ")
}

// Which parts a style can change: those that nobody has written.
export function reachOf(song: Song) {
  const playing = trackIds(song).filter((id) => song.tracks[id].enabled && id !== "vocal")
  const written = playing.filter((id) => {
    const { notes, figure, pattern } = song.tracks[id]
    return notes || figure || pattern
  })
  const free = playing.filter((id) => !written.includes(id))
  if (!playing.length) return "Nobody plays yet. Add the band to hear it."
  if (!free.length) return "Every part here is written, so only swing and feel change."
  const follow = list(free, song) + (free.length === 1 ? " follows it." : " follow it.")
  if (!written.length) return follow
  return (
    follow + " " + list(written, song) + (written.length === 1 ? " stays as written." : " stay as written.")
  )
}

/* Chords */

const between = /[\s,|·;]+/
export const chordsIn = (text: string) => text.split(between).filter(Boolean)
export const endsWord = (text: string) => between.test(text)

// What is wrong with it, and what would be right.
export function chordProblem(text: string) {
  const shown = "“" + (text.length > 18 ? text.slice(0, 17) + "…" : text) + "”"
  if (/^h/i.test(text)) return shown + " is not a chord here. The note H is written B."
  const [, note, , bass] = /^([a-g][#b♯♭]?)([^/]*)(\/.*)?$/i.exec(text) ?? []
  if (!note) return shown + " is not a chord. Begin with a note from A to G, as in Am7, F#dim or G/B."
  const root = note[0].toUpperCase() + note.slice(1)
  if (bass && parseChord(text.slice(0, -bass.length)))
    return shown + " needs a note after the slash, the one for the bass, as in " + root + "/E."
  const kinds = ["m", "7", "maj7", "sus4"].map((kind) => root + kind).join(", ")
  return shown + " begins well, but its kind is unknown. Try " + kinds + " or " + root + "dim."
}

export type Drafts = Record<number, string>
// Writes a list of chords from a bar on. A wrong one stays as a draft on its
// bar, and an empty bar or % repeats the one before, as on paper.
export function writeChords(progression: string[], at: number, words: string[]) {
  const next = [...progression]
  const drafts: Drafts = {}
  const fitting = words.slice(0, maxBars - at)
  fitting.forEach((word, i) => {
    const before = next[at + i - 1] ?? next[at + i]
    const chord = word === "%" || !word ? before : parseChord(word)?.name
    if (!chord) drafts[at + i] = word
    next[at + i] = chord ?? next[at + i] ?? before
  })
  return { progression: next, drafts, left: words.length - fitting.length }
}

// What comes back every `period` beats, written out from the beginning to `end`.
function laps<T extends { at: number }>(all: T[], period: number, end: number) {
  const starts = Array.from({ length: Math.ceil(end / period) }, (_, lap) => lap * period)
  return starts.flatMap((from) => all.map((n) => ({ ...n, at: n.at + from }))).filter((n) => n.at < end)
}

// The whole song once more, as it is heard now. A rhythm or a voice of another
// length first becomes as long as the song: the second time begins like the first.
export function playTwice({ take, ...project }: Project): Project {
  const { song } = project
  const { progression } = song
  if (progression.length * 2 > maxBars) throw new Error(`A song can have up to ${maxBars} bars.`)
  const end = progression.length * 4
  let next: Song = { ...song, progression: [...progression, ...progression] }
  for (const id of trackIds(song)) {
    const { notes, figure, pattern, rests } = song.tracks[id]
    let patch: Partial<Channel> = {}
    if (notes) {
      const inside = notes.filter((n) => n.at < end)
      if (inside.length * 2 > maxNotes)
        throw new Error(`${trackName(id, song)} would have more than ${plural(maxNotes, "note")}.`)
      patch = { notes: laps(inside, end, end * 2) }
    } else if (figure && (end * 4) % figure.length) {
      const steps = figure.repeat(Math.ceil((end * 4) / figure.length)).slice(0, end * 4)
      // Without attacks it would be no figure at all, and the style would play.
      patch = /[1-8x]/.test(steps) ? { figure: steps } : { notes: [] }
    } else if (pattern && end % pattern.period) {
      const strokes = laps(pattern.strokes, pattern.period, end)
      patch = strokes.length ? { pattern: { period: end, strokes } } : { notes: [] }
    }
    if (rests) patch.rests = rests.flatMap((bar) => (bar < end / 4 ? [bar, bar + end / 4] : []))
    next = setTrack(next, id, patch)
  }
  return { ...project, song: next, ...(take && { take: end % take.beats ? sungFor(take, end) : take }) }
}
function sungFor(take: Take, beats: number): Take {
  const { samples, sampleRate, bpm } = take
  const length = Math.round((beats * 60 * sampleRate) / bpm)
  return { ...take, beats, samples: laidOut(samples, length, Math.round(sampleRate / 250)) }
}
