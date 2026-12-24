import type { SynthSound } from "./catalog.ts"
import { dance } from "./grooves/dance.ts"
import { urban } from "./grooves/urban.ts"
import { rock } from "./grooves/rock.ts"
import { jazz } from "./grooves/jazz.ts"
import { latin } from "./grooves/latin.ts"
import { island } from "./grooves/island.ts"
import { world } from "./grooves/world.ts"
import { plain } from "./grooves/plain.ts"

// A style is only a preset. It suggests a tempo and a feel, and plays the parts
// that nobody has written yet. Music written by the composer, by hand or by
// voice never depends on it. "Free" is the absence of a style: a plain pulse.
export const styleGroups = {
  "No style": ["Free"],
  "Dance & electronic": [
    "Disco",
    "House",
    "Deep house",
    "Tech house",
    "Techno",
    "Trance",
    "Eurodance",
    "Hardstyle",
    "Electro",
    "Breakbeat",
    "UK garage",
    "Drum & bass",
    "Jungle",
    "Dubstep",
    "Future bass",
    "Amapiano",
    "Synthwave",
    "Chiptune",
    "Downtempo",
    "Ambient",
  ],
  "Hip hop, soul & funk": [
    "Funk",
    "Lo-fi",
    "Boom bap",
    "Trap",
    "Drill",
    "Phonk",
    "R&B",
    "Neo soul",
    "Soul",
    "Motown",
    "Gospel",
  ],
  "Pop & rock": [
    "Pop",
    "Synth-pop",
    "Ballad",
    "Rock",
    "Indie",
    "Punk",
    "Metal",
    "Post-rock",
    "Rock and roll",
    "Surf",
    "Folk",
    "Country",
    "Bluegrass",
  ],
  "Jazz & blues": ["Swing", "Bebop", "Jazz ballad", "Gypsy jazz", "Second line", "Fusion", "Blues"],
  "Latin & flamenco": [
    "Bossa nova",
    "Samba",
    "Salsa",
    "Cha-cha",
    "Merengue",
    "Bachata",
    "Cumbia",
    "Reggaeton",
    "Tango",
    "Flamenco",
  ],
  "Caribbean & African": ["Reggae", "Dub", "Ska", "Dancehall", "Soca", "Afrobeat", "Afrobeats", "Highlife"],
  "World & cinematic": [
    "Celtic",
    "Balkan",
    "Bhangra",
    "Arabic",
    "Cinematic",
    "Epic",
    "Classical",
    "Baroque",
    "Minimalism",
    "March",
  ],
} as const
export type StyleGroup = keyof typeof styleGroups
export type Style = (typeof styleGroups)[StyleGroup][number]
export const styles = Object.values(styleGroups).flat() as Style[]

type BandRole = "harmony" | "bass" | "piano" | "arp" | "percussion" | "lead" | "drums"
export type Lane =
  | "kick"
  | "snare"
  | "rim"
  | "clap"
  | "hat"
  | "pedal"
  | "open"
  | "ride"
  | "bell"
  | "crash"
  | "tom"
  | "mid"
  | "high"
  | "cowbell"
export type Beat = Partial<Record<Lane, string>>

// Patterns are strings of sixteenths, 16 characters for each 4/4 bar. A string
// of several bars repeats over the song, and its last bar is not special.
//   Strokes  X accent, x normal, o soft or ghost, - keeps ringing, . silence
// A stroke rings over the bar line if the next bar begins with -. When it
// begins in the last beat it anticipates the chord of the next bar, otherwise
// the new chord is struck again where it changes.
// The first variations play the entries of a list one by one, from the most
// typical, the others alternate two of them bar by bar: three or four entries
// give twelve different variations.
export interface Groove {
  drums: Beat[]
  // Takes the place of the lanes it names in the last bar of the loop.
  fill?: Beat
  // Degrees of the chord of the bar: 1 root, 2 ninth, 3 third, 4 fourth,
  // 5 fifth, 6 sixth, 7 seventh, 8 octave, 0 the fifth below the root. < and >
  // approach the root of the next bar by a semitone from below and above.
  // x is a dead note, - holds, . is silence.
  bass: string[]
  // Strokes of the two keyboards or guitars.
  harmony: string[]
  piano: string[]
  // Notes of the chord counted from the lowest, not degrees: a triad has three
  // and 4 is the first one again an octave higher.
  arp: string[]
  // Attacks of the improvised melody in a bar, in sixteenths. Bars alternate,
  // and an empty one is a rest.
  lead: number[][]
  // How much of the space up to the next attack the melody holds, 0.3 to 1.
  gate: number
  // Patterns for timekeepers (tambourine, shaker, cabasa, maracas) and for hand
  // percussion that has no traditional part of its own in hands.ts.
  percussion: string[]
}

export interface StyleInfo {
  // A typical tempo and its usual limits.
  bpm: number
  range: [slowest: number, fastest: number]
  // The value of the swing control that suits the style, and what it bends:
  // the sixteenths between the eighths, or the eighths themselves as in jazz.
  // On eighths, 1 is a full triplet.
  swing: number
  swings: 16 | 8
  // Machines play on the grid. Players breathe, or sit behind the beat.
  feel: Feel
  // How much the rest of the mix makes room for the kick, 0 to 1.2.
  duck: number
  // Long notes, few strokes.
  calm: boolean
  // The players of a typical arrangement, in order of importance. The same
  // role may appear more than once.
  band: [role: BandRole, sound: SynthSound][]
  // The six original styles are arranged by code in originals.ts.
  groove?: Groove
}
export const feels = ["grid", "live", "laid-back"] as const
export type Feel = (typeof feels)[number]

export const styleInfo: Record<Style, StyleInfo> = {
  Free: plain,
  ...dance,
  ...urban,
  ...rock,
  ...jazz,
  ...latin,
  ...island,
  ...world,
}
