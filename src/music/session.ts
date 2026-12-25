import { entry, synthSounds, type SynthSound } from "./catalog.ts"
import { styleInfo, type Feel, type Style } from "./styles.ts"
import { clamp, keyName, mod, pitchNames, transposed } from "./theory.ts"

// What a track does in the arrangement. Each role has a first track, which is
// always there, and as many others as needed: lead, lead2, lead3…
export const roles = ["harmony", "bass", "piano", "arp", "percussion", "lead", "drums", "vocal"] as const
export type Role = (typeof roles)[number]
export type PlayedRole = Exclude<Role, "vocal">
export type ExtraId = `${PlayedRole}${number}`
export type TrackId = Role | ExtraId
export const maxTracks = 32

export const roleOf = (id: TrackId) => id.replace(/\d+$/, "") as Role
const place = (id: TrackId) => Number(/\d+$/.exec(id)?.[0] ?? 1)
export function isTrackId(id: string): id is TrackId {
  const role = roleOf(id as TrackId)
  return roles.includes(role) && (id === role || (role !== "vocal" && /^[a-z]+([2-9]|[1-9]\d)$/.test(id)))
}
export const isExtra = (id: TrackId): id is ExtraId => !roles.includes(id as Role)

export { styles, styleGroups, styleInfo, feels, type Feel, type Style } from "./styles.ts"

const voices = {
  original: "Original",
  natural: "Natural",
  bright: "High voice",
  deep: "Deep",
  choir: "Choir",
}
export type Instrument = SynthSound | keyof typeof voices
export const instruments = {
  ...Object.fromEntries(synthSounds.map((sound) => [sound, entry(sound).name])),
  ...voices,
} as Record<Instrument, string>

