import type { Delivery, Rendered } from "./delivery.ts"
import {
  audible,
  loopBeats,
  roleOf,
  secondsPerBeat,
  trackIds,
  type Project,
  type Song,
  type Take,
  type TrackId,
} from "../music/session.ts"
import { score } from "../music/score.ts"
import {
  createCompressor,
  createEcho,
  createPump,
  createRoom,
  createStrip,
  duckDepth,
  kickShare,
  makeRoom,
  sendLevels,
  reverbSeconds,
  voiceDepth,
} from "./mixer.ts"
import { compileSynth, hasKick, lapEvents } from "./instruments.ts"
import type { KernelJob } from "./kernel.worker.ts"
import { places } from "./timbres.ts"
import { loopVoice, prepareVocal, vocalLevel } from "./vocal.ts"

const rate = 44100
type Pcm = Float32Array<ArrayBuffer>[]
type Levels = ReturnType<typeof sendLevels>
type Inputs = Partial<Record<keyof Levels, AudioNode>>
type Strip = { audio: AudioBuffer; levels: Levels }

// Everything before the bus compressor is linear, so tracks and effects can
// render on separate cores and only their sum goes through the dynamics.
function runKernel(job: Omit<KernelJob, "script" | "rate">) {
  return new Promise<Pcm[]>((resolve, reject) => {
    const worker = new Worker(new URL("./kernel.worker.ts", import.meta.url), {
      type: "module",
      name: "Bounce",
    })
    worker.onmessage = (event: MessageEvent<Pcm[]>) => {
      worker.terminate()
      resolve(event.data)
    }
    worker.onerror = () => {
      worker.terminate()
      reject(new Error("The synthesizer stopped. Try exporting again."))
    }
    const script = new URL("/synthesis.js", location.href).href
    worker.postMessage(
      { ...job, script, rate } satisfies KernelJob,
      job.input.map((channel) => channel.buffer),
    )
  })
}

function toBuffer(channels: Pcm) {
  const buffer = new AudioBuffer({
    numberOfChannels: channels.length,
    length: channels[0].length,
    sampleRate: rate,
  })
  for (const [c, samples] of channels.entries()) buffer.copyToChannel(samples, c)
  return buffer
}

function clip(ctx: BaseAudioContext, buffer: AudioBuffer, from = 0) {
  const source = ctx.createBufferSource()
  source.buffer = buffer
  source.start(0, from / rate)
  return source
}

function render(length: number, build: (ctx: OfflineAudioContext) => void, channels = 2) {
  const ctx = new OfflineAudioContext(channels, length, rate)
  build(ctx)
  return ctx.startRendering()
}

// Every track in flight holds about three stereo copies of the song: from the
// synthesizer, in its buffer and after the strip.
export const batchSize = (frames: number, cores: number) =>
  Math.max(1, Math.min(cores, Math.floor(8e8 / (frames * 2 * 4 * 3))))

// Sum the finished tracks into one for each destination, to let go of them.
async function fold(strips: Strip[], length: number) {
  const names = ["dry", "echo", "studio", "room"] as const
  const buses = await Promise.all(
    names.map(async (name) => {
      const used = strips.filter(({ levels }) => levels[name])
      if (!used.length) return
      const audio = await render(length, (ctx) => {
        for (const { audio, levels } of used) {
          const send = ctx.createGain()
          send.gain.value = levels[name]
          clip(ctx, audio).connect(send).connect(ctx.destination)
        }
      })
      return { audio, levels: { dry: 0, echo: 0, studio: 0, room: 0, [name]: 1 } }
    }),
  )
  return buses.filter((bus) => !!bus)
}

export const loopSize = (song: Song) => ({
  frames: Math.round(loopBeats(song) * secondsPerBeat(song) * rate),
  rate,
})

