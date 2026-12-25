// One core of an export: the desk of the speakers, driven faster than real
// time. Until they reach the buses the tracks have nothing to do with each
// other, so each worker plays some of them, keeps them for the next time and
// adds them up. One of the workers then finishes the sum of all.
import type { Depth, Report } from "./delivery.ts"
import type { Command } from "./desk.ts"
import { encodeWav } from "./encoding.ts"
import { clamp } from "../music/theory.ts"

export type Pcm = Float32Array<ArrayBuffer>[]
// Tracks added up, both sides of every bus, in the whole numbers of
// dsp/src/tally.rs. A bus that nobody uses is a hole in the list.
export type Sum = Int32Array<ArrayBuffer>[][]
// What to render, in frames. A loop begins with the tails of its own end. A
// song begins from silence, and goes on after its last lap until it has faded.
// The file has as many laps, and more that are copies. Nothing rings for longer
// than so many seconds.
export type Span = {
  rate: number
  lap: number
  laps: number
  copies: number
  loop: boolean
  longest: number
}
// A track as it leaves its strip, before the fader.
export type Strip = {
  key: string
  commands: Command[]
  // One lap of the recorded voice, and of the key that lowers the backing.
  voice?: Pcm
  room?: Float32Array<ArrayBuffer>
  // The frame where the last note is released.
  end: number
}
export type Loudness = { loudness: number; ceiling: number }

export type Setup = { script: string; module: WebAssembly.Module; memory: number }
export type Request = Setup | { cancel: number } | { id: number; name: string; job: unknown; gentle: boolean }
// The names of the strips that are still here come with every result.
export type Reply = { id: number } & ({ progress: number } | { result: unknown; kept: string[] })

// The class of public/synthesis.js, as far as it is needed here.
type Desk = {
  dsp: {
    memory: WebAssembly.Memory
    desk_tracks(frame: number, count: number): void
    desk_finish(frame: number, count: number): void
    desk_latency(): number
    tally_open(): number
    tally_add(count: number, ...gains: number[]): void
    tally_join(count: number): void
    tally_read(count: number): void
    prepare_limiter(rate: number, ceiling: number, gain: number): number
    limit(count: number): void
    meter_open(rate: number): number
    meter_push(count: number): void
    meter_read(): number
  }
  channels: Float32Array[]
  run(commands: Command[]): void
}
const quantum = 128
// Positions in the exchange area of the desk, and channels of the buses.
const voiceInput = 2
const keyInput = 4
const buses = 5

// A sound is over, or one lap is like the one before, once they stay within
// -120 dB for a while.
const tolerance = 1e-6
// How long that has to last, in seconds: a compressor lets go so slowly that
// what it remembers shows only at the end of a note.
const calm = 2
// What has not ended by itself, like an echo without end, fades out in seconds.
const farewell = 4
// A song is over for whoever listens when nothing goes above -80 dB any more:
// the file ends there, in half a second, and not with a long silence.
const hush = 1e-4
const curtain = 0.5
// Milliseconds of work between one look at the messages and the next.
const turn = 25

let desk: Desk
let memory: number
const shelf = new Map<string, Pcm>()
const sums = new Map<number, Sum>()
const cancelled = new Set<number>()

type Pace = (progress: number) => Promise<void>
class Cancelled extends Error {}
const { port1, port2 } = new MessageChannel()
function pacer(id: number, gentle: boolean): Pace {
  let start = performance.now()
  return async (progress) => {
    const spent = performance.now() - start
    if (spent < turn) return
    self.postMessage({ id, progress } satisfies Reply)
    await new Promise((resolve) => {
      // In the background, leave the processors to who is playing.
      if (gentle) return setTimeout(resolve, 3 * spent)
      port1.onmessage = resolve
      port2.postMessage(null)
    })
    if (cancelled.delete(id)) throw new Cancelled()
    start = performance.now()
  }
}

