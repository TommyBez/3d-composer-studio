import { clamp, keyName, mod, pitchNames, transposed } from "./theory.ts"

export const trackIds = ["harmony", "bass", "piano", "arp", "percussion", "lead", "drums", "vocal"] as const
export type TrackId = (typeof trackIds)[number]
export const styles = ["Disco", "House", "Funk", "Lo-fi", "Techno", "Ambient"] as const
export type Style = (typeof styles)[number]

export const instruments = {
  synth: "Poly synth",
  organ: "Organ",
  pad: "Pad",
  strings: "Strings",
  piano: "Grand piano",
  house: "House piano",
  rhodes: "Electric piano",
  electric: "Electric bass",
  sub: "Sub bass",
  analog: "Synth bass",
  pluck: "Pluck",
  bell: "Crystal",
  flute: "Flute",
  saw: "Analog lead",
  square: "Pulse",
  tamb: "Tambourine",
  shaker: "Shaker",
  live: "Acoustic kit",
  machine: "Drum machine",
  original: "Original",
  natural: "Natural",
  bright: "High voice",
  deep: "Deep",
  choir: "Choir",
}
export type Instrument = keyof typeof instruments
type Description = { name: string; color: string; sounds: Instrument[] }

export const tracks: Record<TrackId, Description> = {
  harmony: {
    name: "Chords",
    color: "#ff976f",
    sounds: ["synth", "organ", "pad", "strings", "rhodes", "piano"],
  },
  bass: { name: "Bass", color: "#31e4ff", sounds: ["analog", "electric", "sub"] },
  piano: { name: "Piano", color: "#ffe2bb", sounds: ["house", "piano", "rhodes", "organ", "synth"] },
  arp: { name: "Arpeggio", color: "#f7f78b", sounds: ["bell", "pluck", "square", "piano", "synth"] },
  percussion: { name: "Percussion", color: "#ffcb81", sounds: ["tamb", "shaker"] },
  lead: {
    name: "Melody",
    color: "#b69aff",
    sounds: ["saw", "flute", "pluck", "square", "synth", "piano", "rhodes", "bell"],
  },
  drums: { name: "Drums", color: "#ffb052", sounds: ["live", "machine"] },
  vocal: { name: "Voice", color: "#ffacdf", sounds: ["natural", "choir", "bright", "deep", "original"] },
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
export function validFigure(grid: string) {
  return grid.length <= 128 && /^(?:[1-8x.\-]{16}){1,8}$/.test(grid) && /[1-8x]/.test(grid)
}
export interface Channel {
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
  variant: number
  octave: number
  notes?: Note[]
  figure?: string
  pattern?: PianoPattern
}
export interface Song {
  bpm: number
  progression: string[]
  style: Style
  swing: number
  volume: number
  leslie: boolean
  phaser: boolean
  tracks: Record<TrackId, Channel>
}
export type Take = { samples: Float32Array; sampleRate: number; bpm: number; beats: number }
export type Project = { song: Song; take?: Take }

export const loopBeats = (s: Song) => s.progression.length * 4
export const secondsPerBeat = (s: Song) => 60 / s.bpm
export const anySolo = (s: Song) => trackIds.some((id) => s.tracks[id].solo && s.tracks[id].enabled)
export const audible = (s: Song, id: TrackId) =>
  s.tracks[id].enabled && s.tracks[id].volume > 0 && (!anySolo(s) || s.tracks[id].solo)
export const isPitched = (id: TrackId) => id !== "vocal" && id !== "percussion" && id !== "drums"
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
    for (const id of trackIds) channels[id].enabled = id !== "vocal"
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
    style: "Disco",
    swing: 0.08,
    volume: 0.8,
    tracks: channels,
    leslie: demo,
    phaser: demo,
  }
}

const initial = session()
export function isNewProject(project: Project) {
  const { song, take } = project
  if (take || song.progression.join() !== initial.progression.join()) return false
  if (
    song.bpm !== initial.bpm ||
    song.style !== initial.style ||
    song.leslie ||
    song.phaser ||
    song.swing !== initial.swing ||
    song.volume !== initial.volume
  )
    return false
  return trackIds.every((id) => {
    const channel = song.tracks[id]
    return (
      !channel.notes &&
      !channel.figure &&
      !channel.pattern &&
      synthParams.every((p) => (channel[p] ?? 0.5) === 0.5) &&
      (Object.keys(initial.tracks[id]) as (keyof Channel)[]).every(
        (key) => channel[key] === initial.tracks[id][key],
      )
    )
  })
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
  if (!edited.enabled) edited.solo = false
  if (!tracks[id].sounds.includes(edited.instrument)) throw new Error("Incompatible instrument")
  return { ...song, tracks: { ...song.tracks, [id]: edited } }
}

export function changeKey(song: Song, target: string): Song {
  const pc = (name: string) => pitchNames.indexOf(keyName(name).replace("m", ""))
  const step = mod(pc(target) - pc(song.progression[0]) + 6, 12) - 6
  let next = { ...song, progression: song.progression.map((chord) => transposed(chord, step)) }
  for (const id of trackIds) {
    const channel = next.tracks[id]
    if (channel.notes && isPitched(id))
      next = setTrack(next, id, {
        notes: channel.notes.map((n) => ({ ...n, pitch: clamp(n.pitch + step, 21, 108) })),
      })
  }
  return next
}