// The sounds that suit a role come first, but any pitched instrument can take
// any pitched part.
type Description = { name: string; color: string; sounds: Instrument[] }
const pitched = synthSounds.filter((sound) => entry(sound).range)
const kits = synthSounds.filter((sound) => entry(sound).family === "Drum kits")
const hands = synthSounds.filter((sound) => entry(sound).hits)
const first = (...best: SynthSound[]): Instrument[] => [...new Set([...best, ...pitched])]
export const tracks: Record<Role, Description> = {
  harmony: {
    name: "Chords",
    color: "#ff8f6b",
    sounds: first("synth", "organ", "pad", "strings", "rhodes", "piano"),
  },
  bass: { name: "Bass", color: "#48c6f7", sounds: first("analog", "electric", "sub") },
  piano: { name: "Piano", color: "#ecd3a4", sounds: first("house", "piano", "rhodes", "organ", "synth") },
  arp: { name: "Arpeggio", color: "#55d8a5", sounds: first("bell", "pluck", "square", "piano", "synth") },
  percussion: { name: "Percussion", color: "#c6d05a", sounds: hands },
  lead: {
    name: "Melody",
    color: "#b096ff",
    sounds: first("saw", "flute", "pluck", "square", "synth", "piano", "rhodes", "bell"),
  },
  drums: { name: "Drums", color: "#f7b23f", sounds: kits },
  vocal: { name: "Voice", color: "#ff8fc0", sounds: ["natural", "choir", "bright", "deep", "original"] },
}
export const usualName = (id: TrackId) => tracks[roleOf(id)].name + (isExtra(id) ? " " + place(id) : "")
// The name somebody gave to a track, or the usual one.
export const trackName = (id: TrackId, song: Song) => song.tracks[id]?.name ?? usualName(id)
export const maxTrackName = 40
// A copy of "Trumpet" is "Trumpet 2", or nobody could tell them apart.
export function copyName(name: string, song: Song) {
  const names = trackIds(song).map((id) => trackName(id, song))
  const base = name.replace(/ \d+$/, "").slice(0, maxTrackName - 3)
  let n = 2
  while (names.includes(base + " " + n)) n++
  return base + " " + n
}
// The same with its sound, for a file: without what a file system may refuse.
export function stemName(id: TrackId, song: Song) {
  const name = trackName(id, song)
    .replace(/[\\/:*?"<>|]+/g, " ")
    .trim()
  const sound = instruments[song.tracks[id].instrument]
  return id === "vocal" || name === sound ? name : name + " - " + sound
}

// All positions and lengths in a score are measured in quarter notes.
// Uniform points along the sung note, in cents and percent of the sustained level.
export type Expression = [cents: number, pressure: number][]
export interface Note {
  at: number
  length: number
  pitch: number
  velocity: number
  expression?: Expression
}
export interface PianoPattern {
  period: number
  strokes: Omit<Note, "expression" | "pitch">[]
}
export interface LivePart {
  target: TrackId
  notes: Note[]
}
export const synthesis = { attack: "Attack", release: "Release", touch: "Touch", motion: "Motion" }
export const synthParams = Object.keys(synthesis) as (keyof typeof synthesis)[]
// The rest of a channel strip. The three bands are flat at one half; left out,
// compression and drive are those that suit the part.
export const strip = { low: "Low", mid: "Mid", high: "High", comp: "Compression", drive: "Drive" }
export const stripParams = Object.keys(strip) as (keyof typeof strip)[]
export function validFigure(grid: string) {
  return grid.length <= 16 * maxBars && /^(?:[1-8x.\-]{16})+$/.test(grid) && /[1-8x]/.test(grid)
}
export interface Channel {
  name?: string
  enabled: boolean
  solo: boolean
  instrument: Instrument
  volume: number
  pan: number
  reverb: number
  delay: number
  tone: number
  attack?: number
  release?: number
  touch?: number
  motion?: number
  low?: number
  mid?: number
  high?: number
  comp?: number
  drive?: number
  variant: number
  octave: number
  notes?: Note[]
  figure?: string
  pattern?: PianoPattern
  // The bars in which the track is silent, from zero and in order. What is
  // written in them stays.
  rests?: number[]
}
// The room behind the reverb faders, from the closest to the largest.
export const spaces = ["Room", "Plate", "Hall", "Cathedral"] as const
export type Space = (typeof spaces)[number]
// Between one repeat of the delay and the next, in beats.
export const echoes = [0.25, 0.5, 0.75, 1, 1.5, 2] as const
export type Echo = (typeof echoes)[number]
// The finishing of the whole mix. Tone and width are neutral at one half.
export const mastering = {
  low: "Low",
  mid: "Mid",
  high: "Air",
  glue: "Glue",
  warmth: "Warmth",
  width: "Width",
  loudness: "Loudness",
}
export const masterParams = Object.keys(mastering) as (keyof typeof mastering)[]
export type Master = Partial<Record<keyof typeof mastering, number>>
export interface Song {
  bpm: number
  progression: string[]
  style: Style
  swing: number
  // What the swing bends, the touch of the players and the room made for the
  // kick. Left out, they are those of the style.
  swings?: 8 | 16
  feel?: Feel
  duck?: number
  volume: number
  leslie: boolean
  phaser: boolean
  // Left out, a hall, a dotted eighth and the usual finishing.
  space?: Space
  echo?: Echo
  repeats?: number
  master?: Master
  tracks: Record<TrackId, Channel>
}
export type Take = { samples: Float32Array; sampleRate: number; bpm: number; beats: number }
// The identifier belongs to this browser: files do not have one.
export type Project = { song: Song; take?: Take; name?: string; id?: string }

export const maxBars = 128
export const swingsOf = (s: Song) => s.swings ?? styleInfo[s.style].swings
export const feelOf = (s: Song) => s.feel ?? styleInfo[s.style].feel
export const duckOf = (s: Song) => s.duck ?? styleInfo[s.style].duck
export const spaceOf = (s: Song): Space => s.space ?? "Hall"
export const echoOf = (s: Song): Echo => s.echo ?? 0.75
export const repeatsOf = (s: Song) => s.repeats ?? 0.34
export const loopBeats = (s: Song) => s.progression.length * 4
export const secondsPerBeat = (s: Song) => 60 / s.bpm
// Every track of the song, each role followed by its extras. Songs are edited
// by copy, so the list is kept for as long as the tracks are the same.
const lists = new WeakMap<Song["tracks"], TrackId[]>()
export function trackIds({ tracks }: Song) {
  let list = lists.get(tracks)
  if (!list) {
    const order = (id: TrackId) => roles.indexOf(roleOf(id)) * 100 + place(id)
    list = (Object.keys(tracks) as TrackId[]).sort((a, b) => order(a) - order(b))
    lists.set(tracks, list)
  }
  return list
}
export const anySolo = (s: Song) => trackIds(s).some((id) => s.tracks[id].solo)
// A track that is off is heard as long as it is alone, and is off again after.
export const audible = (s: Song, id: TrackId) =>
  s.tracks[id].volume > 0 && (anySolo(s) ? s.tracks[id].solo : s.tracks[id].enabled)
export function isPitched(id: TrackId) {
  const role = roleOf(id)
  return role !== "vocal" && role !== "percussion" && role !== "drums"
}
export const defaultChords = ["Dm7", "Dm7", "Fmaj7", "G"]

function channel(instrument: Instrument, volume: number, pan = 0, reverb = 0.16, delay = 0): Channel {
  return {
    enabled: false,
    solo: false,
    instrument,
    volume,
    pan,
    reverb,
    delay,
    tone: 0.8,
    variant: 0,
    octave: 0,
  }
}

export function session(demo = false): Song {
  const channels: Song["tracks"] = {
    harmony: channel(demo ? "organ" : "synth", 0.66, -0.16, 0.22),
    bass: channel(demo ? "electric" : "analog", 0.82, 0, 0.025),
    piano: channel("house", 0.69, 0.2, 0.16, 0.045),
    arp: channel("bell", 0.5, -0.35, 0.27, 0.25),
    percussion: channel("tamb", 0.54, -0.27, 0.09),
    lead: channel("saw", 0.66, 0.08, 0.23, 0.17),
    drums: channel("live", 0.85, 0, 0.06),
    vocal: channel("natural", 0.84, 0, 0.18, 0.1),
  }
  if (demo) {
    for (const id of roles) channels[id].enabled = id !== "vocal"
    // Transcribed example clip, exclusively for the explicitly opened demo.
    channels.harmony = { ...channels.harmony, motion: 0.61, volume: 0.62 }
    channels.bass = { ...channels.bass, motion: 0.69, touch: 0.6 }
    channels.drums.motion = 0.61
    channels.arp.volume = 0.46
    channels.percussion.volume = 0.48
    channels.piano.touch = 0.55
    channels.piano.pattern = {
      period: 4,
      strokes: [
        [0, 0.57, 0.83],
        [0.75, 0.53, 0.73],
        [1.5, 0.5, 0.81],
        [2.25, 0.53, 0.68],
        [3, 0.39, 0.79],
        [3.5, 0.38, 0.67],
      ].map(([at, length, velocity]) => ({ at, length, velocity })),
    }
    channels.lead = { ...channels.lead, motion: 0.66, volume: 0.68 }
    channels.lead.notes = [
      [0, 81, 12, 0.87],
      [12, 79, 2, 0.77],
      [14, 77, 2, 0.74],
      [16, 76, 12, 0.82],
      [28, 74, 2, 0.79],
      [30, 77, 2, 0.75],
      [32, 76, 11, 0.85],
      [48, 74, 6, 0.82],
      [54, 72, 6, 0.83],
      [60, 71, 4, 0.78],
    ].map(([at, pitch, length, velocity]) => ({ at: at / 4, pitch, length: length / 4, velocity }))
  }
  return {
    bpm: demo ? 122 : 120,
    progression: demo ? [...defaultChords] : ["C", "C", "C", "C"],
    style: demo ? "Disco" : "Free",
    swing: demo ? 0.08 : 0,
    volume: 0.8,
    tracks: channels,
    leslie: demo,
    phaser: demo,
  }
}

const initial = session()
// An empty session used to start as a disco, and may have been saved as such.
const starts = [initial, { style: "Disco", swing: 0.08 }]
export function isNewProject(project: Project) {
  const { song, take } = project
  if (take || song.progression.join() !== initial.progression.join()) return false
  if (
    song.bpm !== initial.bpm ||
    !starts.some(({ style, swing }) => song.style === style && song.swing === swing) ||
    song.leslie ||
    song.phaser ||
    song.volume !== initial.volume ||
    song.swings !== undefined ||
    song.feel !== undefined ||
    song.duck !== undefined ||
    song.space !== undefined ||
    song.echo !== undefined ||
    song.repeats !== undefined ||
    masterParams.some((p) => song.master?.[p] !== undefined)
  )
    return false
  if (trackIds(song).length > roles.length) return false
  return roles.every((id) => {
    const channel = song.tracks[id]
    return (
      !channel.name &&
      !channel.notes &&
      !channel.figure &&
      !channel.pattern &&
      !channel.rests?.length &&
      synthParams.every((p) => (channel[p] ?? 0.5) === 0.5) &&
      stripParams.every((p) => channel[p] === undefined) &&
      (Object.keys(initial.tracks[id]) as (keyof Channel)[]).every(
        (key) => channel[key] === initial.tracks[id][key],
      )
    )
  })
}

// Each bar once, in order, and nothing at all for a track that always plays.
function restsFrom(bars: number[]) {
  const rests = [...new Set(bars)].filter((bar) => Number.isInteger(bar) && bar >= 0 && bar < maxBars)
  return rests.length ? rests.sort((a, b) => a - b) : undefined
}

export function setTrack(song: Song, id: TrackId, patch: Partial<Channel>): Song {
  const edited = { ...song.tracks[id], ...patch }
  if ("notes" in patch) {
    edited.figure = undefined
    edited.pattern = undefined
  }
  if (patch.figure) {
    edited.notes = undefined
    edited.pattern = undefined
  }
  if (patch.pattern) {
    edited.figure = undefined
    edited.notes = undefined
  }
  if (patch.rests) edited.rests = restsFrom(patch.rests)
  if (patch.enabled === false) edited.solo = false
  if (!tracks[roleOf(id)].sounds.includes(edited.instrument)) throw new Error("Incompatible instrument")
  const next = { ...song, tracks: { ...song.tracks, [id]: edited } }
  // They are the same tracks: a drag does not sort them again at every step.
  if (song.tracks[id]) lists.set(next.tracks, trackIds(song))
  return next
}

// Another player for a role. It starts from the settings of the first one, on
// another variation and another side of the stage, so that it can be told apart.
export function addTrack(song: Song, role: PlayedRole, patch: Partial<Channel> = {}, as?: ExtraId) {
  if (trackIds(song).length >= maxTracks) throw new Error(`A song can have up to ${maxTracks} tracks.`)
  let id = as
  for (let n = 2; !id; n++) if (!song.tracks[`${role}${n}`]) id = `${role}${n}`
  if (song.tracks[id] || !isTrackId(id) || roleOf(id) !== role) throw new Error("Invalid track.")
  const count = trackIds(song).filter((other) => roleOf(other) === role).length
  const { pan } = initial.tracks[role]
  const channel: Channel = {
    ...initial.tracks[role],
    enabled: true,
    variant: count % 12,
    // Basses and drums stay in the middle, the others make room for each other.
    pan: pan && (count % 2 ? -0.32 * Math.sign(pan) : 0.32),
  }
  const next = { ...song, tracks: { ...song.tracks, [id]: channel } }
  return { song: setTrack(next, id, patch), id }
}

// The first track of a role is free as long as nobody has used it.
export function isFree(song: Song, id: Role) {
  const channel = song.tracks[id]
  return (Object.keys(channel) as (keyof Channel)[]).every((key) => channel[key] === initial.tracks[id][key])
}

export function removeTrack(song: Song, id: TrackId): Song {
  if (!isExtra(id)) throw new Error("This track cannot be removed.")
  const { [id]: _, ...rest } = song.tracks
  return { ...song, tracks: rest as Song["tracks"] }
}

export function changeKey(song: Song, target: string): Song {
  const pc = (name: string) => pitchNames.indexOf(keyName(name).replace("m", ""))
  const step = mod(pc(target) - pc(song.progression[0]) + 6, 12) - 6
  let next = { ...song, progression: song.progression.map((chord) => transposed(chord, step)) }
  for (const id of trackIds(song)) {
    const channel = next.tracks[id]
    if (channel.notes && isPitched(id))
      next = setTrack(next, id, {
        notes: channel.notes.map((n) => ({ ...n, pitch: clamp(n.pitch + step, 21, 108) })),
      })
  }
  return next
}
