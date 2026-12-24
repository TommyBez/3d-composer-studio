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
import { mod } from "../music/theory.ts"
import { occurrences } from "./timeline.ts"

const registrations = new WeakMap<BaseAudioContext, Promise<void>>()
let synth: Promise<WebAssembly.Module> | undefined

export function compileSynth() {
  return (synth ??= fetch("/instruments.wasm")
    .then(async (response) => {
      if (!response.ok) throw new Error("The synthesizer could not be loaded.")
      return WebAssembly.compile(await response.arrayBuffer())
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

// One lap from the given beat, whose first instant falls on `origin`. All
// starts are absolute in the audio clock. Fractional frame periods are
// rounded only when a specific occurrence enters the render block.
export function lapEvents(
  song: Song,
  id: TrackId,
  notes: Note[],
  from: number,
  origin: number,
  sampleRate: number,
) {
  const size = loopBeats(song)
  const step = secondsPerBeat(song)
  const events: SynthEvent[] = []
  const channel = song.tracks[id]
  const strokes = roleOf(id) === "drums" || roleOf(id) === "percussion"
  const before = new Map(joins(id, channel.instrument) ? notes.map((n, i) => [n, notes[i - 1]]) : [])
  const head = mod(from, size)
  occurrences(notes, size, head, head + size, true, (n, beat, offset) => {
    if (strokes && offset > 0.034 / step) return
    const frame = origin + (beat - head) * step * sampleRate
    const length = (n.length - offset) * step
    events.push(
      synthEvent(channel, n, frame, length, offset * step, legato(before.get(n), n, channel.instrument)),
    )
  })
  return events
}

// Only a track that plays the kick has something to say to the sidechain.
export const hasKick = (id: TrackId, notes: Note[]) =>
  roleOf(id) === "drums" && notes.some((n) => n.pitch === 36)

export type Bus = {
  input: GainNode
  source?: AudioWorkletNode
  control?: GainNode
  clips?: AudioBufferSourceNode[]
}

export function send(
  bus: Bus,
  module: WebAssembly.Module,
  events: SynthEvent[],
  step: number,
  period: number,
  fail: (msg: string) => void,
) {
  if (!events.length) return
  const node = new AudioWorkletNode(bus.input.context, "composer-instrument", {
    numberOfInputs: 0,
    numberOfOutputs: bus.control ? 2 : 1,
    outputChannelCount: bus.control ? [2, 1] : [2],
    processorOptions: { module, events, period, step },
  })
  node.onprocessorerror = () => fail("The synthesizer stopped. Stop and restart playback.")
  node.connect(bus.input)
  if (bus.control) node.connect(bus.control, 1, 0)
  bus.source = node
}

export function disposeBus(bus: Bus) {
  if (bus.source) {
    bus.source.port.postMessage(null)
    bus.source.disconnect()
    bus.source.port.close()
  }
  for (const clip of bus.clips ?? []) {
    clip.stop()
    clip.disconnect()
  }
  bus.control?.disconnect()
  bus.input.disconnect()
}
