import { loopBeats, secondsPerBeat, type Instrument, type Song, type Take } from "../music/session.ts"
import { mod } from "../music/theory.ts"
import { finish, keyRate, presenceKey } from "./polish.ts"
import type { Part } from "./tuning.ts"
import type { VocalJob } from "./vocal.worker.ts"

// The voice, and where the backing leaves room for it.
export type Voice = { audio: AudioBuffer; key: AudioBuffer }
const cache = new WeakMap<Take, Map<string, Promise<Voice>>>()

// Everything in the song that changes the rendered voice. The recording as it
// is follows only the tempo, all the others are tuned to the chords.
export function voiceKey(song: Song) {
  const sound = song.tracks.vocal.instrument
  return [sound, song.bpm, ...(sound === "original" ? [] : song.progression)].join(" ")
}

export function prepareVocal(take: Take, song: Song) {
  let voices = cache.get(take)
  if (!voices) {
    voices = new Map()
    cache.set(take, voices)
  }
  const key = voiceKey(song)
  const previous = voices.get(key)
  if (previous) return previous
  const voice = renderTake(take, song)
  // A take of thirty-two bars weighs fifty megabytes in each version.
  const kept = take.beats > 32 ? 2 : 4
  if (voices.size >= kept) voices.delete(voices.keys().next().value!)
  voices.set(key, voice)
  voice.catch(() => voices.delete(key))
  return voice
}

const failure = "The voice could not be processed. Try the original version."

function produce(take: Take, { bpm, progression }: Song, layers: Layer[], polished: boolean) {
  return new Promise<Float32Array<ArrayBuffer>[]>((resolve, reject) => {
    const worker = new Worker(new URL("./vocal.worker.ts", import.meta.url), {
      type: "module",
      name: "Voice",
    })
    worker.onmessage = (event: MessageEvent<Float32Array<ArrayBuffer>[]>) => {
      worker.terminate()
      resolve(event.data)
    }
    worker.onerror = () => {
      worker.terminate()
      reject(new Error(failure))
    }
    // The project keeps its own samples for undo, saving and other sounds.
    const samples = take.samples.slice()
    const parts = layers.map(({ part }) => ({ ...part, stretch: take.bpm / bpm }))
    const job: VocalJob = {
      samples,
      rate: take.sampleRate,
      bpm: take.bpm,
      progression,
      parts,
      polished,
    }
    worker.postMessage(job, [samples.buffer])
  })
}

// One layer of the arrangement: what it sings, then its place in the mix.
type Layer = { part: Part; volume: number; pan: number }
const formant = (semitones: number) => 2 ** (semitones / 12)
const arrangements: Partial<Record<Instrument, Layer[]>> = {
  original: [{ part: { tuning: 0 }, volume: 1, pan: 0 }],
  // The lead stays in the center. Two quieter doubles, sung again rather than
  // copied, give it width and disappear in mono without coloring it.
  natural: [
    { part: {}, volume: 1, pan: 0 },
    { part: { looseness: 1, delay: 0.017, semitones: -0.07, seed: 1 }, volume: 0.17, pan: -0.85 },
    { part: { looseness: 1, delay: 0.024, semitones: 0.07, seed: 2 }, volume: 0.17, pan: 0.85 },
  ],
  bright: [
    { part: { semitones: 12, formant: formant(2.8) }, volume: 0.89, pan: 0 },
    {
      part: { looseness: 1, delay: 0.019, semitones: 11.93, formant: formant(2.35), seed: 1 },
      volume: 0.24,
      pan: -0.9,
    },
    {
      part: { looseness: 1, delay: 0.027, semitones: 12.07, formant: formant(3.4), seed: 2 },
      volume: 0.24,
      pan: 0.9,
    },
  ],
  deep: [
    { part: { semitones: -12, formant: formant(-3) }, volume: 0.96, pan: 0 },
    {
      part: { looseness: 1, delay: 0.018, semitones: -11.93, formant: formant(-2.4), seed: 1 },
      volume: 0.15,
      pan: -0.7,
    },
    {
      part: { looseness: 1, delay: 0.026, semitones: -12.07, formant: formant(-3.5), seed: 2 },
      volume: 0.15,
      pan: 0.7,
    },
  ],
  // Four singers around the lead, on the chord tones above and below it.
  choir: [
    { part: {}, volume: 0.8, pan: 0 },
    {
      part: { harmony: "above", looseness: 1.2, delay: 0.014, formant: 1.04, seed: 1 },
      volume: 0.42,
      pan: 0.6,
    },
    {
      part: { harmony: "below", looseness: 1.2, delay: 0.019, formant: 0.96, seed: 2 },
      volume: 0.46,
      pan: -0.6,
    },
    { part: { looseness: 1.4, delay: 0.026, formant: 0.93, seed: 3 }, volume: 0.32, pan: 0.95 },
    { part: { looseness: 1.4, delay: 0.022, formant: 1.08, seed: 4 }, volume: 0.32, pan: -0.95 },
  ],
}