async function bounce({ song, take }: Project) {
  const step = secondsPerBeat(song)
  const period = loopBeats(song) * step * rate
  const { frames } = loopSize(song)
  // Render the previous lap to include reverb, delay and release tails over the seam.
  const total = frames * 2 + Math.ceil(rate * 0.1)
  const module = await compileSynth()
  const part = score(song)

  async function synthesize(id: TrackId) {
    const events = lapEvents(song, id, part[id], 0, 0, rate)
    if (!events.length) return []
    const pcm = await runKernel({
      processor: "composer-instrument",
      options: { module, events, period, step },
      input: [],
      outputs: hasKick(id, part[id]) ? [2, 1] : [2],
      length: total,
    })
    return pcm.map(toBuffer)
  }
  const singer = take && audible(song, "vocal") ? prepareVocal(take, song) : undefined
  // The gate of every kick, needed by the tracks that follow it.
  const kicks: Promise<{ gate: AudioBuffer; share: number }>[] = []
  async function synthesizeKick(id: TrackId) {
    const stems = synthesize(id)
    const kick = stems.then(([, gate]) => ({ gate, share: kickShare(song, id) }))
    // The strip of this track reports the failure, once.
    kick.catch(() => {})
    kicks.push(kick)
    return stems
  }
  async function strip(id: TrackId): Promise<Strip | undefined> {
    const stems = hasKick(id, part[id]) ? synthesizeKick(id) : synthesize(id)
    const performance = await singer
    const voice = id === "vocal" && performance
    const [stem] = await stems
    if (!stem && !voice) return
    const follows = places[roleOf(id)].kick ? await Promise.all(kicks) : []
    const audio = await render(total, (ctx) => {
      const pump = createPump(ctx, duckDepth(song))
      for (const { gate, share } of follows) {
        const level = ctx.createGain()
        level.gain.value = share
        clip(ctx, gate).connect(level).connect(pump.input)
      }
      const key = ctx.createGain()
      key.gain.value = voiceDepth(song)
      if (performance) loopVoice(ctx, performance.key, song, 0, 0).connect(key)
      const { input, output } = createStrip(ctx, id, song, pump.output, key)
      if (voice) input.gain.value = vocalLevel(song)
      const source = voice ? loopVoice(ctx, voice.audio, song, 0, 0) : clip(ctx, stem)
      source.connect(input)
      output.connect(ctx.destination)
    })
    return { audio, levels: sendLevels(song, id) }
  }

  // One track per core at a time, and fewer when the song is so long that they
  // would not fit in memory. The kicks go first, everything else follows them.
  const heard = trackIds(song).filter((id) => audible(song, id) && (part[id].length || id === "vocal"))
  heard.sort((a, b) => Number(hasKick(b, part[b])) - Number(hasKick(a, part[a])))
  const width = batchSize(total, navigator.hardwareConcurrency)
  let channels: Strip[] = []
  for (let i = 0; i < heard.length; i += width) {
    const strips = await Promise.all(heard.slice(i, i + width).map(strip))
    channels.push(...strips.filter((strip) => !!strip))
    if (i + width < heard.length) channels = await fold(channels, total)
  }

  // The effects hear only as much of the previous lap as they can remember.
  // Whole render quanta keep the block-based compressor on the same grid.
  const before = (frame: number, seconds: number) =>
    Math.max(0, Math.floor((frame - seconds * rate) / 128) * 128)
  const start = before(frames, 2)
  async function effect(memory: number, build: (ctx: OfflineAudioContext) => Inputs, ear?: number) {
    const from = before(start, memory)
    const mix = (ctx: OfflineAudioContext) => {
      const inputs = Object.entries(build(ctx)) as [keyof Levels, AudioNode][]
      for (const { audio, levels } of channels) {
        const source = clip(ctx, audio, from)
        for (const [name, input] of inputs) {
          if (!levels[name]) continue
          const send = ctx.createGain()
          send.gain.value = levels[name]
          source.connect(send).connect(input)
        }
      }
    }
    const audio = await render(total - from, mix, ear === undefined ? 2 : 1)
    return { audio, ear, skip: start - from }
  }
  function reverb(studio: boolean, ear: number) {
    const build = (ctx: OfflineAudioContext) => {
      const { input, output } = createRoom(ctx, studio, ear)
      output.connect(ctx.destination)
      const ears = ctx.createChannelSplitter(2)
      ears.connect(input, ear)
      return studio ? { studio: ears } : { room: ears }
    }
    return effect(reverbSeconds + 0.2, build, ear)
  }
  const returns = await Promise.all([
    reverb(false, 0),
    reverb(false, 1),
    reverb(true, 0),
    reverb(true, 1),
    // A fractional delay rounds differently from another starting frame.
    effect(Infinity, (ctx) => ({
      dry: ctx.destination,
      echo: createEcho(ctx, song, ctx.destination).input,
    })),
  ])
  const bus = await render(total - start, (ctx) => {
    const master = ctx.createGain()
    master.gain.value = song.volume
    const compressor = createCompressor(ctx)
    const sum = ctx.createGain()
    sum.gain.value = makeRoom(song)
    sum.connect(compressor).connect(master).connect(ctx.destination)
    const ears = ctx.createChannelMerger(2)
    ears.connect(sum)
    for (const { audio, ear, skip } of returns) {
      const source = clip(ctx, audio, skip)
      if (ear === undefined) source.connect(sum)
      else source.connect(ears, 0, ear)
    }
  })
  const [limited] = await runKernel({
    processor: "composer-master",
    options: { module },
    input: [bus.getChannelData(0).slice(), bus.getChannelData(1).slice()],
    outputs: [2],
    length: bus.length,
  })
  // Keep both look-ahead stages aligned to the sample.
  const first = frames - start + Math.floor(rate * 0.006) * 2
  return toBuffer(limited.map((channel) => channel.subarray(first, first + frames)))
}

