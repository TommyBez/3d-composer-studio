import { audible, trackIds, type Project, type Song, type TrackId } from "../music/session.ts"
import { score } from "../music/score.ts"
import { clamp } from "../music/theory.ts"
import { loopDelivery, targets, type Delivery, type Depth, type Rendered } from "./delivery.ts"
import { clockOf, finishingOf, modes, pack, panorama, part, stripOf, type Command } from "./desk.ts"
import { bufferOf, channelsOf } from "./encoding.ts"
import { compileSynth, kicksOf, lapEvents, type SynthEvent } from "./instruments.ts"
import type { Finishing, Jobs, Pcm, Reply, Request, Span, Strip } from "./kernel.worker.ts"
import { loopVoice, prepareVocal } from "./vocal.ts"

// Files are rendered by the desk of the speakers, faster than real time, in a
// few workers that live as long as the page. Whatever has not changed since the
// last export is not rendered again.
export type Options = {
  signal?: AbortSignal
  // From 0 to 1.
  progress?: (fraction: number) => void
}
// In the background, most of the time of the processors is left to the others.
type Pace = Options & { gentle?: boolean }

// Bytes for the strips that wait for the next export, and for the sums of the
// present one. Four minutes of a band need all that a good computer can spare.
const { deviceMemory = 4 } = navigator as Navigator & { deviceMemory?: number }
const spacious = deviceMemory >= 8
const shelves = spacious ? 768e6 : 384e6
const workspace = 1e9

// Every worker takes a core, and sums of its own: ten channels of buses, and
// the strip in the making. A very long song leaves room for fewer.
const cores = clamp(navigator.hardwareConcurrency || 4, 1, 8)
export const workersFor = (frames: number, cores: number, channels = 14) =>
  clamp(Math.floor(workspace / (frames * 4 * channels)), 1, cores)

type Call = {
  resolve: (result: never) => void
  reject: (reason: unknown) => void
  progress?: Options["progress"]
}

class Kernel {
  // Names of the strips that need not be rendered again.
  kept: string[] = []
  private calls = new Map<number, Call>()
  private last = 0
  private worker = new Worker(new URL("./kernel.worker.ts", import.meta.url), {
    type: "module",
    name: "Bounce",
  })

  constructor(module: WebAssembly.Module) {
    this.worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      const call = this.calls.get(data.id)
      if ("progress" in data) return call?.progress?.(data.progress)
      this.kept = data.kept
      this.calls.delete(data.id)
      call?.progress?.(1)
      call?.resolve(data.result as never)
    }
    // What stops one is likely to stop the others: the next export starts anew,
    // whatever a worker that has already been dismissed still has to say.
    this.worker.onerror = () => {
      if (kernels.includes(this)) for (const kernel of kernels.splice(0)) kernel.close()
    }
    const script = new URL("/synthesis.js", location.href).href
    this.post({ script, module, memory: shelves / cores })
  }
  private post(request: Request, transfer: ArrayBuffer[] = []) {
    this.worker.postMessage(request, transfer)
  }
  private close() {
    this.worker.terminate()
    const error = new Error("The synthesizer stopped. Try exporting again.")
    for (const { reject } of this.calls.values()) reject(error)
  }

  // A worker does one thing after the other. What is no longer wanted stops
  // within a few milliseconds.
  run<Name extends keyof Jobs>(
    name: Name,
    job: Parameters<Jobs[Name]>[0],
    { signal, progress, gentle = false }: Pace = {},
    transfer?: ArrayBuffer[],
  ) {
    const id = ++this.last
    const stop = () => {
      this.post({ cancel: id })
      this.calls.get(id)?.reject(signal!.reason)
      this.calls.delete(id)
    }
    return new Promise<Awaited<ReturnType<Jobs[Name]>>>((resolve, reject) => {
      signal?.throwIfAborted()
      signal?.addEventListener("abort", stop)
      this.calls.set(id, { resolve, reject, progress })
      this.post({ id, name, job, gentle }, transfer)
    }).finally(() => signal?.removeEventListener("abort", stop))
  }
}
const kernels: Kernel[] = []

const buffersOf = (sound: { buffer: ArrayBuffer }[] | { buffer: ArrayBuffer }[][]) =>
  sound.flat().map(({ buffer }) => buffer)

// A track, where it goes after its strip, and how heavy it is.
type Strand = { id: TrackId; strip: Strip; sends: number[][]; cost: number }

