// The audio side of a browser, for tests in Node: the processor, the engine and
// the workers are the real ones, only Web Audio around them is a stand-in.
import { readFileSync } from "node:fs"
import { Worker as Thread } from "node:worker_threads"
import {
  clockOf,
  modes,
  pack,
  part,
  stripOf,
  type Answer,
  type Command,
  type Strip,
} from "../src/audio/desk.ts"
import { lapEvents } from "../src/audio/instruments.ts"
import { score } from "../src/music/score.ts"
import type { Song, TrackId } from "../src/music/session.ts"

const shipped = (name: string) => new URL("../public/" + name, import.meta.url)
const binary = readFileSync(shipped("instruments.wasm"))
export const module = new WebAssembly.Module(binary)

type Kernel = WebAssembly.Exports & {
  memory: WebAssembly.Memory
  desk_render: (frame: number, count: number) => number
  desk_tracks: (frame: number, count: number) => void
  desk_meters: () => number
  meter_open: (rate: number) => number
  meter_push: (count: number) => void
  meter_read: () => number
}
export type Processor = {
  dsp: Kernel
  // The exchange area of the desk, channel by channel.
  channels: Float32Array[]
  port: { onmessage: (event: { data: Command[] }) => void }
  process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean
}
type Scope = { sampleRate: number; currentFrame: number }

// An audio thread with one processor. `say` hears its messages.
export function audioThread(say: (answer: Answer) => void = () => {}, rate = 48000, players = 2) {
  const scope: Scope = { sampleRate: rate, currentFrame: 0 }
  let Desk!: new (options: object) => Processor
  class AudioWorkletProcessor {
    port = { postMessage: (answer: Answer) => say(structuredClone(answer)), close() {} }
  }
  const register = (_: string, type: typeof Desk) => (Desk = type)
  // The frame changes under the script, like the one of the real thread.
  const script = `with (scope) { ${readFileSync(shipped("synthesis.js"))} }`
  new Function("AudioWorkletProcessor", "registerProcessor", "scope", script)(
    AudioWorkletProcessor,
    register,
    scope,
  )
  const processor = new Desk({ processorOptions: { module, players } })
  return {
    scope,
    processor,
    tell: (...commands: Command[]) => processor.port.onmessage({ data: commands }),
    // What comes out of so many frames, from the present one on.
    play(frames: number, input?: (frame: number, count: number) => Float32Array[][]) {
      const sound = [new Float32Array(frames), new Float32Array(frames)]
      for (let at = 0; at < frames; at += 128) {
        const count = Math.min(128, frames - at)
        const block = sound.map((channel) => channel.subarray(at, at + count))
        processor.process(input?.(scope.currentFrame, count) ?? [], [block])
        scope.currentFrame += count
      }
      return sound
    },
  }
}

export const power = (sound: Float32Array[]) =>
  sound.reduce((sum, channel) => sum + channel.reduce((sum, x) => sum + x * x, 0), 0)
// What is left of a sound when another one is taken away, in dB below it.
export const residual = (sound: Float32Array[], other: Float32Array[]) =>
  10 * Math.log10(power(sound.map((side, ear) => side.map((x, i) => x - other[ear][i]))) / power(sound))

