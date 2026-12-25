import { phrase } from "./phrase.ts"
import { handPatterns } from "./hands.ts"
import { playOriginal } from "./originals.ts"
import { playGroove, playHands } from "./preset.ts"
import { isDrummer, isFingered, isKeyboard, rangeOf, settle, strumOf, type Player } from "./technique.ts"
import { degree, figurePitches, voicings } from "./voicing.ts"
import { entry, type SynthSound } from "./catalog.ts"
import type { Groove } from "./styles.ts"
import {
  audible,
  feelOf,
  isPitched,
  loopBeats,
  roleOf,
  styleInfo,
  swingsOf,
  trackIds,
  type Note,
  type Song,
  type TrackId,
} from "./session.ts"
import { chordAt, clamp, inRegister } from "./theory.ts"

export type Score = Record<TrackId, Note[]>
export { drumNames } from "./catalog.ts"

const playsChords = (id: TrackId) => roleOf(id) === "piano" || roleOf(id) === "harmony"
// Who else is playing, for the parts that depend on it.
const sections = new WeakMap<Song["tracks"], { bass: boolean; chords: TrackId[] }>()
function sectionOf(song: Song) {
  let section = sections.get(song.tracks)
  if (!section) {
    const on = trackIds(song).filter((id) => song.tracks[id].enabled)
    section = { bass: on.some((id) => roleOf(id) === "bass"), chords: on.filter(playsChords) }
    sections.set(song.tracks, section)
  }
  return section
}
const withBass = (song: Song) => sectionOf(song).bass
const alone = (song: Song, id: TrackId) =>
  !withBass(song) && sectionOf(song).chords.every((other) => other === id)

type Memo = Partial<Record<TrackId, { key: unknown[]; notes: Note[] }[]>>
const written: Memo = {}
const rested: Memo = {}
const played: Memo = {}
// Songs are edited by copy, so identical inputs are the same musical part.
// Keep the last ones of each track: moving a fader must not arrange it again,
// nor an undo, nor another song drawn next to the open one. An unchanged part
// keeps its identity. The arrays are shared, never edit them.
const kept = 12
function remember(memo: Memo, id: TrackId, key: unknown[], make: () => Note[]) {
  const last = (memo[id] ??= [])
  const found = last.findIndex((part) => part.key.every((value, i) => value === key[i]))
  if (found === 0) return last[0].notes
  const part = found > 0 ? last.splice(found, 1)[0] : { key, notes: make() }
  last.unshift(part)
  last.length = Math.min(last.length, kept)
  return part.notes
}

export function arrangeTrack(song: Song, id: TrackId): Note[] {
  const notes = wholePart(song, id)
  const { rests } = song.tracks[id]
  if (!rests?.length) return notes
  return remember(rested, id, [notes, rests], () => leaveOut(notes, rests, song.progression.length))
}

// A note that begins in a silent bar goes, one that would ring into it stops at
// the bar line. An attack this early, in beats, is that of the next bar.
export const early = 0.045
export const barOf = (at: number) => Math.floor((at + early) / 4)
function leaveOut(notes: Note[], rests: number[], bars: number) {
  const silent = new Set(rests)
  return notes.flatMap((n) => {
    const first = barOf(n.at)
    if (silent.has(first % bars)) return []
    const end = n.at + n.length - 1e-6
    for (let bar = first + 1; bar * 4 < end; bar++)
      if (silent.has(bar)) return [{ ...n, length: bar * 4 - n.at }]
    return [n]
  })
}

// The part as if the track never rested: whoever turns it into written notes
// starts from here, or those of the silent bars would be lost. Every field read
// by arrange() must be listed in this key.
export function wholePart(song: Song, id: TrackId): Note[] {
  const { notes, figure, pattern, variant, instrument } = song.tracks[id]
  // Only the keyboards and guitars listen to the rest of the rhythm section.
  const listens = playsChords(id)
  const key = [
    song.progression,
    song.style,
    notes,
    figure,
    pattern,
    variant,
    instrument,
    listens && withBass(song),
    listens && alone(song, id),
  ]
  return remember(written, id, key, () => arrange(song, id))
}

