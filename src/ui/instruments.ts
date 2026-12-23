import { entry, families, synthSounds, type Family, type SynthSound } from "../music/catalog.ts"
import {
  instruments,
  isExtra,
  roleOf,
  session,
  styleInfo,
  tracks,
  type Channel,
  type Instrument,
  type PlayedRole,
  type Role,
  type Song,
  type Style,
  type TrackId,
} from "../music/session.ts"
import { copyOf, tint } from "../scene/lanes.ts"

// The part an instrument usually takes in a band. Any pitched instrument can
// play any pitched part, this is only where the picker puts it.
const usual: Record<Family, PlayedRole> = {
  Keyboards: "piano",
  "Mallets & bells": "arp",
  "Guitars & plucked": "harmony",
  Basses: "bass",
  Strings: "lead",
  Brass: "lead",
  Woodwinds: "lead",
  Voices: "harmony",
  Synths: "harmony",
  "Drum kits": "drums",
  Percussion: "percussion",
}
const others: Partial<Record<PlayedRole, SynthSound[]>> = {
  harmony: ["organ", "church", "gospel", "strings", "brass"],
  lead: ["diva", "saw", "square", "sync", "hoover", "chip", "theremin"],
  arp: ["banjo", "mandolin", "harp", "sitar", "koto", "oud", "dulcimer", "pizzicato", "pluck"],
  bass: ["contrabass", "tuba", "timpani", "acid"],
}
const exceptions = Object.fromEntries(
  Object.entries(others).flatMap(([role, sounds]) => sounds.map((sound) => [sound, role])),
) as Partial<Record<SynthSound, PlayedRole>>
export const usualRole = (sound: SynthSound) => exceptions[sound] ?? usual[entry(sound).family]
export const canPlay = (role: Role, sound: Instrument) => tracks[role].sounds.includes(sound)

// What to try first on a part, before the players of the current style.
const favourites: Partial<Record<Role, SynthSound[]>> = {
  harmony: ["synth", "organ", "pad", "strings", "rhodes", "piano", "nylon", "clean", "aahs"],
  bass: ["analog", "electric", "sub", "upright", "slap", "eight"],
  piano: ["house", "piano", "rhodes", "organ", "synth", "wurlitzer", "clavinet"],
  arp: ["bell", "pluck", "square", "piano", "synth", "harp", "marimba", "kalimba"],
  lead: ["saw", "flute", "pluck", "square", "synth", "violin", "trumpet", "alto"],
}
export type SoundGroup = [name: string, sounds: Instrument[]]
const menus = new Map<string, SoundGroup[]>()
export function soundGroups(role: Role, style: Style) {
  const key = role + style
  let menu = menus.get(key)
  if (!menu) {
    const { sounds } = tracks[role]
    const band = styleInfo[style].band.flatMap(([part, sound]) => (part === role ? [sound] : []))
    const best = new Set<Instrument>([...band, ...(favourites[role] ?? [])])
    menu = [
      ["Suggested", [...best].filter((sound) => canPlay(role, sound))],
      ...families.map((family): SoundGroup => [
        family,
        synthSounds.filter(
          (sound) => entry(sound).family === family && sounds.includes(sound) && !best.has(sound),
        ),
      ]),
      ["Voices", sounds.filter((sound) => !synthSounds.includes(sound as SynthSound))],
    ]
    menu = menu.filter(([, sounds]) => sounds.length)
    menus.set(key, menu)
  }
  return menu
}

// The first track of a role is free as long as nobody has used it.
const blank = session().tracks
export function isFree(song: Song, role: PlayedRole) {
  const channel = song.tracks[role]
  return (Object.keys(channel) as (keyof Channel)[]).every((key) => channel[key] === blank[role][key])
}

export const bandNames = (style: Style) =>
  styleInfo[style].band.map(([, sound]) => instruments[sound]).join(", ")

export function trackColor(id: TrackId) {
  const { color } = tracks[roleOf(id)]
  if (!isExtra(id)) return color
  return (
    "#" +
    tint(parseInt(color.slice(1), 16), copyOf(id))
      .toString(16)
      .padStart(6, "0")
  )
}
