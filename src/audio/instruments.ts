import {
  loopBeats,
  roleOf,
  secondsPerBeat,
  type Channel,
  type Instrument,
  type Note,
  type Song,
  type TrackId,
} from "../music/session.ts"
import { catalog, entry, synthSounds, type SynthSound } from "../music/catalog.ts"
import { heardIn, type Heard, type Section } from "../music/section.ts"
import { occurrences } from "./timeline.ts"

const registrations = new WeakMap<BaseAudioContext, Promise<void>>()
let synth: Promise<WebAssembly.Module> | undefined

// Compiled while it downloads, once for the speakers and all the exports.
export function compileSynth() {
  return (synth ??= fetch("/instruments.wasm")
    .then((response) => {
      if (!response.ok) throw new Error("The synthesizer could not be loaded.")
      return WebAssembly.compileStreaming(response)
    })
    .catch((e) => {
      synth = undefined
      throw e
    }))
}

export async function loadSynth(ctx: BaseAudioContext) {
  if (!ctx.audioWorklet) throw new Error("To use the synthesizer, open the studio on localhost or HTTPS.")
  if (!registrations.has(ctx)) {
    const registered = ctx.audioWorklet.addModule("/synthesis.js").catch((e) => {
      registrations.delete(ctx)
      throw e
    })
    registrations.set(ctx, registered)
  }
  const [module] = await Promise.all([compileSynth(), registrations.get(ctx)])
  return module
}

// Basses that slide from one note to the next, like all that is bowed, blown
// or sung. An organ or a plucked string strikes every note of a bass line.
const sliding: Instrument[] = ["fretless", "acid", "reese", "eight", "wobble", "theremin", "contrabass"]
const struck: Instrument[] = ["strings", "pizzicato"]
// A melody joins its notes on any instrument, the other single lines only on
// those above. Chords never do.
export function joins(id: TrackId, instrument: Instrument) {
  const role = roleOf(id)
  if (role === "lead") return true
  if ((role !== "bass" && role !== "arp") || !(instrument in catalog)) return false
  const { family } = entry(instrument as SynthSound)
  return (
    sliding.includes(instrument) ||
    (["Strings", "Brass", "Woodwinds", "Voices"].includes(family) && !struck.includes(instrument))
  )
}

// These slide as far as they like: an acid line jumps an octave that way.
const far: Instrument[] = ["acid", "eight", "theremin"]
export function legato(previous: Note | undefined, note: Note, instrument: Instrument) {
  return previous &&
    Math.abs(previous.at + previous.length - note.at) < 0.025 &&
    Math.abs(previous.pitch - note.pitch) <= (far.includes(instrument) ? 12 : 4)
    ? previous.pitch - note.pitch
    : 0
}

export function synthEvent(
  channel: Channel,
  n: Note,
  frame: number,
  duration: number,
  offset: number,
  glide: number,
) {
  const id = synthSounds.indexOf(channel.instrument as SynthSound)
  if (id < 0) throw new Error("Instrument unavailable.")
  const key = Math.round(n.at * 960) + n.pitch * 5101 + id * 12671
  const seed = Math.imul(key ^ (key >>> 11), 1597334677) >>> 0
  return {
    frame,
    id,
    midi: n.pitch,
    velocity: n.velocity,
    duration,
    offset,
    glide,
    seed,
    expression: n.expression,
    attack: channel.attack ?? 0.5,
    release: channel.release ?? 0.5,
    touch: channel.touch ?? 0.5,
    motion: channel.motion ?? 0.5,
  }
}

export type SynthEvent = ReturnType<typeof synthEvent>

// One lap of a part from the given beat on, or of the section of it that repeats.
// Its frames count from `origin`, the first of the lap, and are whole: wherever
// playback starts, every note falls on the frame where it falls in an export.
// After an edit `known` is what the track was playing until now.
export function lapEvents(
  song: Song,
  id: TrackId,
  notes: Note[],
  from: number,
  origin: number,
  beat: number,
  known: Note[] = [],
  section?: Section,
) {
  const size = section ? section.to - section.from : loopBeats(song)
  const step = secondsPerBeat(song)
  const events: SynthEvent[] = []
  const channel = song.tracks[id]
  // A stroke is never struck again when it is already under way.
  const struck = roleOf(id) === "drums" || roleOf(id) === "percussion"
  const ringing = (n: Note) => known.some(({ at, pitch }) => at === n.at && pitch === n.pitch)
  const lap: Heard[] = section
    ? heardIn(notes, section, struck)
    : notes.map((note) => ({ at: note.at, length: note.length, note }))
  const before = new Map(joins(id, channel.instrument) ? lap.map((n, i) => [n, lap[i - 1]?.note]) : [])
  occurrences(lap, size, from, from + size, true, (n, at, offset) => {
    const { note } = n
    if (struck && offset * step > 0.034 && !ringing(note)) return
    const frame = origin + Math.round(at * beat)
    const length = (n.length - offset) * step
    const glide = legato(before.get(n), note, channel.instrument)
    events.push(synthEvent(channel, note, frame, length, offset * step, glide))
  })
  return events
}

// Only a track that plays the kick has something to say to the ducking.
const kick = 36
export const kicksOf = (id: TrackId, events: SynthEvent[]) =>
  roleOf(id) === "drums" ? events.filter((event) => event.midi === kick) : []