const sorted = (notes: Note[]) => notes.sort((a, b) => a.at - b.at || a.pitch - b.pitch)

function arrange(song: Song, id: TrackId): Note[] {
  const channel = song.tracks[id]
  const { instrument, variant } = channel
  const beats = loopBeats(song)
  if (channel.notes)
    return channel.notes
      .filter((n) => n.at < beats)
      .map((n) => ({ ...n, length: Math.min(n.length, beats - n.at) }))
  const role = roleOf(id)
  if (role === "vocal") return []
  const notes: Note[] = []
  const chords = song.progression.map(chordAt)
  const place = Number(id.slice(role.length) || 1)
  const player: Player = {
    song,
    role,
    channel,
    chords,
    hands:
      role === "piano" || role === "harmony" ? voicings(chords, role, place, instrument, withBass(song)) : [],
    add(tick, count, pitch, velocity) {
      if (tick >= beats * 4) return
      notes.push({
        at: tick / 4,
        length: Math.min(count / 4, beats - tick / 4),
        pitch,
        velocity: clamp(velocity, 0.001, 1),
      })
    },
  }
  // Written material first, then the parts suggested by the style.
  const { groove, calm } = styleInfo[song.style]
  if (channel.pattern && playsChords(id)) playPattern(player)
  else if (channel.figure && role !== "drums") playFigure(player)
  else if (role === "lead") notes.push(...phrase(chords, song.style, variant))
  else {
    const hands = handPatterns(instrument as SynthSound, song.style) ?? timekeeping(groove)
    if (role === "percussion" && hands) playHands(player, hands, calm)
    else if (groove) playGroove(player, groove, calm)
    else playOriginal(player, role)
  }
  if (playsChords(id) && isKeyboard(instrument) && alone(song, id)) addLeftHand(player, notes)
  if (!isPitched(id)) return sorted(notes)
  const [low, high] = rangeOf(instrument)
  // The figure of a bass may climb to the last frets of the neck.
  return sorted(settle(notes, [low, role === "bass" && channel.figure ? Math.max(high, 68) : high]))
}

// A style with a single figure for the shaker leaves the rest to a plain pulse.
function timekeeping(groove?: Groove) {
  const { percussion = [] } = groove ?? {}
  return percussion.length === 1 ? [...percussion, ...styleInfo.Free.groove!.percussion] : groove?.percussion
}

// The rhythm of the hands, written by the composer or beaten by the user.
function playPattern({ song, channel, hands, add }: Player) {
  const { strokes, period } = channel.pattern!
  for (let offset = 0; offset < loopBeats(song); offset += period)
    for (const { at, length, velocity } of strokes) {
      const voices = hands[Math.floor((offset + at) / 4)]
      voices?.forEach((pitch, index) =>
        add((offset + at) * 4, length * 4, pitch, velocity * (index === voices.length - 1 ? 1 : 0.91)),
      )
    }
}

const registers = { harmony: 50, piano: 50, arp: 65, lead: 62 }