// Records what `render` plays, block after block. After the end it continues
// for as long as that makes a difference: a loop goes over its own beginning
// until it finds what is already there, in its pauses too, and a song fades.
async function record(
  { rate, lap, laps, loop, longest }: Span,
  end: number,
  calm: number,
  render: (frame: number, count: number) => Float32Array[],
  pace: Pace,
) {
  const length = lap * laps
  const rest = longest * rate
  const size = loop ? length : length + rest
  const most = loop ? length * (1 + Math.ceil(rest / length)) : size
  const recording: Pcm = [new Float32Array(size), new Float32Array(size)]
  let frame = 0,
    same = 0,
    settled = 0
  while (frame < most && settled < calm * rate && !(loop && same >= length)) {
    const at = frame % size
    const count = Math.min(quantum, lap - (frame % lap), size - at)
    const sound = render(frame, count)
    let change = 0,
      peak = 0
    for (const [ear, channel] of recording.entries()) {
      const fresh = sound[ear].subarray(0, count)
      if (frame >= length)
        for (let i = 0; i < count; i++) {
          change = Math.max(change, Math.abs(fresh[i] - channel[at + i]))
          peak = Math.max(peak, Math.abs(fresh[i]))
        }
      channel.set(fresh, at)
    }
    frame += count
    if (frame <= Math.max(length, end) || change > tolerance) same = settled = 0
    else {
      same += count
      // Silence says nothing about a loop.
      if (!loop || peak > tolerance) settled += count
    }
    // Nobody knows how many laps a loop will take.
    await pace(loop ? 1 - 2 ** (-frame / length) : Math.min(1, frame / length))
  }
  if (loop) return recording
  const fade = frame < most ? 0 : farewell * rate
  return recording.map((channel) => {
    const sound = channel.slice(0, frame)
    for (let i = 0; i < fade; i++) sound[frame - 1 - i] *= i / fade
    return sound
  })
}

// What a chain of processors plays comes out late. In a loop the first sounds
// are at the start of the next lap.
function punctual(recording: Pcm, delay: number, loop: boolean) {
  return recording.map((channel) => {
    if (!loop) return channel.slice(delay)
    const turned = new Float32Array(channel.length)
    turned.set(channel.subarray(delay))
    turned.set(channel.subarray(0, delay), channel.length - delay)
    return turned
  })
}

async function play(span: Span, { commands, voice, room, end }: Strip, pace: Pace) {
  desk.run(commands)
  const { lap, laps, loop } = span
  const feed = (samples: Float32Array | undefined, input: number, at: number, count: number) => {
    if (samples) desk.channels[input].set(samples.subarray(at, at + count))
  }
  const render = (frame: number, count: number) => {
    const at = frame % lap
    if (loop || frame < lap * laps) {
      feed(voice?.[0], voiceInput, at, count)
      feed(voice?.[1], voiceInput + 1, at, count)
      feed(room, keyInput, at, count)
    }
    desk.dsp.desk_tracks(frame, count)
    return desk.channels.slice(buses, buses + 2)
  }
  return record(span, end, calm, render, pace)
}

// Sums are made by the module, so many frames at a time: a worker that has just
// begun would interpret every step of a loop over the samples. The module has
// room for two channels of sound, then for two of sums: `input` goes there, and
// `output` comes back from there.
const batch = 4096
type Samples = Float32Array | Int32Array
function tally(length: number, input: Samples[], work: (count: number) => void, output: Samples[]) {
  const { dsp } = desk
  const address = dsp.tally_open()
  const place = (samples: Samples, i: number) => {
    const View = samples.constructor as Float32ArrayConstructor
    return { samples, area: new View(dsp.memory.buffer, address + 4 * batch * i, batch) }
  }
  const [from, to] = [input.map(place), output.map(place)]
  for (let at = 0; at < length; at += batch) {
    const count = Math.min(batch, length - at)
    from.forEach(({ samples, area }) => area.set(samples.subarray(at, at + count)))
    work(count)
    to.forEach(({ samples, area }) => samples.set(area.subarray(0, count), at))
  }
}

// Adds a sound to a bus, with what each side gives to each side, or the sums of
// another worker.
function add(total: Sum, bus: number, other: Pcm | Sum[number], gains?: number[]) {
  const { dsp } = desk
  const known = total[bus]
  const { length } = other[0]
  // The tails of a song have different lengths.
  if (!known || known[0].length < length)
    total[bus] = [0, 1].map((ear) => {
      // New memory that is read before it is written makes every other thread
      // wait, at each of its pages.
      const longer = new Int32Array(length).fill(0)
      if (known) longer.set(known[ear])
      return longer
    })
  const sums = total[bus]
  const work = gains ? (count: number) => dsp.tally_add(count, ...gains) : dsp.tally_join
  tally(length, [...other, ...sums], work, [, , ...sums] as Samples[])
}

// The strips used last stay here, as many as the memory allows.
const size = (sound: Pcm) => sound.reduce((bytes, { byteLength }) => bytes + byteLength, 0)
async function hold(span: Span, strip: Strip, pace: Pace) {
  const sound = shelf.get(strip.key) ?? (await play(span, strip, pace))
  shelf.delete(strip.key)
  shelf.set(strip.key, sound)
  let total = [...shelf.values()].reduce((bytes, sound) => bytes + size(sound), 0)
  for (const [key, sound] of shelf) {
    if (total <= memory) break
    shelf.delete(key)
    total -= size(sound)
  }
  return sound
}

// What a strip gives to music, drums, large and small room and echo.
function spread(total: Sum, sound: Pcm, sends: number[][]) {
  for (const [bus, gains] of sends.entries()) if (gains.some(Boolean)) add(total, bus, sound, gains)
}

