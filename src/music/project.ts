import { z } from "zod"
import {
  instruments,
  styles,
  trackIds,
  tracks,
  validFigure,
  type Instrument,
  type Project,
  type Song,
  type Take,
} from "./session.ts"
import { parseChord } from "./theory.ts"

const pct = z.number().min(0).max(1)
const bpm = z.int().min(55).max(200)
const note = z.object({
  at: z.number().min(0).lt(32),
  length: z.number().gt(0).max(32),
  velocity: pct,
  expression: z
    .array(z.tuple([z.int().min(-200).max(200), z.int().min(0).max(140)]))
    .min(2)
    .max(64)
    .optional(),
  pitch: z.int().min(12).max(119),
})
const channel = z.object({
  enabled: z.boolean(),
  solo: z.boolean(),
  volume: pct,
  pan: z.number().min(-1).max(1),
  reverb: pct,
  delay: pct,
  tone: pct,
  attack: pct.optional(),
  release: pct.optional(),
  touch: pct.optional(),
  motion: pct.optional(),
  octave: z.int().min(-2).max(2),
  variant: z.int().min(0).max(11),
  notes: z.array(note).max(768).optional(),
  figure: z.string().refine(validFigure).optional(),
  pattern: z
    .object({
      period: z.int().min(4).max(32).multipleOf(4),
      strokes: z
        .array(
          z.object({ at: z.number().min(0).lt(32), length: z.number().positive().max(4), velocity: pct }),
        )
        .min(1)
        .max(128),
    })
    .refine((p) => p.strokes.every((h) => h.at < p.period))
    .optional(),
  instrument: z.enum(Object.keys(instruments) as Instrument[]),
})
const songSchema = z
  .object({
    bpm,
    progression: z
      .array(
        z
          .string()
          .max(18)
          .refine((name) => !!parseChord(name)),
      )
      .min(1)
      .max(8),
    style: z.enum(styles),
    swing: pct,
    volume: pct,
    leslie: z.boolean(),
    phaser: z.boolean(),
    tracks: z.record(z.enum(trackIds), channel),
  })
  .refine((song) =>
    trackIds.every((id) => {
      const c = song.tracks[id]
      return (
        tracks[id].sounds.includes(c.instrument) &&
        (!c.pattern || id === "piano" || id === "harmony") &&
        [c.pattern, c.figure, c.notes].filter(Boolean).length <= 1
      )
    }),
  )
const header = z.object({ sampleRate: z.int().min(8000).max(96000), bpm, beats: z.int().min(1).max(32) })

function validateTake(take: Take) {
  header.parse(take)
  if (
    !(take.samples instanceof Float32Array) ||
    Math.abs(take.samples.length - (take.sampleRate * take.beats * 60) / take.bpm) > 1 ||
    !take.samples.every((x) => Number.isFinite(x) && Math.abs(x) <= 1)
  ) {
    throw new Error("Registrazione non valida.")
  }
  return take
}

export function projectText({ song, take }: Project) {
  let vocal
  if (take) {
    const { samples, ...meta } = take
    const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength)
    let base64 = ""
    for (let i = 0; i < bytes.length; i += 12000)
      base64 += btoa(String.fromCharCode(...bytes.subarray(i, i + 12000)))
    vocal = { ...meta, base64 }
  }
  return JSON.stringify({ format: "helium-1", song, vocal })
}

export function parseProject(text: string): Project {
  if (text.length > 20_000_000) throw new Error("File troppo grande.")
  const data = JSON.parse(text)
  if (data?.format !== "helium-1") throw new Error("Formato progetto non riconosciuto.")
  const song: Song = songSchema.parse(data.song)
  if (!data.vocal) return { song }
  const info = header.parse(data.vocal)
  const raw = atob(data.vocal.base64)
  const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0))
  const take = validateTake({ ...info, samples: new Float32Array(bytes.buffer) })
  return { song, take }
}

let open: Promise<IDBDatabase> | undefined
function database() {
  open ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("helium-3d-composer", 1)
    request.onupgradeneeded = () => request.result.createObjectStore("session")
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve(request.result)
  })
  return open
}

export async function saveProject(project: Project) {
  const db = await database()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("session", "readwrite")
    tx.objectStore("session").put(project, "current")
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
  })
}
export async function loadProject() {
  const db = await database()
  return new Promise<Project | undefined>((resolve, reject) => {
    const request = db.transaction("session", "readonly").objectStore("session").get("current")
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      try {
        const data = request.result
        if (!data) return resolve(undefined)
        const song = songSchema.parse(data.song)
        resolve({ song, take: data.take ? validateTake(data.take) : undefined })
      } catch (error) {
        reject(error)
      }
    }
  })
}
