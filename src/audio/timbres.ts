import { catalog, entry, type Family, type SynthSound } from "../music/catalog.ts"
import type { Instrument, PlayedRole, Role } from "../music/session.ts"
import { levels, loudness } from "./levels.ts"

// Where a part sits in the mix, whatever instrument plays it.
type Place = {
  // The gain of its typical sound, in dB, and how loud that sound is without it.
  // The others are brought as near to it as the evenness says: whoever only
  // changes the instrument finds the same balance.
  level: number
  typical: number
  even: number
  // Its typical power in a finished mix, the whole band being one.
  power: number
  body: { hz: number; q: number; db: number }
  // A high shelf from this frequency, and its gain for a neutral timbre. The
  // three bands of the channel are a low shelf, a bell and this same shelf.
  shelf: number
  presence: number
  low: number
  mid: { hz: number; q: number }
  // The low cut, next to a bass and without one.
  lows: [withBass: number, alone: number]
  // How much the part steps back under the kick and under the voice.
  kick: number
  voice: number
  // Keyboards and melodies have a little stereo motion, the rhythm stays put.
  wide: boolean
  studio: number
  hall: number
  // The compressor lets the attack through and is back before the next note.
  attack: number
  release: number
  // The share that a full compression does not take from the loudness, since the
  // end of a note loses less than its beginning.
  tail: number
}
const middle: Place = {
  level: 0,
  typical: 0,
  even: 1,
  power: 0.06,
  body: { hz: 555, q: 0.85, db: 0 },
  shelf: 3800,
  presence: 0,
  low: 240,
  mid: { hz: 1100, q: 0.7 },
  lows: [95, 95],
  kick: 0,
  voice: 0,
  wide: false,
  studio: 1.09,
  hall: 1.01,
  attack: 0.012,
  release: 0.15,
  tail: 0.06,
}
// Tracks in the register of the words step back the most, the rhythm never.
export const places: Record<Role, Place> = {
  harmony: {
    ...middle,
    level: -2.3,
    typical: -20,
    power: 0.06,
    body: { ...middle.body, db: -3 },
    presence: 1,
    mid: { hz: 900, q: 0.7 },
    lows: [163, 69],
    kick: 0.18,
    voice: 0.24,
    wide: true,
    attack: 0.02,
    release: 0.2,
  },
  bass: {
    ...middle,
    level: 7,
    typical: -24,
    power: 0.32,
    body: { hz: 330, q: 0.85, db: -0.63 },
    low: 90,
    mid: { hz: 700, q: 0.7 },
    lows: [28, 28],
    kick: 0.29,
    studio: 1,
    hall: 0.55,
    attack: 0.014,
    release: 0.14,
  },
  piano: {
    ...middle,
    level: -3,
    typical: -18,
    power: 0.12,
    body: { ...middle.body, db: -2 },
    presence: 1,
    shelf: 3300,
    lows: [221, 121],
    kick: 0.063,
    voice: 0.24,
    wide: true,
  },
  arp: {
    ...middle,
    level: 2,
    typical: -25,
    body: { ...middle.body, db: -1.5 },
    presence: 1,
    power: 0.03,
    kick: 0.11,
    voice: 0.24,
    wide: true,
    release: 0.11,
  },
  percussion: {
    ...middle,
    level: 0.3,
    typical: -23,
    // A shaker stays behind the skins.
    even: 0.5,
    power: 0.03,
    low: 300,
    mid: { hz: 1600, q: 0.7 },
    lows: [460, 460],
    studio: 1.46,
    attack: 0.006,
    release: 0.08,
    tail: 0.13,
  },
  lead: {
    ...middle,
    level: 3.5,
    typical: -24,
    power: 0.1,
    body: { hz: 670, q: 0.85, db: -2.5 },
    presence: 2,
    mid: { hz: 1300, q: 0.7 },
    voice: 0.3,
    wide: true,
    hall: 1.47,
  },
  drums: {
    ...middle,
    level: -0.7,
    typical: -16,
    // Brushes are not a machine.
    even: 0.6,
    power: 0.28,
    body: { hz: 1350, q: 1.5, db: 1.52 },
    presence: -0.7,
    low: 90,
    mid: { hz: 480, q: 0.8 },
    lows: [28, 28],
    studio: 4,
    hall: 0.65,
    release: 0.09,
    tail: 0.28,
  },
  vocal: { ...middle, low: 200, mid: { hz: 1700, q: 0.7 }, attack: 0.008, release: 0.12 },
}