// From the buses to the end of the desk.
export type Finishing = { commands: Command[]; calm: number }
async function finish(span: Span, { commands, calm }: Finishing, total: Sum, pace: Pace) {
  const { lap, loop } = span
  // The sums become sound again, in the same memory.
  const sounds = total.map((sums) => {
    const sound = sums.map(({ buffer }) => new Float32Array(buffer))
    tally(sound[0].length, [, , ...sums] as Samples[], desk.dsp.tally_read, sound)
    return sound
  })
  desk.run(commands)
  const render = (frame: number, count: number) => {
    const at = loop ? frame % lap : frame
    const { channels } = desk
    sounds.forEach((sound, bus) =>
      sound.forEach((channel, ear) => {
        const input = channels[buses + 2 * bus + ear].fill(0)
        input.set(channel.subarray(at, at + count))
      }),
    )
    desk.dsp.desk_finish(frame, count)
    return channels
  }
  const end = Math.max(0, ...sounds.flat().map(({ length }) => length))
  const recording = await record(span, end, calm, render, pace)
  return punctual(recording, desk.dsp.desk_latency(), loop)
}

const jobs = {
  // Adds a track to a sum, or hands it over to who adds them all.
  async strip(job: { span: Span; strip: Strip; sends: number[][]; sum?: number }, pace: Pace) {
    const { span, strip, sends, sum } = job
    const sound = await hold(span, strip, pace)
    if (sum !== undefined) return jobs.add({ sound, sends, sum })
    return { audio: shelf.has(strip.key) ? sound.map((channel) => channel.slice()) : sound }
  },
  async add({ sound, sends, sum }: { sound: Pcm; sends: number[][]; sum: number }) {
    const total = sums.get(sum) ?? []
    sums.set(sum, total)
    spread(total, sound, sends)
    return { audio: [] as Pcm }
  },

  // Hands over a sum, bus by bus.
  async collect({ sum }: { sum: number }) {
    const audio = sums.get(sum) ?? []
    sums.delete(sum)
    return { audio }
  },

  // The whole file, from the sums of all the workers.
  async mix(job: { span: Span; finishing: Finishing; parts: Sum[]; target?: Loudness }, pace: Pace) {
    const { span, finishing, parts, target } = job
    const [total, ...others] = parts
    for (const other of others) other.forEach((sums, bus) => add(total, bus, sums))
    const mix = await finish(span, finishing, total, pace)
    const last = () => pace(1)
    if (target) return master(mix, span, target, last)
    const audio = repeat(mix, span)
    return { audio, report: await measure(audio, span.rate, last) }
  },

  // A track on its own, with its share of the rooms.
  async stem(job: { span: Span; strip: Strip; sends: number[][]; finishing: Finishing }, pace: Pace) {
    const { span, strip, sends, finishing } = job
    const total: Sum = []
    spread(total, await hold(span, strip, (progress) => pace(progress / 2)), sends)
    const sound = await finish(span, finishing, total, (progress) => pace((1 + progress) / 2))
    return { audio: repeat(sound, span) }
  },

  // A file, ready to be saved.
  async encode({ audio, rate, depth }: { audio: Float32Array[]; rate: number; depth: Depth }) {
    return { audio: [], file: encodeWav(audio, rate, depth) }
  },
}
export type Jobs = typeof jobs

function ended(sound: Pcm, { rate, lap, laps }: Span) {
  const { length } = sound[0]
  let end = length
  while (end > lap * laps && sound.every((channel) => Math.abs(channel[end - 1]) < hush)) end--
  const fade = Math.min(Math.round(curtain * rate), length - end)
  return sound.map((channel) => {
    const file = channel.slice(0, end + fade)
    for (let i = 0; i < fade; i++) file[end + i] *= 1 - i / fade
    return file
  })
}

// The laps in the middle of a long file are copies. The last lap of a song is
// not like them: a limiter that looks ahead sees nothing after it.
function repeat(recorded: Pcm, span: Span) {
  const { lap, laps, copies, loop } = span
  const sound = loop ? recorded : ended(recorded, span)
  if (!copies) return sound
  const end = lap * (loop ? laps : laps - 1)
  return sound.map((channel) => {
    const file = new Float32Array(channel.length + copies * lap)
    file.set(channel.subarray(0, end))
    for (let i = 0; i < copies; i++) file.set(channel.subarray(end - lap, end), end + i * lap)
    file.set(channel.subarray(end), end + copies * lap)
    return file
  })
}

// The limiter and the meter take blocks of this size at most, one channel
// after the other.
const block = 512
function hand(address: number, audio: Pcm, at: number, count: number) {
  const area = new Float32Array(desk.dsp.memory.buffer, address, 2 * count).fill(0)
  for (const [ear, channel] of audio.entries()) area.set(channel.subarray(at, at + count), ear * count)
  return [area.subarray(0, count), area.subarray(count)]
}