// Chord-relative lines generated by the composer. Retain the grid itself,
// so later chord changes reharmonize the phrase without another inference.
function playFigure({ role, channel, chords, hands, add }: Player) {
  const figure = channel.figure!
  // An octave response needs room on the neck. Prefer the E string
  // register when an upper answer is present in the phrase.
  const neck = channel.instrument === "sub" || /[5-8]/.test(figure) ? 28 : 33
  chords.forEach((chord, i) => {
    const start = i * 16
    const voices = hands[i]
    const base =
      role === "bass"
        ? inRegister(chord.bass, neck)
        : inRegister(chord.root, registers[role as keyof typeof registers])
    const pitches = figurePitches(chord, chords)
    const gridOffset = start % figure.length
    const grid = figure.slice(gridOffset, gridOffset + 16)
    for (let j = 0; j < 16; j++) {
      const char = grid[j]
      if (char === "." || char === "-") continue
      let length = 1
      while (grid[j + length] === "-") length++
      const index = char === "x" ? 0 : Number(char) - 1
      const velocity = (j % 4 === 0 ? 0.91 : j % 2 === 0 ? 0.77 : 0.71) + 0.038 * Math.cos(i * 3.1 + j * 0.71)
      if (role === "percussion") {
        const hits = entry(channel.instrument as SynthSound).hits!
        add(start + j, 1, hits[index % hits.length], velocity)
      } else if (char === "x" && voices) {
        voices.forEach((pitch, k) =>
          add(start + j, length * 0.91, pitch, velocity * (k === voices.length - 1 ? 0.97 : 0.85)),
        )
      } else {
        const root = role === "bass" && index % 4 !== 0 ? inRegister(chord.root, base - 5) : base
        const gate = role === "bass" ? (length === 1 ? 0.83 : 0.94) : role === "arp" ? 0.72 : 0.91
        add(start + j, length * gate, root + degree(pitches, index), velocity)
      }
    }
  })
}

// Give a single pianist a left hand. Use the first written attack rather
// than filling a rest on beat one. The low note sustains while the right
// hand answers. A bassist, another keyboard or explicit MIDI takes priority.
function addLeftHand({ channel: { instrument, figure }, chords }: Player, part: Note[]) {
  if (figure && /[1-8]/.test(figure)) return
  const hammers = instrument === "piano" || instrument === "honkytonk"
  for (const [i, chord] of chords.entries()) {
    const first = part.find((n) => n.at >= i * 4 && n.at < i * 4 + 4)
    if (!first) continue
    const { at } = first
    const space = (i + 1) * 4 - at
    const pitch = inRegister(chord.bass, hammers ? 34 : 37)
    const length = Math.min(space * 0.89, Math.max(first.length, 2.4))
    const velocity = first.velocity * (hammers ? 0.97 : 0.77)
    part.push({ at, length, pitch, velocity })
  }
}

// As above, every field read by feel() must be listed.
function perform(song: Song, id: TrackId) {
  const notes = arrangeTrack(song, id)
  const { instrument, octave } = song.tracks[id]
  const { progression, style, bpm, swing } = song
  const key = [notes, progression, style, bpm, swing, swingsOf(song), feelOf(song), instrument, octave]
  return remember(played, id, key, () => feel(song, id, notes))
}

// Where the swing takes a point of the beat. It delays the sixteenths between
// the eighths, or stretches the first half of the beat, up to a triplet.
export function swung(song: Song, at: number) {
  if (swingsOf(song) === 16) return at + (Math.round(at * 4) % 2 ? song.swing * 0.14 : 0)
  const beat = Math.floor(at)
  const half = 0.5 + song.swing / 6
  const part = (at - beat) * 2
  return beat + (part < 1 ? part * half : half + (part - 1) * (1 - half))
}

