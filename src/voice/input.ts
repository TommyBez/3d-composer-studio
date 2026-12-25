import { clamp } from "../music/theory.ts"
import { receiver, type Block, type Cleaned } from "./cleaning.ts"
import { blockSize } from "./echo.ts"

// `level` is how loud a voice may be in it, and `masking` the level under which
// the speakers may explain the sound. All but the time may be corrected for a
// moment, when the music in the last chunks is recognised.
// `corrected` marks the chunk that arrived when the samples were. The level
// alone may also drop without notice, so it is read again at every chunk.
export type Chunk = {
  at: number
  samples: Float32Array
  level?: number
  masking?: number
  corrected?: boolean
}
const captureReady = new WeakMap<AudioContext, Promise<void>>()
// It remembers the room, so it stays for the next time.
let cleaner: Worker | undefined

// A Bluetooth headset that also records drops its playback to call quality.
// Prefer the computer's own microphone, or any other real one, and leave the
// headset to the music.
const wireless = /bluetooth|airpods|hands-?free|buds|\b(wh|wf)-\w/i
const wired = /built-?in|macbook|imac|internal|integrat|incorporat/i
// Inputs that carry another device or the computer itself, not a voice.
const unlikely =
  /virtual|blackhole|loopback|soundflower|vb-audio|cable|background music|steam|teams|zoom|iphone|\bmix\b|missaggio|\bline(a|in)?\b|digital audio|s\/?pdif|hdmi/i
const microphone = /\bmi(c\b|[ck]r[oó](ph|f))/i
// Windows lists the devices it has chosen a second time under these names.
const aliases = ["default", "communications"]
export function musicalInput(devices: MediaDeviceInfo[]) {
  const inputs = devices.filter((d) => d.kind === "audioinput")
  const chosen = inputs.find((d) => d.deviceId === "default") ?? inputs[0]
  if (!chosen || !wireless.test(chosen.label)) return
  const real = inputs.filter(
    ({ label, deviceId }) =>
      label && !aliases.includes(deviceId) && !wireless.test(label) && !unlikely.test(label),
  )
  const best = [wired, microphone, /./].map((kind) => real.find((d) => kind.test(d.label)))
  return best.find(Boolean)?.deviceId
}

// No processing by the browser. Any of it may switch the whole system to the
// sound of a call, muffling the music that is playing.
function openInput(deviceId?: string) {
  return navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 1,
      ...(deviceId && { deviceId: { exact: deviceId } }),
    },
  })
}
const listInputs = async () => (await navigator.mediaDevices.enumerateDevices?.().catch(() => [])) ?? []

async function openMusicalInput() {
  // Device names are only visible once the microphone has been allowed.
  const known = musicalInput(await listInputs())
  const stream = await openInput(known).catch((error) => {
    if (!known) throw error
    return openInput()
  })
  if (known) return stream
  const better = musicalInput(await listInputs())
  if (!better || stream.getTracks().some((t) => t.getSettings().deviceId === better)) return stream
  stream.getTracks().forEach((track) => track.stop())
  return openInput(better).catch(() => openInput())
}

export async function connectMic(
  ctx: AudioContext,
  // Everything the studio is playing, to be removed from the microphone.
  playing: AudioNode | undefined,
  onChunk: (chunk: Chunk) => void,
  onDisconnect: () => void,
) {
  if (!navigator.mediaDevices?.getUserMedia || !ctx.audioWorklet)
    throw new Error("To use the microphone, open the studio on localhost or HTTPS.")
  let ready = captureReady.get(ctx)
  if (!ready) {
    ready = ctx.audioWorklet.addModule("/capture.js")
    captureReady.set(ctx, ready)
  }
  await ready
  const stream = await openMusicalInput()
  try {
    const source = ctx.createMediaStreamSource(stream)
    const capture = new AudioWorkletNode(ctx, "studio-capture", {
      numberOfInputs: 2,
      channelCount: 2,
      channelCountMode: "explicit",
      processorOptions: { size: blockSize(ctx.sampleRate) },
    })
    const worker = (cleaner ??= new Worker(new URL("./echo.worker.ts", import.meta.url), {
      type: "module",
      name: "Microphone",
    }))
    worker.postMessage({ rate: ctx.sampleRate, device: stream.getTracks()[0]?.label ?? "" })
    const receive = receiver(onChunk)
    worker.onmessage = ({ data }: MessageEvent<Cleaned>) => receive(data)
    capture.port.onmessage = ({ data }: MessageEvent<Block>) => {
      const { samples, left, right } = data
      worker.postMessage(
        data,
        [samples, left, right].flatMap((x) => (x ? [x.buffer] : [])),
      )
    }
    capture.onprocessorerror = onDisconnect
    source.connect(capture).connect(ctx.destination)
    playing?.connect(capture, 0, 1)
    for (const track of stream.getTracks()) track.addEventListener("ended", onDisconnect)
    return () => {
      for (const track of stream.getTracks()) {
        track.removeEventListener("ended", onDisconnect)
        track.stop()
      }
      capture.port.onmessage = null
      worker.onmessage = null
      capture.port.postMessage("stop")
      capture.port.close()
      source.disconnect()
      playing?.disconnect(capture)
      capture.disconnect()
    }
  } catch (e) {
    stream.getTracks().forEach((track) => track.stop())
    throw e
  }
}