async function hire(count: number) {
  const module = await compileSynth()
  while (kernels.length < count) kernels.push(new Kernel(module))
  return kernels.slice(0, count)
}

// Hands the tracks out. Every worker takes those that it has kept, then the
// heaviest that nobody has.
async function share(
  strands: Strand[],
  team: Kernel[],
  work: (kernel: Kernel, strand: Strand) => Promise<unknown>,
) {
  const rest = strands.toSorted((a, b) => b.cost - a.cost)
  const lanes = team.map(async (kernel) => {
    for (;;) {
      const own = rest.findIndex(({ strip }) => kernel.kept.includes(strip.key))
      const free = rest.findIndex(({ strip }) => !team.some(({ kept }) => kept.includes(strip.key)))
      const next = own < 0 ? free : own
      if (next < 0) return
      await work(kernel, rest.splice(next, 1)[0])
    }
  })
  await Promise.all(lanes)
}

// Runs a render made of many pieces. The progress of each counts as much as it
// costs. When one fails, or nobody waits any more, the others stop as well.
async function together<T>(
  { signal, progress, gentle }: Pace,
  total: number,
  work: (piece: (cost?: number) => Pace, sum: number) => Promise<T>,
) {
  const failed = new AbortController()
  const stop = AbortSignal.any(signal ? [signal, failed.signal] : [failed.signal])
  const sum = ++sums
  let done = 0,
    told = 0
  const piece = (cost = 0) => {
    let before = 0
    const report = (fraction: number) => {
      done += (fraction - before) * cost
      before = fraction
      // To draw it takes time as well.
      if (stop.aborted || performance.now() - told < 80) return
      told = performance.now()
      progress?.(Math.min(1, done / total))
    }
    return { signal: stop, progress: report, gentle }
  }
  try {
    const result = await work(piece, sum)
    progress?.(1)
    return result
  } catch (error) {
    failed.abort(error)
    // Nobody will ask for what has been added up until now.
    for (const kernel of kernels) kernel.run("collect", { sum }).catch(() => {})
    throw error
  }
}
let sums = 0

// A name for what a desk has to do: the same notes, sounds and settings always
// have the same one.
function digest(commands: Command[]) {
  let a = 0x811c9dc5,
    b = 0x2545f491,
    text = ""
  for (const value of commands.flat()) {
    if (typeof value !== "object") {
      text += value + " "
      continue
    }
    for (const word of new Uint32Array(value.buffer)) {
      a = Math.imul(a ^ word, 0x9e3779b1)
      b = Math.imul(b ^ word, 0x85ebca6b)
      a ^= a >>> 15
      b ^= b >>> 13
    }
  }
  return text + a + " " + b
}
// A recording is known by the object that holds it.
const recordings = new WeakMap<object, number>()
let recorded = 0
function nameOf(recording: object) {
  if (!recordings.has(recording)) recordings.set(recording, ++recorded)
  return " " + recordings.get(recording)
}

// Seconds until rooms, releases and compressors have come to rest. An echo that
// feeds itself takes longer to fall by 60 dB, or never does.
const tails = { usual: 20, most: 90 }
// After a song has played for so long, one lap is like the next: play one more
// and the last, and copy.
function spanOf(song: Song, { rate, repeats, ending }: Delivery): Span {
  const { lap } = clockOf(song, rate)
  const { echo, repeats: share } = finishingOf(song)
  const longest = clamp((-3 * echo) / Math.log10(Math.min(0.95, share)), tails.usual, tails.most)
  const loop = ending === "loop"
  const laps = loop ? 1 : Math.min(repeats, 2 + Math.ceil((longest * rate) / lap))
  return { rate, lap, laps, copies: repeats - laps, loop, longest }
}