// What an instrument asks of its channel.
type Timbre = {
  chorus: number
  presence?: number
  // Two hands or six strings: it may play its own low notes.
  full?: boolean
  // Low cut of an instrument that lives in the low register, on any part.
  lows?: number
  // Some players sound better far away, some up close.
  hall?: number
}
const families: Record<Family, Timbre> = {
  Keyboards: { chorus: 0.06, full: true },
  "Mallets & bells": { chorus: 0.04 },
  "Guitars & plucked": { chorus: 0.05, full: true },
  Basses: { chorus: 0 },
  Strings: { chorus: 0.05, hall: 1.2 },
  Brass: { chorus: 0.03, hall: 1.15 },
  Woodwinds: { chorus: 0.03, hall: 1.1 },
  Voices: { chorus: 0.12, hall: 1.3 },
  Synths: { chorus: 0.14 },
  "Drum kits": { chorus: 0 },
  Percussion: { chorus: 0 },
}
const own: Partial<Record<SynthSound, Partial<Timbre>>> = {
  piano: { presence: 3.2 },
  house: { chorus: 0.32, presence: 7.75, full: false },
  rhodes: { chorus: 0.36, presence: 3.9 },
  organ: { chorus: 0, full: false },
  synth: { chorus: 0.153 },
  saw: { chorus: 0.29 },
  bell: { chorus: 0.14 },
  strings: { chorus: 0.23, hall: 1 },
  flute: { chorus: 0.14, hall: 1 },

  wurlitzer: { chorus: 0.24 },
  digital: { chorus: 0.3 },
  // Pipes, reeds and rotors already move the air on their own.
  church: { chorus: 0, hall: 1.5 },
  gospel: { chorus: 0 },
  accordion: { chorus: 0 },
  bandoneon: { chorus: 0 },
  clean: { chorus: 0.2 },
  twelve: { chorus: 0.1 },
  crunch: { chorus: 0, hall: 0.8 },
  distortion: { chorus: 0, hall: 0.7 },
  brass: { chorus: 0.08 },
  bagpipe: { chorus: 0 },
  diva: { chorus: 0.03 },
  acid: { chorus: 0, hall: 0.8 },
  chip: { chorus: 0 },
  theremin: { chorus: 0.05 },
  supersaw: { chorus: 0.1 },
  synthstrings: { chorus: 0.26 },
  timpani: { hall: 1.4 },

  jazz: { hall: 1.5 },
  brushes: { hall: 1.5 },
  orchestral: { hall: 3 },
  // Skins have a body below the metal and the wood of the others.
  congas: { lows: 90 },
  bongos: { lows: 160 },
  timbales: { lows: 140 },
  cowbell: { lows: 300 },
  agogo: { lows: 300 },
  woodblock: { lows: 300 },
  clap: { lows: 300 },
  cuica: { lows: 180 },
  surdo: { lows: 34 },
  cajon: { lows: 44 },
  djembe: { lows: 48 },
  darbuka: { lows: 70 },
  tabla: { lows: 55 },
  taiko: { lows: 30, hall: 1.4 },
}

export function timbreOf(instrument: Instrument): Timbre {
  if (!(instrument in catalog)) return { chorus: 0 }
  const sound = instrument as SynthSound
  return { ...families[entry(sound).family], ...own[sound] }
}

export function cutoffOf(role: Role, instrument: Instrument, hasBass: boolean) {
  const [withBass, alone] = places[role].lows
  if (role === "bass" || role === "drums" || role === "vocal") return alone
  const { full, lows } = timbreOf(instrument)
  if (lows) return lows
  if (full) return hasBass ? 116 : 43
  const range = instrument in catalog ? entry(instrument as SynthSound).range : undefined
  // A cello or a tuba keeps its lowest string or note even on a melody.
  if (range && range[1] <= 77) return Math.max(28, 0.8 * 440 * 2 ** ((range[0] - 69) / 12))
  return hasBass ? withBass : alone
}

// The parts that every pitched sound can play, in the order of its measures.
export const pitched: PlayedRole[] = ["harmony", "bass", "piano", "arp", "lead"]
const measured = (table: typeof levels, role: Role, instrument: Instrument) => {
  const known = table[instrument as SynthSound]
  return known[pitched.indexOf(role as PlayedRole)] ?? known[0]
}
// The recorded voice always arrives with this one.
const voice = -13
// How loud a typical note reaches the compressor of its channel, in dB.
export const levelOf = (role: Role, instrument: Instrument) =>
  role === "vocal" ? voice : measured(levels, role, instrument)
// What puts an instrument in the place of its part, in dB.
export function gainOf(role: Role, instrument: Instrument) {
  const { level, typical, even } = places[role]
  return role === "vocal" ? level : level + even * (typical - measured(loudness, role, instrument))
}
