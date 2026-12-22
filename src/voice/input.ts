import { clamp } from "../music/theory.ts"

export type Chunk = { at: number; samples: Float32Array }
const captureReady = new WeakMap<AudioContext, Promise<void>>()

export async function connectMic(
  ctx: AudioContext,
  onChunk: (data: Chunk) => void,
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
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 1,
    },
  })
  try {
    const source = ctx.createMediaStreamSource(stream)
    const capture = new AudioWorkletNode(ctx, "studio-capture", {
      channelCount: 1,
      channelCountMode: "explicit",
    })
    capture.port.onmessage = (event) => onChunk(event.data)
    capture.onprocessorerror = onDisconnect
    source.connect(capture).connect(ctx.destination)
    for (const track of stream.getTracks()) track.addEventListener("ended", onDisconnect)
    return () => {
      for (const track of stream.getTracks()) {
        track.removeEventListener("ended", onDisconnect)
        track.stop()
      }
      capture.port.onmessage = null
      capture.port.postMessage("stop")
      capture.port.close()
      source.disconnect()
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
  lastSound = 0
  private firstSound = 0
  private hot = 0
  private rate: number

  // Long enough to be a voice rather than a knock.
  get voiced() {
    return this.phrase.length > 0 && this.lastSound - this.firstSound >= 0.12
  }
  // A short silence, probably the end of the phrase but not yet confirmed.
  get pausing() {
    const last = this.phrase.at(-1)
    return !!last && this.voiced && last.at - this.lastSound > likelyEnd
  }

  constructor(rate: number) {
    this.rate = rate
  }

  push(chunk: Chunk, rms: number) {
    const threshold = Math.max(0.005, Math.min(0.045, this.floor * 3.1))
    if (!this.phrase.length) {
      this.before.push(chunk)
      while (this.before.length > 1 && chunk.at - this.before[0].at > 0.29) this.before.shift()
      if (rms >= threshold) this.hot++
      else {
        this.hot = 0
        this.floor = 0.96 * this.floor + 0.04 * rms
      }
      if (this.hot < 2) return
      this.phrase = this.before
      this.before = []
      this.lastSound = this.firstSound = chunk.at
      return
    }
    this.phrase.push(chunk)
    if (rms > threshold * 0.62) this.lastSound = chunk.at
    if (chunk.at - this.lastSound > phraseEnd || chunk.at - this.firstSound > 14) return this.flush()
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