// What has to be rendered of every track that is heard.
async function arrange({ song, take }: Project, { rate, lap, laps, loop }: Span) {
  const { beat } = clockOf(song, rate)
  const notes = score(song)
  const sung = take && audible(song, "vocal") ? await prepareVocal(take, song, rate) : undefined
  const recording = sung && loopVoice(sung, song, lap)
  // The same recording always arrives in the same object.
  const known = recording ? nameOf(recording) : ""
  const { pump, key } = finishingOf(song)
  const tracks = trackIds(song)
    .filter((id) => audible(song, id))
    .map((id) => ({ id, strip: stripOf(song, id), events: lapEvents(song, id, notes[id], 0, 0, beat) }))
  const kicks = tracks
    .map(({ id, strip, events }) => ({ share: strip.share, events: kicksOf(id, events) }))
    .filter(({ events }) => events.length)

  // A song has an end, and so its laps are written one after the other.
  function play(slot: number, events: SynthEvent[], mode: number) {
    const all = Array.from({ length: laps }, (_, n) =>
      events.map((event) => ({ ...event, frame: event.frame + n * lap })),
    )
    return part(slot, all.flat(), { frame: 0, period: loop ? lap : 0, beat, mode })
  }
  return tracks.flatMap(({ id, strip, events }): Strand[] => {
    const voice = id === "vocal" && recording ? channelsOf(recording.audio) : undefined
    if (!events.length && !voice) return []
    // The fader and all that comes after it only scale the sound. Whoever moves
    // them does not have to wait for the strip.
    const { gain, pan, large, small, echo, bus, ...settings } = strip
    const sides = panorama(pan)
    const pushed = pump * strip.kick ? kicks : []
    const room = strip.voice && recording ? recording.key.getChannelData(0) : undefined
    const mix = pack({ pump: pushed.length ? pump : 0, key: room ? key : 0 }, [
      [0, { ...settings, gain: 1, share: 0 }],
      ...pushed.map(({ share }, i) => [i + 1, { share }] as const),
    ])
    const commands: Command[] = [
      ["open", 1 + pushed.length, rate],
      ["mix", mix, 1],
      ["transport", 0, lap, beat, 1],
      voice ? ["voice", 0, 0, 1] : play(0, events, modes.replace),
      ...pushed.map(({ events }, i) => play(i + 1, events, modes.gate)),
    ]
    const released = events.map(({ frame, duration }) => frame + duration * rate)
    return [
      {
        id,
        strip: {
          key: digest(commands) + (voice || room ? known : ""),
          commands,
          voice,
          room,
          end: lap * (laps - 1) + Math.max(0, ...released),
        },
        sends: [1 - bus, bus, large, small, echo].map((send) => sides.map((side) => gain * send * side)),
        cost: laps * events.reduce((sum, { duration }) => sum + duration + 0.5, 1),
      },
    ]
  })
}

// What happens to the sum of the tracks, but for these settings.
function finishing(song: Song, { rate, lap }: Span, settings: object = {}): Finishing {
  const all = { ...finishingOf(song), ...settings }
  const commands: Command[] = [
    ["open", 0, rate],
    ["mix", pack(all, []), 1],
    ["transport", 0, lap, clockOf(song, rate).beat, 1],
  ]
  // The delay may be silent between one repeat and the next.
  return { commands, calm: 0.5 + all.echo + all.answer }
}
// Gain and limiter come later for a file that has a loudness to reach. A stem
// has no finishing at all.
const bare = { loudness: 1, volume: 1, ceiling: 0 }
const dry = { ...bare, low: 0, mid: 0, high: 0, glue: 0, warmth: 0, width: 1 }

// The weight of finishing a file, next to that of its voices.
const weigh = ({ rate, lap, laps }: Span) => (24 * lap * laps) / rate

// The latest files: sound and video of the same song share one.
const files = new Map<string, Rendered>()

// Those on their way. Who asks for a file that somebody is already waiting for
// waits with them, and the last to give up stops the work.
type Making = { waiting: Set<Pace>; stop: AbortController; file: Promise<Rendered> }
const making = new Map<string, Making>()

function wait(name: string, own: Pace, make: (options: Pace) => Promise<Rendered>) {
  const { signal, gentle } = own
  signal?.throwIfAborted()
  let shared = making.get(name)
  if (!shared) {
    const waiting = new Set<Pace>()
    const stop = new AbortController()
    const progress = (fraction: number) => waiting.forEach(({ progress }) => progress?.(fraction))
    shared = { waiting, stop, file: make({ signal: stop.signal, progress, gentle }) }
    making.set(name, shared)
  }
  const { waiting, stop, file } = shared
  waiting.add(own)
  const leave = () => {
    waiting.delete(own)
    if (!waiting.size && making.get(name) === shared) making.delete(name)
  }
  return new Promise<Rendered>((resolve, reject) => {
    signal?.addEventListener("abort", () => {
      leave()
      reject(signal.reason)
      if (!waiting.size) stop.abort(signal.reason)
    })
    file.then(resolve, reject).finally(leave)
  })
}

