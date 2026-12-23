import { catalog, entry, type SynthSound } from "./catalog.ts"
import type { Channel, Instrument, Note, Role, Song } from "./session.ts"
import { type Chord } from "./theory.ts"

// Everything an arranger needs to write one track. Times and lengths of the
// strokes are in sixteenths.
export interface Player {
  song: Song
  role: Role
  channel: Channel
  chords: Chord[]
  // The voicing of each bar, for the roles that play chords.
  hands: number[][]
  add: (tick: number, count: number, pitch: number, velocity: number) => void
}

// How an instrument is played, where its family alone does not say it.
const known = (sound: Instrument) => (Object.hasOwn(catalog, sound) ? entry(sound as SynthSound) : undefined)
const set = (...sounds: SynthSound[]) => {
  const chosen = new Set<Instrument>(sounds)
  return (sound: Instrument) => chosen.has(sound)
}
const programmed = set("analog", "sub", "reese", "eight", "fmbass", "wobble")
const drummed = set("live", "dusty", "rock", "brushes", "jazz", "orchestral")
const stabbing = set("trumpet", "mutedtrumpet", "trombone", "brass", "pizzicato", "harmonica", "melodica")
const pads = set("pad", "synthstrings", "glass", "sweep", "vox", "church")

// A drummer, not a machine.
export const isDrummer = drummed
// A bass line under the fingers, with dead notes and a little delay.
export const isFingered = (sound: Instrument) => known(sound)?.family !== "Synths" && !programmed(sound)
// Bows, breath and slow synthesizers hold the harmony instead of beating it.
export const isSustained = (sound: Instrument) =>
  pads(sound) ||
  (["Strings", "Woodwinds", "Brass", "Voices"].includes(known(sound)?.family ?? "") && !stabbing(sound))
// Hammers and tines on which one player has a left hand too.
export const isKeyboard = set("piano", "rhodes", "honkytonk", "wurlitzer", "digital", "harpsichord")

// Milliseconds from one string to the next, for those played with one gesture.
const gestures: Partial<Record<Instrument, number>> = {
  nylon: 11,
  steel: 9,
  twelve: 9,
  clean: 7,
  muted: 4,
  crunch: 5,
  distortion: 4,
  banjo: 7,
  mandolin: 5,
  ukulele: 9,
  oud: 9,
  koto: 14,
  dulcimer: 11,
  harp: 26,
  harpsichord: 4,
}
export const strumOf = (sound: Instrument) => gestures[sound] ?? 0

export const rangeOf = (sound: Instrument) => known(sound)?.range ?? ([12, 119] as [number, number])

// Move a generated part to the octave its instrument can reach. A line keeps
// its shape: only the few notes that still exceed the range are folded.
export function settle(notes: Note[], [low, high]: [number, number]): Note[] {
  const missed = (shift: number) =>
    notes.filter((n) => n.pitch + shift < low || n.pitch + shift > high).length
  if (!missed(0)) return notes
  let shift = 0,
    best = Infinity
  for (const octave of [0, 1, -1, 2, -2, 3, -3, 4, -4]) {
    const cost = missed(octave * 12) + notes.length * 0.1 * Math.abs(octave)
    if (cost < best) {
      best = cost
      shift = octave * 12
    }
  }
  return notes.map((n) => {
    let pitch = n.pitch + shift
    if (pitch < low) pitch += 12 * Math.ceil((low - pitch) / 12)
    if (pitch > high) pitch -= 12 * Math.ceil((pitch - high) / 12)
    return { ...n, pitch }
  })
}