export function intensity(samples: Float32Array) {
  let sum = 0
  for (const x of samples) sum += x * x
  return Math.sqrt(sum / samples.length)
}

export function captureWindow(chunks: Chunk[], rate: number, start: number, duration: number) {
  const pcm = new Float32Array(Math.round(duration * rate))
  for (const chunk of chunks) {
    const position = Math.round((chunk.at - start) * rate)
    const first = Math.max(0, -position)
    const last = Math.min(chunk.samples.length, pcm.length - position)
    if (last > first) pcm.set(chunk.samples.subarray(first, last), position + first)
  }
  return pcm
}

export function prepareRecording(samples: Float32Array, rate: number) {
  let peak = 0
  for (const value of samples) peak = Math.max(peak, Math.abs(value))
  if (peak < 0.004 || intensity(samples) < 0.00065)
    throw new Error("No voice detected. Move closer to the microphone and try again.")
  const scale = Math.min(24, 0.81 / peak)
  const fade = Math.round(rate * 0.009)
  return samples.map((x, i) => x * scale * Math.min(1, i / fade, (samples.length - i - 1) / fade))
}

// Commit after this much silence. The first part of it is enough to ask for
// the words, which are discarded if the voice resumes.
const phraseEnd = 0.6
const likelyEnd = 0.3

// Retain the onset of a consonant before the noise gate opens. Adapt only
// to the ambient floor, never to the user's ongoing phrase.
export class SpeechGate {
  private before: Chunk[] = []
  private phrase: Chunk[] = []
  private floor = 0.0025
  private firstSound = 0
  lastSound = 0
  // Seconds of sound in the phrase.
  private sound = 0
  private hot = 0
  private rate: number

  // Long enough to be a voice rather than a knock.
  get voiced() {
    return this.phrase.length > 0 && this.sound > 0.1
  }
  // A short silence, probably the end of the phrase but not yet confirmed.
  get pausing() {
    const last = this.phrase.at(-1)
    return !!last && this.voiced && last.at - this.lastSound > likelyEnd
  }

  constructor(rate: number) {
    this.rate = rate
  }

  private threshold({ masking = 0 }: Chunk) {
    return Math.max(0.005, Math.min(0.045, this.floor * 3.1), masking)
  }

  push(chunk: Chunk) {
    const level = (chunk.level ??= intensity(chunk.samples))
    if (!this.phrase.length) {
      this.before.push(chunk)
      while (this.before.length > 1 && chunk.at - this.before[0].at > 0.29) this.before.shift()
      if (level >= this.threshold(chunk)) this.hot++
      else {
        this.hot = 0
        this.floor = 0.96 * this.floor + 0.04 * level
      }
      if (this.hot < 2) return
      this.phrase = this.before
      this.before = []
      this.firstSound = chunk.at
    } else this.phrase.push(chunk)
    // Judged anew each time: the first moments of music may have been
    // recognised, and taken away, after they were mistaken for a voice.
    const { phrase, firstSound } = this
    const loud = phrase.filter(
      (c) => c.at >= firstSound && c.level! > Math.max(this.threshold(c) * 0.62, c.masking ?? 0),
    )
    this.lastSound = loud.at(-1)?.at ?? firstSound
    this.sound = loud.reduce((sum, c) => sum + c.samples.length / this.rate, 0)
    if (chunk.at - this.lastSound > phraseEnd || chunk.at - firstSound > 14) return this.flush()
  }

  // The phrase so far, with the silence between its sounds.
  heard() {
    const start = this.phrase[0].at
    const last = this.phrase.at(-1)!
    return captureWindow(this.phrase, this.rate, start, last.at - start + last.samples.length / this.rate)
  }

  flush() {
    const phrase = this.voiced ? this.heard() : undefined
    this.reset()
    return phrase
  }

  reset() {
    this.phrase = []
    this.before = []
    this.hot = 0
  }
}

export function resampleSpeech(samples: Float32Array, rate: number) {
  const ratio = rate / 16000
  const pcm = new Int16Array(Math.floor(samples.length / ratio))
  for (let i = 0; i < pcm.length; i++) {
    const first = Math.floor(i * ratio),
      last = Math.floor((i + 1) * ratio)
    let sum = 0
    for (let j = first; j < last; j++) sum += samples[j]
    pcm[i] = Math.round(32767 * clamp(sum / (last - first), -1, 1))
  }
  return pcm
}