// Deterministic timing and touch. Each gesture shares a pulse, with a small
// spread between the fingers. MIDI, the scene and both audio paths use it.
function feel(song: Song, id: TrackId, notes: Note[]) {
  const channel = song.tracks[id]
  const { instrument } = channel
  const role = roleOf(id)
  const keyboard = playsChords(id)
  const touch = feelOf(song)
  // A machine keeps its own time even among players.
  const grid = touch === "grid" || (role === "drums" && !isDrummer(instrument))
  const late = touch === "laid-back"
  const strum = keyboard ? strumOf(instrument) : 0
  const timing = song.bpm / 60000
  const loop = loopBeats(song)
  let finger = 0
  // A cymbal cannot be both open and closed on the same stroke. Keep the
  // written lanes independent so removing an open hit restores the closed one.
  if (role === "drums") {
    const open = new Set(notes.filter((n) => n.pitch === 46).map((n) => n.at))
    if (open.size) notes = notes.filter((n) => n.pitch !== 42 || !open.has(n.at))
  }
  const together = new Map<number, number>()
  if (strum) for (const { at } of notes) together.set(at, (together.get(at) ?? 0) + 1)
  return notes
    .map((note, index) => {
      const step = Math.round(note.at * 4)
      finger = index && note.at === notes[index - 1].at ? finger + 1 : 0
      const noise = Math.sin(9.327 * step + note.pitch * 2.19 + 1.7)
      const group = Math.sin(17.91 * step + 1.1)
      let shift = 0
      let level = 1
      if (!grid) {
        if (keyboard) {
          shift = (role === "piano" ? 6 : 2) + group * 2.9
          if (!strum) shift += finger * (1.9 + group * 0.6)
          level = 1 + noise * 0.047 + group * 0.028
        } else if (role === "bass" && isFingered(instrument)) {
          shift = (late ? 16 : 7) + noise * 3.9 + (step % 4 ? 5 : 0)
          level = 1 + noise * 0.032
        } else if (role === "percussion") {
          shift = group * 5.7 + (step % 2 === 0 ? -4 : 1)
          level = 1 + noise * 0.14
        } else if (role === "drums") {
          const snare = note.pitch === 38 || note.pitch === 37
          const cymbal = [42, 44, 46, 51, 53].includes(note.pitch)
          shift = snare
            ? (late ? 24 : song.style === "Funk" ? 11 : 6) + group * 3.4
            : noise * (cymbal ? 4 : 1.6)
          level = 1 + noise * (cymbal ? 0.12 : snare ? 0.061 : 0.027)
          if (cymbal && step % 8 === 2) level *= 1.08
        } else if ((role === "lead" || role === "arp") && !channel.notes) {
          shift = noise * 3 + 3
          level = 1 + noise * 0.053
        }
      }
      // The hand goes down on the beat and comes back up between the beats.
      if (strum) shift += strum * (step % 4 ? together.get(note.at)! - 1 - finger : finger)
      // Triplets and free time are already where they belong.
      const bends = Math.abs(note.at * 4 - step) < 0.01
      const start = bends ? swung(song, note.at) : note.at
      const at = clamp(start + shift * timing, 0, loop - 0.01)
      const length = bends && swingsOf(song) === 8 ? swung(song, note.at + note.length) - start : note.length
      return {
        ...note,
        at,
        pitch: clamp(note.pitch + (isPitched(id) ? channel.octave * 12 : 0), 12, 119),
        length: Math.min(length, loop - at),
        velocity: clamp(note.velocity * level, 0.01, 1),
      }
    })
    .sort((a, b) => a.at - b.at || a.pitch - b.pitch)
}

const silence: Note[] = []
export function score(song: Song): Score {
  const result = {} as Score
  for (const id of trackIds(song)) result[id] = audible(song, id) ? perform(song, id) : silence
  return result
}

// A short excerpt preserves the player's dynamics, chord spread, octave
// and sung expression. Move the first attack to zero, skipping any rest.
export function auditionNotes(song: Song, id: TrackId, beat: number, selected?: Note): Note[] {
  if (roleOf(id) === "vocal") return []
  const beatsPerSecond = song.bpm / 60
  if (selected) {
    const pitch = selected.pitch + (isPitched(id) ? song.tracks[id].octave * 12 : 0)
    return [
      {
        ...selected,
        pitch: clamp(pitch, 12, 119),
        at: 0,
        length: Math.min(selected.length, 1.25 * beatsPerSecond),
      },
    ]
  }
  const notes = perform(song, id)
  if (!notes.length) return []
  const bar = Math.floor(beat / 4) * 4
  const start = (notes.find((n) => n.at >= bar - early) ?? notes[0]).at
  const stop = start + Math.min(1.95, 1.15 * beatsPerSecond)
  return notes
    .filter((n) => n.at >= start && n.at < stop)
    .map((n) => ({
      ...n,
      at: n.at - start,
      length: Math.min(n.length, start + 1.45 * beatsPerSecond - n.at),
    }))
}
