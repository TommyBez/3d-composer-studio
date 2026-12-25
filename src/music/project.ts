// The small build: same rules and results, without the parts this page never uses.
import * as z from "zod/mini"
import {
  echoes,
  feels,
  instruments,
  styles,
  isTrackId,
  maxBars,
  maxTrackName,
  maxTracks,
  roleOf,
  roles,
  spaces,
  tracks,
  validFigure,
  type Instrument,
  type Project,
  type Song,
  type Take,
  type TrackId,
} from "./session.ts"
import { maxNotes, maxStrokes } from "./notation.ts"
import { parseChord } from "./theory.ts"

const maxBeats = 4 * maxBars
// The longest song at the slowest tempo is over nine minutes of voice.
export const maxFile = 150_000_000

const pct = z.number().check(z.minimum(0), z.maximum(1))
const integer = (min: number, max: number) => z.int().check(z.minimum(min), z.maximum(max))
const start = z.number().check(z.minimum(0), z.lt(maxBeats))
const bpm = integer(55, 200)
const note = z.object({
  at: start,
  length: z.number().check(z.gt(0), z.maximum(maxBeats)),
  velocity: pct,
  expression: z.optional(
    z.array(z.tuple([integer(-200, 200), integer(0, 140)])).check(z.minLength(2), z.maxLength(64)),
  ),
  pitch: integer(12, 119),
})
const stroke = z.object({ at: start, length: z.number().check(z.gt(0), z.maximum(4)), velocity: pct })
const channel = z.object({
  name: z.optional(z.string().check(z.minLength(1), z.maxLength(maxTrackName))),
  enabled: z.boolean(),
  solo: z.boolean(),
  volume: pct,
  pan: z.number().check(z.minimum(-1), z.maximum(1)),
  reverb: pct,
  delay: pct,
  tone: pct,
  attack: z.optional(pct),
  release: z.optional(pct),
  touch: z.optional(pct),
  motion: z.optional(pct),
  low: z.optional(pct),
  mid: z.optional(pct),
  high: z.optional(pct),
  comp: z.optional(pct),
  drive: z.optional(pct),
  octave: integer(-2, 2),
  // The players of a role start from different variations, one each.
  variant: integer(0, maxTracks - 1),
  notes: z.optional(z.array(note).check(z.maxLength(maxNotes))),
  figure: z.optional(z.string().check(z.refine(validFigure))),
  pattern: z.optional(
    z
      .object({
        period: integer(4, maxBeats).check(z.multipleOf(4)),
        strokes: z.array(stroke).check(z.minLength(1), z.maxLength(maxStrokes)),
      })
      .check(z.refine((p) => p.strokes.every((h) => h.at < p.period))),
  ),
  rests: z.optional(
    z
      .array(integer(0, maxBars - 1))
      .check(z.refine((bars) => bars.every((bar, i) => !i || bar > bars[i - 1]))),
  ),
  instrument: z.enum(Object.keys(instruments) as Instrument[]),
})
const master = z.object({
  low: z.optional(pct),
  mid: z.optional(pct),
  high: z.optional(pct),
  glue: z.optional(pct),
  warmth: z.optional(pct),
  width: z.optional(pct),
  loudness: z.optional(pct),
})
const chord = z.string().check(
  z.maxLength(18),
  z.refine((name) => !!parseChord(name)),
)
const songSchema = z
  .object({
    bpm,
    progression: z.array(chord).check(z.minLength(1), z.maxLength(maxBars)),
    style: z.enum(styles),
    swing: pct,
    swings: z.optional(z.literal([8, 16])),
    feel: z.optional(z.enum(feels)),
    duck: z.optional(z.number().check(z.minimum(0), z.maximum(1.2))),
    volume: pct,
    leslie: z.boolean(),
    phaser: z.boolean(),
    space: z.optional(z.enum(spaces)),
    echo: z.optional(z.literal(echoes)),
    repeats: z.optional(pct),
    master: z.optional(master),
    tracks: z.record(z.string().check(z.refine(isTrackId)), channel),
  })
  .check(
    z.refine(
      (song) =>
        roles.every((id) => song.tracks[id]) &&
        Object.keys(song.tracks).length <= maxTracks &&
        (Object.keys(song.tracks) as TrackId[]).every((id) => {
          const c = song.tracks[id]
          return (
            tracks[roleOf(id)].sounds.includes(c.instrument) &&
            (!c.pattern || ["piano", "harmony"].includes(roleOf(id))) &&
            [c.pattern, c.figure, c.notes].filter(Boolean).length <= 1
          )
        }),
    ),
  )
export const maxName = 80
export const validateSong = (song: unknown): Song => songSchema.parse(song)
// A name that cannot be used is not worth losing the song.
export function named(name: unknown): Pick<Project, "name"> {
  const clean = typeof name === "string" && name.trim().slice(0, maxName).trim()
  return clean ? { name: clean } : {}
}
const header = z.object({ sampleRate: integer(8000, 96000), bpm, beats: integer(1, maxBeats) })

export function validateTake(take: Take) {
  header.parse(take)
  if (
    !(take.samples instanceof Float32Array) ||
    Math.abs(take.samples.length - (take.sampleRate * take.beats * 60) / take.bpm) > 1 ||
    !take.samples.every((x) => Number.isFinite(x) && Math.abs(x) <= 1)
  ) {
    throw new Error("Invalid recording.")
  }
  return take
}

// The browser does it many times faster, where it can.
type Native = { fromBase64?: (text: string) => Uint8Array<ArrayBuffer> }
function toBase64(bytes: Uint8Array & { toBase64?: () => string }) {
  if (bytes.toBase64) return bytes.toBase64()
  let base64 = ""
  for (let i = 0; i < bytes.length; i += 12000)
    base64 += btoa(String.fromCharCode(...bytes.subarray(i, i + 12000)))
  return base64
}
function fromBase64(text: string) {
  const native = (Uint8Array as Native).fromBase64
  return native ? native.call(Uint8Array, text) : Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
}

export function projectText({ song, take, name }: Project) {
  let vocal
  if (take) {
    const { samples, ...meta } = take
    const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength)
    vocal = { ...meta, base64: toBase64(bytes) }
  }
  return JSON.stringify({ format: "helium-1", name, song, vocal })
}

export function parseProject(text: string): Project {
  if (text.length > maxFile) throw new Error("The file is too large.")
  const data = JSON.parse(text)
  if (data?.format !== "helium-1") throw new Error("Unrecognized project format.")
  const song = validateSong(data.song)
  if (!data.vocal) return { song, ...named(data.name) }
  const info = header.parse(data.vocal)
  const take = validateTake({ ...info, samples: new Float32Array(fromBase64(data.vocal.base64).buffer) })
  return { song, take, ...named(data.name) }
}
