import type { Channel, Instrument, Note } from "../music/session.ts"

// The order matches the public interface of dsp/src/lib.rs.
const patches: Instrument[] = [
  "piano",
  "house",
  "rhodes",
  "electric",
  "pluck",
  "bell",
  "organ",
  "synth",
  "pad",
  "strings",
  "saw",
  "square",
  "flute",
  "analog",
  "sub",
  "live",
  "machine",
  "tamb",
  "shaker",
]
const registrations = new WeakMap<BaseAudioContext, Promise<void>>()
let synth: Promise<WebAssembly.Module> | undefined

export async function loadSynth(ctx: BaseAudioContext) {
  if (!ctx.audioWorklet) throw new Error("Per il sintetizzatore apri lo studio su localhost o HTTPS.")
  synth ??= fetch("/instruments.wasm")
    .then(async (response) => {
      if (!response.ok) throw new Error("Non posso caricare il sintetizzatore.")
      return WebAssembly.compile(await response.arrayBuffer())
    })
    .catch((e) => {
      synth = undefined
      throw e
    })
  if (!registrations.has(ctx)) {
    const registered = ctx.audioWorklet.addModule("/synthesis.js").catch((e) => {
      registrations.delete(ctx)
      throw e
    })
    registrations.set(ctx, registered)
  }
  const [module] = await Promise.all([synth, registrations.get(ctx)])
  return module
}

export function legato(previous: Note | undefined, note: Note) {
  return previous &&
    Math.abs(previous.at + previous.length - note.at) < 0.025 &&
    Math.abs(previous.pitch - note.pitch) <= 4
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
  const id = patches.indexOf(channel.instrument)
  if (id < 0) throw new Error("Strumento non disponibile.")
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
export type Bus = {
  input: GainNode
  source?: AudioWorkletNode
  control?: GainNode
  vocal?: AudioBufferSourceNode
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
  node.onprocessorerror = () => fail("Sintetizzatore interrotto. Ferma e riavvia la riproduzione.")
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
  bus.vocal?.stop()
  bus.vocal?.disconnect()
  bus.control?.disconnect()
  bus.input.disconnect()
}