// The first two bars of a part, alone on a channel with these settings: how loud
// it is, in LUFS, and what the compressor takes from each of its notes, in dB.
let channel: ReturnType<typeof audioThread> | undefined
export function onChannel(song: Song, id: TrackId, settings: Partial<Strip>) {
  const { processor, tell } = (channel ??= audioThread())
  const { dsp } = processor
  const [rate, block, beats] = [48000, 128, 8]
  const { lap, beat } = clockOf(song, rate)
  const events = lapEvents(song, id, score(song)[id], 0, 0, beat).filter((e) => e.frame < beats * beat)
  tell(
    ["open", 1, rate],
    ["mix", pack({}, [[0, { ...stripOf(song, id), gain: 1, bus: 0, ...settings }]]), 1],
    ["transport", 0, lap, beat, 1],
    ["measure", 1],
    part(0, events, { frame: 0, period: 0, beat, mode: modes.replace }),
  )
  const area = dsp.meter_open(rate)
  const read = (address: number, at: number) => new Float32Array(dsp.memory.buffer, address, at + 1)[at]
  const taken: number[] = []
  for (let at = 0; at < beats * beat; at += block) {
    dsp.desk_tracks(at, block)
    const heard = new Float32Array(dsp.memory.buffer, area, 2 * block)
    // The fifth and the sixth channel are the sum of the instruments.
    for (const ear of [0, 1]) heard.set(processor.channels[5 + ear], ear * block)
    dsp.meter_push(block)
    taken.push(read(dsp.desk_meters(), 17))
  }
  // The strings of a chord are one stroke, even when they do not start together.
  const strokes = events
    .map(({ frame }) => Math.floor(frame / block))
    .sort((a, b) => a - b)
    .filter((at, i, all) => !i || at - all[i - 1] > 15)
  const notes = strokes.map((at, i) => Math.max(...taken.slice(at, strokes[i + 1])))
  return { loudness: read(dsp.meter_read(), 2), notes }
}

class FakeBuffer {
  numberOfChannels: number
  length: number
  sampleRate: number
  channels: Float32Array[]
  constructor(options: { numberOfChannels: number; length: number; sampleRate: number }) {
    this.numberOfChannels = options.numberOfChannels
    this.length = options.length
    this.sampleRate = options.sampleRate
    this.channels = Array.from({ length: options.numberOfChannels }, () => new Float32Array(options.length))
  }
  getChannelData(c: number) {
    return this.channels[c]
  }
  copyToChannel(samples: Float32Array, c: number) {
    this.channels[c].set(samples)
  }
}

// Knows which inputs of the desk it reaches, not how it fades.
class FakeNode {
  gain = { setTargetAtTime() {} }
  buffer?: FakeBuffer
  loop = false
  next?: FakeNode
  input = 0
  from = 0
  until = Infinity
  onended?: () => void
  private offset = 0
  private context: FakeContext
  constructor(context: FakeContext) {
    this.context = context
  }
  connect(target: FakeNode, _output = 0, input = 0) {
    this.next = target
    this.input = input
    return target
  }
  disconnect() {
    this.next = undefined
  }
  start(at: number, offset: number) {
    this.from = Math.round(at * this.context.sampleRate)
    this.offset = Math.round(offset * this.context.sampleRate)
    this.context.sources.add(this)
  }
  stop(at: number) {
    this.until = Math.round(at * this.context.sampleRate)
  }
  read(frame: number, count: number) {
    return this.buffer!.channels.map((channel) =>
      Float32Array.from({ length: count }, (_, i) => {
        const at = frame + i
        return at < this.from || at >= this.until
          ? 0
          : channel[(at - this.from + this.offset) % channel.length]
      }),
    )
  }
}
class FakeDesk extends FakeNode {
  onprocessorerror?: () => void
  posted: Command[][] = []
  thread: ReturnType<typeof audioThread>
  port = {
    onmessage: undefined as ((event: { data: Answer }) => void) | undefined,
    postMessage: (commands: Command[], transfer: Transferable[]) => {
      this.posted.push(commands.map((command) => [...command]) as Command[])
      const data = structuredClone(commands, { transfer })
      this.thread.processor.port.onmessage({ data })
    },
    close() {},
  }
  constructor(context: FakeContext, _name: string, options: { processorOptions: { players: number } }) {
    super(context)
    const say = (data: Answer) => queueMicrotask(() => this.port.onmessage?.({ data }))
    this.thread = audioThread(say, context.sampleRate, options.processorOptions.players)
    this.thread.scope.currentFrame = context.frame
    context.desk = this
  }
}
export class FakeContext {
  sampleRate = 48000
  frame = 0
  state = "suspended"
  baseLatency = 0
  outputLatency = 0
  destination = new FakeNode(this)
  audioWorklet = { addModule: async () => {} }
  sources = new Set<FakeNode>()
  desk?: FakeDesk
  private listeners: (() => void)[] = []
  get currentTime() {
    return this.frame / this.sampleRate
  }
  addEventListener(_: string, listener: () => void) {
    this.listeners.push(listener)
  }
  private become(state: string) {
    if (this.state === state) return
    this.state = state
    for (const listener of this.listeners) listener()
  }
  async resume() {
    this.become("running")
  }
  async suspend() {
    this.become("suspended")
  }
  async close() {
    this.become("closed")
  }
  createMediaStreamSource(_: MediaStream) {
    return new FakeNode(this)
  }
  createGain = () => new FakeNode(this)
  createBufferSource = () => new FakeNode(this)
  createBuffer = (numberOfChannels: number, length: number, sampleRate: number) =>
    new FakeBuffer({ numberOfChannels, length, sampleRate })

