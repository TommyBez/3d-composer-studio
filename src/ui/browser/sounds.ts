import { entry, families, hitNames, kitHits, synthSounds, type SynthSound } from "../../music/catalog.ts"
import { changeSound } from "../../music/edits.ts"
import {
  addTrack,
  instruments,
  isFree,
  maxTracks,
  roleOf,
  roles,
  setTrack,
  styleInfo,
  styles,
  trackIds,
  tracks,
  type Instrument,
  type PlayedRole,
  type Role,
  type Song,
  type Style,
  type TrackId,
} from "../../music/session.ts"
import { noteName } from "../../music/theory.ts"
import { canPlay, soundGroups, usualRole } from "../instruments.ts"
import { plain } from "./plain.ts"

// A sound and the part it is going to play. The first one of a section of a
// list also has its title.
export type Choice = { sound: Instrument; role: Role; title?: string }
export type Group = { name: string; choices: Choice[] }

export const parts = roles.filter((role): role is PlayedRole => role !== "vocal")
export const suggested = "Suggested"
export const recent = "Recent"

export const nameOf = ({ sound, role }: Choice) => role + "-" + sound
export const isSynth = (sound: Instrument): sound is SynthSound => Object.hasOwn(catalogued, sound)
const catalogued = Object.fromEntries(synthSounds.map((sound) => [sound, true]))

const bandOf = (style: Style) => styleInfo[style].band.map(([role, sound]): Choice => ({ sound, role }))
const bandName = (style: Style) => (style === "Free" ? "A band to begin with" : `The ${style} band`)
const titled = (title: string, [first, ...rest]: Choice[]) => (first ? [{ ...first, title }, ...rest] : [])

// Who is still missing from the band of the style, then what goes well on each
// part.
function ideas(song: Song): Choice[] {
  const present = trackIds(song).filter((id) => song.tracks[id].enabled)
  const heard = new Set(present.map((id) => nameOf({ sound: song.tracks[id].instrument, role: roleOf(id) })))
  const fresh = (choices: Choice[]) =>
    choices.filter((choice) => !heard.has(nameOf(choice)) && heard.add(nameOf(choice)))
  const favourites = parts.flatMap((role) =>
    soundGroups(role, song.style)[0][1]
      .slice(0, 3)
      .map((sound) => ({ sound, role })),
  )
  return [
    ...titled(bandName(song.style), fresh(bandOf(song.style))),
    ...titled("Also good here", fresh(favourites)),
  ]
}

// The sounds a part can take, or all of them. A family always has the same
// ones, so that everything is found where it was the last time.
export function groupsFor(song: Song, role?: Role): Group[] {
  if (role === "vocal")
    return soundGroups(role, song.style).map(([name, sounds]) => ({
      name,
      choices: sounds.map((sound) => ({ sound, role })),
    }))
  const give = (sound: Instrument): Choice => ({ sound, role: role ?? usualRole(sound as SynthSound) })
  const fits = (sound: SynthSound) => !role || canPlay(role, sound)
  const all: Group[] = families
    .map((family) => ({
      name: family,
      choices: synthSounds.filter((sound) => entry(sound).family === family && fits(sound)).map(give),
    }))
    .filter(({ choices }) => choices.length)
  const [family] = all
  if (all.length === 1 && song.style !== "Free") {
    // Drums and percussion. A style has a sound or two for them, too few for a
    // list of their own: they come first among the others.
    const band = bandOf(song.style).filter((choice) => choice.role === role)
    const others = family.choices.filter(({ sound }) => !band.some((one) => one.sound === sound))
    if (band.length)
      family.choices = [
        ...titled(bandName(song.style), band),
        ...titled("Other " + family.name.toLowerCase(), others),
      ]
  }
  const best = !role ? ideas(song) : all.length > 1 ? soundGroups(role, song.style)[0][1].map(give) : []
  return [
    { name: suggested, choices: best },
    { name: recent, choices: remembered().filter(fits).map(give) },
    ...all,
  ].filter(({ choices }) => choices.length)
}

// How well a name answers a search: the lower, the better.
function rank(name: string, text: string) {
  if (name === text) return 0
  const whole = (" " + name + " ").includes(" " + text + " ")
  if (name.startsWith(text)) return whole ? 1 : 3
  if (whole) return 2
  return name.includes(" " + text) ? 4 : 5
}

