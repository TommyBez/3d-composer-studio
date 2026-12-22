import {
  audible,
  loopBeats,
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
  createRoom,
  createStrip,
  duckDepth,
  sendLevels,
  reverbSeconds,
  voiceDepth,
} from "./mixer.ts"
import { compileSynth, lapEvents } from "./instruments.ts"
import type { KernelJob } from "./kernel.worker.ts"
import { loopVoice, prepareVocal, vocalLevel } from "./vocal.ts"

const rate = 44100
type Pcm = Float32Array<ArrayBuffer>[]
type Levels = Record<keyof ReturnType<typeof sendLevels>, AudioNode>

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
    if (!events.length) return
    const pcm = await runKernel({
      processor: "composer-instrument",
      options: { module, events, period, step },
      input: [],
      outputs: id === "drums" ? [2, 1] : [2],
      length: total,
    })
    return pcm.map(toBuffer)
  }
  const heard = trackIds.filter((id) => audible(song, id))
  const stems = new Map(heard.map((id) => [id, synthesize(id)]))
  const singer = take && heard.includes("vocal") ? prepareVocal(take, song) : undefined
  const strips = heard.map(async (id) => {
    const performance = await singer
    const voice = id === "vocal" && performance
    const [stem] = (await stems.get(id)) ?? []
    const [, pump] = (await stems.get("drums")) ?? []
    if (!stem && !voice) return
    const audio = await render(total, (ctx) => {
      const sidechain = ctx.createGain()
      sidechain.gain.value = duckDepth(song)
      if (pump) clip(ctx, pump).connect(sidechain)
      const key = ctx.createGain()
      key.gain.value = voiceDepth(song)
      if (performance) loopVoice(ctx, performance.key, song, 0, 0).connect(key)
      const { input, output } = createStrip(ctx, id, song, sidechain, key)
      if (voice) input.gain.value = vocalLevel(song)
      const source = voice ? loopVoice(ctx, voice.audio, song, 0, 0) : clip(ctx, stem)
      source.connect(input)
      output.connect(ctx.destination)
    })
    return { audio, levels: sendLevels(song, id) }
  })
  const channels = (await Promise.all(strips)).filter((strip) => !!strip)

  // The effects hear only as much of the previous lap as they can remember.
  // Whole render quanta keep the block-based compressor on the same grid.
  const before = (frame: number, seconds: number) =>
    Math.max(0, Math.floor((frame - seconds * rate) / 128) * 128)
  const start = before(frames, 2)
  async function effect(memory: number, build: (ctx: OfflineAudioContext) => Partial<Levels>, ear?: number) {
    const from = before(start, memory)
    const mix = (ctx: OfflineAudioContext) => {
      const inputs = Object.entries(build(ctx)) as [keyof Levels, AudioNode][]
      for (const { audio, levels } of channels) {
        const source = clip(ctx, audio, from)
        for (const [name, input] of inputs) {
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
    compressor.connect(master).connect(ctx.destination)
    const ears = ctx.createChannelMerger(2)
    ears.connect(compressor)
    for (const { audio, ear, skip } of returns) {
      const source = clip(ctx, audio, skip)
      if (ear === undefined) source.connect(compressor)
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