async function mix(project: Project, delivery: Delivery, options: Pace) {
  const { song } = project
  const span = spanOf(song, delivery)
  const strands = await arrange(project, span)
  const goal = targets[delivery.target]
  const target = "loudness" in goal ? goal : undefined
  const last = finishing(song, span, target && bare)
  const tracks = strands.map(({ strip, sends }) => [strip.key, sends])
  const { rate, repeats, ending } = delivery
  const name = JSON.stringify([rate, delivery.target, repeats, ending, digest(last.commands), tracks])
  async function make(options: Pace) {
    const total = strands.reduce((sum, { cost }) => sum + cost, weigh(span))
    const frames = span.lap * span.laps
    const width = workersFor(frames, cores)
    // The sums of a long song weigh more than all the rest. One more worker
    // makes them, and the others only have their strips to hold.
    const apart = spacious && width < cores
    const { audio, report } = await together(options, total, async (piece, sum) => {
      const count = apart ? 1 + workersFor(frames, cores, 2) : Math.min(width, strands.length || 1)
      const [first, ...others] = await hire(count)
      const team = apart ? others : [first, ...others]
      await share(strands, team, async (kernel, { strip, sends, cost }) => {
        const job = { span, strip, sends, sum: apart ? undefined : sum }
        const { audio: sound } = await kernel.run("strip", job, piece(cost))
        if (apart) await first.run("add", { sound, sends, sum }, piece(), buffersOf(sound))
      })
      const adders = apart ? [first] : team
      const sums = await Promise.all(adders.map((kernel) => kernel.run("collect", { sum }, piece())))
      const parts = sums.map(({ audio }) => audio)
      const job = { span, finishing: last, parts, target }
      return first.run("mix", job, piece(weigh(span)), buffersOf(parts.flat()))
    })
    return { audio: bufferOf(audio, span.rate), report }
  }
  const file = files.get(name) ?? (await wait(name, options, make))
  // The one used last is the last to go.
  files.delete(name)
  files.set(name, file)
  for (const name of [...files.keys()].slice(0, -2)) files.delete(name)
  return file
}

// Rendering ahead of the next export, which will probably be like the last one,
// for whoever has made one. The others keep their processor to themselves.
let ahead = new AbortController()
let usual: Delivery | undefined
const pause = 1200

export function warm(project: Project) {
  ahead.abort()
  const delivery = usual
  if (!delivery) return
  const { signal } = (ahead = new AbortController())
  // Wait for whoever is moving a fader. An error will show up in the export.
  setTimeout(() => {
    if (!signal.aborted) mix(project, delivery, { signal, gentle: true }).catch(() => {})
  }, pause)
}

export function renderMix(project: Project, delivery: Delivery, options: Options = {}): Promise<Rendered> {
  ahead.abort()
  usual = delivery
  return mix(project, delivery, options)
}

export async function renderLoop(project: Project) {
  ahead.abort()
  return (await mix(project, loopDelivery, {})).audio
}

// Every track on its own, with its share of the rooms and of the delay. All
// together they are the mix before the finishing.
export async function renderStems(project: Project, delivery: Delivery, options: Options = {}) {
  ahead.abort()
  const { song } = project
  const span = spanOf(song, delivery)
  const strands = await arrange(project, span)
  const stems = new Map<TrackId, Pcm>()
  const total = strands.reduce((sum, { cost }) => sum + cost + weigh(span), 0)
  const width = Math.min(workersFor(span.lap * span.laps, cores), strands.length || 1)
  await together(options, total, async (piece) =>
    share(strands, await hire(width), async (kernel, { id, strip, sends, cost }) => {
      const job = { span, strip, sends, finishing: finishing(song, span, dry) }
      const { audio } = await kernel.run("stem", job, piece(cost + weigh(span)))
      stems.set(id, audio)
    }),
  )
  // As long as the one that rings longest, to be put side by side.
  const length = Math.max(0, ...[...stems.values()].map(([channel]) => channel.length))
  return strands.map(({ id }) => ({ id, audio: bufferOf(stems.get(id)!, span.rate, length) }))
}

// A file to be saved. The page goes on while the workers write it.
export async function waveOf(audio: AudioBuffer, depth: Depth = 24) {
  if (!kernels.length) kernels.push(new Kernel(await compileSynth()))
  const kernel = kernels[written++ % kernels.length]
  const job = { audio: channelsOf(audio), rate: audio.sampleRate, depth }
  const { file } = await kernel.run("encode", job)
  return new Blob([file], { type: "audio/wav" })
}
let written = 0