// Every word may be in the name, in the family or in the part. The names that
// the catalogue uses for itself are how musicians call some of them: rhodes.
// The name of a style finds its band as well.
export function find(text: string, role?: Role): Choice[] {
  const wanted = plain(text)
  if (!wanted) return []
  const words = wanted.split(" ")
  const sounds = role ? tracks[role].sounds : synthSounds
  const found = sounds
    .map((sound) => {
      const known = isSynth(sound)
      const choice: Choice = { sound, role: role ?? usualRole(sound as SynthSound) }
      const name = plain(instruments[sound])
      const family = known ? entry(sound).family : "Voices"
      const all = plain([name, family, tracks[choice.role].name, sound].join(" "))
      return { choice, rank: words.every((word) => all.includes(word)) ? rank(name, wanted) : 6 }
    })
    .filter(({ rank }) => rank < 6)
    .sort((a, b) => a.rank - b.rank)
    .map(({ choice }) => choice)
  const names = styles.filter((style) => style !== "Free" && (plain(style) + " ").startsWith(wanted))
  const style = names.find((style) => plain(style) === wanted) ?? names[0]
  if (!style || wanted.length < 3) return found
  const listed = new Set(found.map(nameOf))
  const band = bandOf(style).filter(
    (choice) => (!role || choice.role === role) && !listed.has(nameOf(choice)),
  )
  return [...found, ...titled(bandName(style), band)]
}

// The pieces of a kit from the kick up, or the strokes of a percussion. What
// their names have in common is already the name of the instrument.
export function strokes(sound: SynthSound): [hit: number, name: string][] {
  const { family, hits } = entry(sound)
  if (family === "Drum kits") return kitHits.toReversed().map((hit) => [hit, hitNames[hit]])
  if (hits?.length === 1) return [[hits[0], instruments[sound]]]
  const names = (hits ?? []).map((hit) => hitNames[hit].split(" "))
  const long = names.every((words) => words.length > 1)
  const first = long && names.every((words) => words[0] === names[0][0])
  const last = long && names.every((words) => words.at(-1) === names[0].at(-1))
  return names.map((words, i) => {
    const name = words.slice(first ? 1 : 0, last ? -1 : undefined).join(" ")
    return [hits![i], name[0].toUpperCase() + name.slice(1)]
  })
}

const voices: Partial<Record<Instrument, string>> = {
  natural: "In tune with the chords",
  choir: "Harmonies that follow the chords",
  bright: "An octave higher and lighter",
  deep: "An octave lower and darker",
  original: "As it was recorded",
}
// The styles that have it in their band: a kit says little by its name alone.
// And what a way to sing does to the voice.
const used = new Map<Instrument, string>()
export function heardIn(sound: Instrument) {
  if (!isSynth(sound)) return voices[sound]
  if (!used.size)
    for (const style of styles)
      for (const { sound } of style === "Free" ? [] : bandOf(style))
        used.set(sound, used.has(sound) ? used.get(sound) + ", " + style : style)
  return used.get(sound)
}

// Family and extent, in a few words.
export function about(sound: Instrument) {
  if (!isSynth(sound)) return voices[sound]
  const { range, family } = entry(sound)
  if (range) return family + " · " + noteName(range[0]) + " to " + noteName(range[1])
  return family === "Drum kits" ? family + " · " + kitHits.length + " pieces" : family
}

// At the limit, an instrument can still take a first track nobody has used.
export const hasRoom = (song: Song, role: Role) => isFree(song, role) || trackIds(song).length < maxTracks

// The song as it will be with this sound, to hear it among the others first.
export function withSound(song: Song, { sound, role }: Choice, replace?: TrackId): Song {
  const id = replace ?? (role !== "vocal" && isFree(song, role) ? role : undefined)
  if (id) return setTrack(song, id, { ...changeSound(song, id, sound), enabled: true })
  if (role === "vocal" || !hasRoom(song, role)) return song
  return addTrack(song, role, { instrument: sound }).song
}

// The last sounds that were chosen in this browser.
const place = "3d-composer-sounds"
function remembered(): SynthSound[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(place) ?? "[]")
    return Array.isArray(kept)
      ? kept.filter((sound) => typeof sound === "string" && isSynth(sound as SynthSound))
      : []
  } catch {
    return []
  }
}
export function remember(sound: SynthSound) {
  try {
    const kept = [sound, ...remembered().filter((other) => other !== sound)].slice(0, 12)
    localStorage.setItem(place, JSON.stringify(kept))
  } catch {
    // Storage may be blocked: nothing is remembered then.
  }
}