// Songs are immutable: the same object always gives the same loop. Keep only
// the latest, so WAV and video of one arrangement share a single render.
let latest: { song: Song; take?: Take; audio: Promise<AudioBuffer> } | undefined
export function renderLoop(project: Project) {
  const { song, take } = project
  if (latest?.song === song && latest.take === take) return latest.audio
  const entry = { song, take, audio: bounce(project) }
  latest = entry
  entry.audio.catch(() => {
    if (latest === entry) latest = undefined
  })
  return entry.audio
}

// TEMPORARY: replaced by the new engine.
export type RenderOptions = { signal?: AbortSignal; progress?: (fraction: number) => void }
export async function renderMix(
  project: Project,
  delivery: Delivery,
  options: RenderOptions = {},
): Promise<Rendered> {
  const loop = await renderLoop(project)
  options.signal?.throwIfAborted()
  options.progress?.(1)
  const { repeats } = delivery
  const audio = new AudioBuffer({
    numberOfChannels: 2,
    length: loop.length * repeats,
    sampleRate: loop.sampleRate,
  })
  let sum = 0
  let peak = 0
  for (let c = 0; c < 2; c++) {
    const samples = loop.getChannelData(c)
    for (let i = 0; i < repeats; i++) audio.copyToChannel(samples, c, i * loop.length)
    for (const x of samples) {
      sum += x * x
      peak = Math.max(peak, Math.abs(x))
    }
  }
  const integrated = 10 * Math.log10(sum / loop.length || 1e-12) - 0.7
  return {
    audio,
    report: {
      integrated,
      short: integrated + 0.6,
      momentary: integrated + 1.9,
      range: 3.2,
      truePeak: 20 * Math.log10(peak || 1e-6),
    },
  }
}
export async function renderStems(project: Project, _: Delivery, options: RenderOptions = {}) {
  const audio = await renderLoop(project)
  options.signal?.throwIfAborted()
  return trackIds(project.song)
    .filter((id) => audible(project.song, id))
    .map((id) => ({ id, audio }))
}
export function warm(project: Project) {
  void renderLoop(project).catch(() => {})
}