async function measure(audio: Pcm, rate: number, pace: Pace): Promise<Report> {
  const { dsp } = desk
  const area = dsp.meter_open(rate)
  const { length } = audio[0]
  const report = {
    integrated: -Infinity,
    short: -Infinity,
    momentary: -Infinity,
    range: 0,
    truePeak: -Infinity,
  }
  for (let at = 0; at < length; at += block) {
    const count = Math.min(block, length - at)
    hand(area, audio, at, count)
    dsp.meter_push(count)
    const [momentary, short, integrated, range, truePeak] = new Float32Array(
      dsp.memory.buffer,
      dsp.meter_read(),
      5,
    )
    report.momentary = Math.max(report.momentary, momentary)
    report.short = Math.max(report.short, short)
    Object.assign(report, { integrated, range, truePeak })
    await pace(1)
  }
  return report
}

// A sound below the ceiling goes through the limiter as it is, only later.
function limiterDelay(rate: number) {
  const { dsp } = desk
  const area = dsp.prepare_limiter(rate, 1, 1)
  const click = [Float32Array.of(0.5), Float32Array.of(0.5)]
  for (let delay = 0; ; delay += block) {
    const [left] = hand(area, delay ? [new Float32Array(), new Float32Array()] : click, 0, block)
    dsp.limit(block)
    const found = left.findIndex((x) => Math.abs(x) > 0.25)
    if (found >= 0) return delay + found
  }
}

// Brings a mix, still without a limiter, to a loudness. Limiting takes some of
// it back, so the gain is corrected until the file is where it has to be, or
// until its peaks would lose too much. How much comes back is learnt on the way.
const passes = 5
const deepest = 9
async function master(mix: Pcm, span: Span, target: Loudness, pace: Pace) {
  const { rate, lap, loop } = span
  const { dsp } = desk
  const before = await measure(repeat(mix, span), rate, pace)
  if (before.integrated === -Infinity) return { audio: repeat(mix, span), report: before }
  const most = target.ceiling + deepest - before.truePeak
  const delay = limiterDelay(rate)
  // A song fades once more, after the end of the mix.
  const whole = loop ? span : { ...span, lap: mix[0].length, laps: 1 }
  let gain = Math.min(most, target.loudness - before.integrated)
  let last = { gain: 0, loudness: before.integrated }
  for (let pass = 1; ; pass++) {
    const area = dsp.prepare_limiter(rate, 10 ** (target.ceiling / 20), 10 ** (gain / 20))
    const render = (frame: number, count: number) => {
      const sound = hand(area, mix, loop ? frame % lap : frame, count)
      dsp.limit(count)
      return sound
    }
    const audio = repeat(punctual(await record(whole, 0, calm, render, pace), delay, loop), span)
    const report = await measure(audio, rate, pace)
    const loudness = report.integrated
    const missing = target.loudness - loudness
    const given = gain === last.gain ? 1 : clamp((loudness - last.loudness) / (gain - last.gain), 0.3, 1)
    const next = Math.min(most, gain + missing / given)
    if (pass === passes || Math.abs(missing) < 0.05 || Math.abs(next - gain) < 0.05) return { audio, report }
    last = { gain, loudness }
    gain = next
  }
}

async function open({ script, module, memory: room }: Setup) {
  let Desk!: new (options: object) => Desk
  Object.assign(self, {
    sampleRate: 48000,
    AudioWorkletProcessor: class {
      port = { postMessage() {} }
    },
    registerProcessor: (_: string, type: typeof Desk) => (Desk = type),
  })
  await import(/* @vite-ignore */ script)
  desk = new Desk({ processorOptions: { module } })
  memory = room
}

async function run(request: Exclude<Request, { cancel: number }>) {
  if ("script" in request) return open(request)
  const { id, name, job, gentle } = request
  if (cancelled.delete(id)) return
  type Result = { audio: Pcm | Sum; file?: ArrayBuffer }
  const act = jobs[name as keyof Jobs] as (job: unknown, pace: Pace) => Promise<Result>
  try {
    const result = await act(job, pacer(id, gentle))
    const { audio, file } = result
    const transfer = file ? [file] : audio.flat().map(({ buffer }) => buffer)
    self.postMessage({ id, result, kept: [...shelf.keys()] } satisfies Reply, { transfer })
  } catch (error) {
    if (!(error instanceof Cancelled)) throw error
  }
}

let queue = Promise.resolve()
self.onmessage = ({ data }: MessageEvent<Request>) => {
  if ("cancel" in data) cancelled.add(data.cancel)
  else
    queue = queue
      .then(() => run(data))
      // Only an uncaught exception, not a rejection, reaches worker.onerror.
      .catch((error) => {
        setTimeout(() => {
          throw error
        })
      })
}