  // Lets the clock run, and returns what the speakers play meanwhile.
  play(seconds: number) {
    const sound = [0, 1].map(() => new Float32Array(Math.round(seconds * this.sampleRate)))
    for (let at = 0; at < sound[0].length; at += 128) {
      const count = Math.min(128, sound[0].length - at)
      if (this.state !== "running") continue
      try {
        const heard = this.desk?.thread.play(count, this.inputs) ?? []
        for (const [ear, side] of heard.entries()) sound[ear].set(side, at)
      } catch {
        // A node whose processor fails is silent for ever.
        const { onprocessorerror } = this.desk!
        this.desk = undefined
        onprocessorerror?.()
      }
      this.frame += count
    }
    return sound
  }
  private inputs = (frame: number, count: number) => {
    const inputs: Float32Array[][] = [[], []]
    for (const source of this.sources) {
      if (source.until <= frame) {
        this.sources.delete(source)
        source.onended?.()
      } else if (source.next?.next) inputs[source.next.input] = source.read(frame, count)
    }
    return inputs
  }
}

// A module worker in a thread of its own. They all have to be dismissed at the
// end of the tests, which would wait for them.
const bootstrap = `
const { parentPort, workerData } = require("node:worker_threads")
globalThis.self = globalThis
self.postMessage = (data, { transfer } = {}) => parentPort.postMessage(data, transfer)
import(workerData).then(() => parentPort.on("message", (data) => self.onmessage({ data })))
`
export const workers = new Set<FakeWorker>()
export const dismiss = () => Promise.all([...workers].map((worker) => worker.terminate()))
export class FakeWorker {
  // Where the next workers will look for the processor.
  static script = shipped("synthesis.js").href
  onmessage?: (event: { data: unknown }) => void
  onerror?: () => void
  // What it has been asked to do, by name, and whether it has.
  readonly jobs: { id: number; name: string; done: boolean }[] = []
  // The strips that it has rendered and still holds.
  kept: string[] = []
  private thread: Thread
  constructor(url: URL) {
    this.thread = new Thread(bootstrap, { eval: true, workerData: url.href })
    this.thread.on("message", (data: { id: number; kept?: string[] }) => {
      if (data.kept) {
        this.kept = data.kept
        this.jobs.find(({ id }) => id === data.id)!.done = true
      }
      this.onmessage?.({ data })
    })
    this.thread.on("error", () => this.onerror?.())
    workers.add(this)
  }
  postMessage(data: object) {
    if ("name" in data) this.jobs.push({ ...(data as { id: number; name: string }), done: false })
    this.thread.postMessage("script" in data ? { ...data, script: FakeWorker.script } : data)
  }
  terminate() {
    workers.delete(this)
    return this.thread.terminate()
  }
}
// To be called before the modules under test are imported.
export function browser() {
  Object.assign(globalThis, {
    window: globalThis,
    location: { href: "http://localhost/" },
    AudioContext: FakeContext,
    AudioWorkletNode: FakeDesk,
    AudioBuffer: FakeBuffer,
    Worker: FakeWorker,
    fetch: async () => new Response(binary, { headers: { "Content-Type": "application/wasm" } }),
  })
}