// Bake once, away from the real-time graph. This way live playback, repeated
// loops and offline bounces use identical audio and have no worklet latency.
async function renderTake(take: Take, song: Song): Promise<Voice> {
  const { sampleRate } = take
  const { bpm } = song
  const sound = song.tracks.vocal.instrument
  const length = Math.round(((take.beats * 60) / bpm) * sampleRate)
  const layers = arrangements[sound]!
  let channels: Float32Array<ArrayBuffer>[]
  if (sound === "original") {
    const [voice] = bpm === take.bpm ? [take.samples] : await produce(take, song, layers, false)
    if (!voice.some((x) => Math.abs(x) > 0.00001)) throw new Error(failure)
    channels = [new Float32Array(length)]
    channels[0].set(voice.subarray(0, length))
  } else {
    channels = await mixdown(layers, await produce(take, song, layers, true), length, sampleRate)
    if (!finish(channels, sampleRate)) throw new Error(failure)
  }
  if (!channels.every((data) => data.every(Number.isFinite))) throw new Error(failure)
  const audio = new AudioBuffer({ numberOfChannels: channels.length, length, sampleRate })
  for (const [c, data] of channels.entries()) audio.copyToChannel(data, c)
  const room = presenceKey(channels, sampleRate)
  const key = new AudioBuffer({ length: room.length, sampleRate: keyRate })
  key.copyToChannel(room, 0)
  return { audio, key }
}

async function mixdown(layers: Layer[], voices: Float32Array[], length: number, sampleRate: number) {
  const offline = new OfflineAudioContext(2, length, sampleRate)
  for (const [i, { volume, pan }] of layers.entries()) {
    const source = offline.createBufferSource()
    source.buffer = offline.createBuffer(1, voices[i].length, sampleRate)
    source.buffer.getChannelData(0).set(voices[i])
    const amp = offline.createGain()
    amp.gain.value = volume
    const panner = offline.createStereoPanner()
    panner.pan.value = pan
    source.connect(amp).connect(panner)
    if (pan) {
      // Only the lead pronounces the "s". Five of them, never quite together,
      // would smear every consonant.
      const soft = offline.createBiquadFilter()
      soft.type = "lowpass"
      soft.frequency.value = 6500
      soft.Q.value = -3
      panner.connect(soft).connect(offline.destination)
    } else panner.connect(offline.destination)
    source.start()
  }
  const rendered = await offline.startRendering()
  return [0, 1].map((c) => rendered.getChannelData(c).slice())
}

// The finished sounds share one loudness and sit in front of the backing. An
// original take keeps whatever level it was recorded at.
const loudness: Partial<Record<Instrument, number>> = { original: 0.68, bright: 0.74 }
export const vocalLevel = (song: Song) => loudness[song.tracks.vocal.instrument] ?? 0.86

export function loopVoice(ctx: BaseAudioContext, voice: AudioBuffer, song: Song, from: number, at: number) {
  const size = loopBeats(song)
  const seconds = size * secondsPerBeat(song)
  const frames = Math.round(seconds * voice.sampleRate)
  // Adapt differing take and loop lengths without touching the actual take.
  const buffer = ctx.createBuffer(voice.numberOfChannels, frames, voice.sampleRate)
  const ramp = Math.round(0.004 * voice.sampleRate)
  for (let c = 0; c < voice.numberOfChannels; c++) {
    const source = voice.getChannelData(c)
    const target = buffer.getChannelData(c)
    for (let start = 0; start < frames; start += source.length) {
      const count = Math.min(source.length, frames - start)
      target.set(source.subarray(0, count), start)
      for (let j = 0; j < Math.min(ramp, count / 2); j++) {
        target[start + j] *= j / ramp
        target[start + count - j - 1] *= j / ramp
      }
    }
  }
  const clip = ctx.createBufferSource()
  clip.buffer = buffer
  clip.loop = true
  clip.playbackRate.value = buffer.duration / seconds
  clip.start(at, (mod(from, size) / size) * buffer.duration)
  return clip
}
