import { laidOut, restSpans, restText } from "../music/bars.ts"
import type { Section } from "../music/section.ts"
import { loopBeats, setTrack, type Instrument, type Song, type Take } from "../music/session.ts"
import { bufferOf, channelsOf, encodeWav } from "./encoding.ts"
import { finish, keyRate, presenceKey } from "./polish.ts"
import type { Part } from "./tuning.ts"
import type { VocalJob } from "./vocal.worker.ts"

// The voice, where the backing leaves room for it, and its level in the mix.
export type Voice = { audio: AudioBuffer; key: AudioBuffer; level: number }
const cache = new WeakMap<Take, Map<string, Promise<Voice>>>()

// Everything in the song that changes the rendered voice. The recording as it
// is follows only the tempo, all the others are tuned to the chords.
export function voiceKey(song: Song) {
  const sound = song.tracks.vocal.instrument
  return [sound, song.bpm, ...(sound === "original" ? [] : song.progression)].join(" ")
}

export function prepareVocal(take: Take, song: Song, rate = take.sampleRate): Promise<Voice> {
  let voices = cache.get(take)
  if (!voices) {
    voices = new Map()
    cache.set(take, voices)
  }
  const key = voiceKey(song) + " " + rate
  const previous = voices.get(key)
  if (previous) return previous
  const voice =
    rate === take.sampleRate
      ? renderTake(take, song)
      : prepareVocal(take, song).then((voice) => resample(voice, rate))
  // Four minutes of voice weigh a hundred megabytes in each version.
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
  return {
    audio: bufferOf(channels, sampleRate),
    key: bufferOf([Float32Array.from(presenceKey(channels, sampleRate))], keyRate),
    level: loudness[sound] ?? 0.86,
  }
}

// The finished sounds share one loudness and sit in front of the backing. An
// original take keeps whatever level it was recorded at.
const loudness: Partial<Record<Instrument, number>> = { original: 0.68, bright: 0.74 }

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

// The decoder of the browser converts the rate with care and away from the page,
// while its players would only draw lines between the samples.
async function resample(voice: Voice, rate: number): Promise<Voice> {
  const decoder = new OfflineAudioContext(1, 1, rate)
  const file = encodeWav(channelsOf(voice.audio), voice.audio.sampleRate, 32)
  return { ...voice, audio: await decoder.decodeAudioData(file) }
}

// One lap of the voice and of its key as they enter the desk: always as long as
// the loop, in stereo and at the level of the voice. Takes of another length
// are cut, or start again until the loop is over. The bars where the voice rests
// are silent.
export type VoiceLap = { audio: AudioBuffer; key: AudioBuffer }
const laps = new WeakMap<Voice, VoiceLap & { rests: string }>()
export function loopVoice(voice: Voice, song: Song, lap: number): VoiceLap {
  const rests = restText(song, "vocal")
  const known = laps.get(voice)
  if (known?.audio.length === lap && known.rests === rests) return known
  const { sampleRate: rate, length } = voice.audio
  const ramp = Math.round(0.004 * rate)
  const beat = lap / loopBeats(song)
  const silent = restSpans(song, "vocal").map((span) => span.map((at) => Math.round(at * beat)))
  function tile(sample: (frame: number) => number) {
    const target = new Float32Array(lap)
    for (let start = 0; start < lap; start += length) {
      const count = Math.min(length, lap - start)
      for (let i = 0; i < count; i++)
        target[start + i] = sample(i) * Math.min(1, i / ramp, (count - 1 - i) / ramp)
    }
    for (const [from, to] of silent) {
      target.fill(0, from, to)
      for (let i = 0; i < ramp; i++) {
        if (from) target[from - 1 - i] *= i / ramp
        if (to < lap) target[to + i] *= i / ramp
      }
    }
    return target
  }
  const channels = channelsOf(voice.audio)
  // One microphone feeds both sides with half of its power each.
  const level = voice.level * (channels.length === 1 ? Math.SQRT1_2 : 1)
  const [room] = channelsOf(voice.key)
  const last = room.length - 1
  const sides = [channels[0], channels.at(-1)!].map((samples) => tile((i) => samples[i] * level))
  const follow = tile((i) => {
    const at = Math.min(last, (i * keyRate) / rate)
    const before = Math.floor(at)
    return room[before] + (at - before) * (room[Math.min(last, before + 1)] - room[before])
  })
  const made = { audio: bufferOf(sides, rate), key: bufferOf([follow], rate), rests }
  laps.set(voice, made)
  return made
}
// A section of it, that goes round by itself.
export function lapOf({ audio, key }: VoiceLap, from: number, length: number): VoiceLap {
  const { sampleRate: rate } = audio
  const ramp = Math.round(0.004 * rate)
  const cut = (buffer: AudioBuffer) =>
    bufferOf(
      channelsOf(buffer).map((samples) => {
        const part = new Float32Array(length)
        part.set(samples.subarray(from, from + length))
        for (let i = 0; i < ramp; i++) {
          part[i] *= i / ramp
          part[length - 1 - i] *= i / ramp
        }
        return part
      }),
      rate,
    )
  return { audio: cut(audio), key: cut(key) }
}

// The recorded voice of the song, with what has just been sung in a section of it.
export async function punchIn(
  old: Take | undefined,
  song: Song,
  sung: Take,
  { from }: Section,
): Promise<Take> {
  const { sampleRate, bpm } = sung
  const beats = loopBeats(song)
  const place = (beat: number) => Math.round((beat * 60 * sampleRate) / bpm)
  const ramp = Math.round(sampleRate / 100)
  let samples = new Float32Array(place(beats))
  if (old) {
    // At the tempo and the rate of what has been sung, as it is heard.
    const bare = setTrack({ ...song, bpm }, "vocal", { instrument: "original" })
    const { audio } = await prepareVocal(old, bare, sampleRate)
    samples = laidOut(audio.getChannelData(0), samples.length, ramp)
  }
  const start = place(from)
  const count = Math.min(sung.samples.length, samples.length - start)
  for (let i = 0; i < count; i++) {
    const share = Math.min(1, i / ramp, (count - 1 - i) / ramp)
    samples[start + i] += (sung.samples[i] - samples[start + i]) * share
  }
  return { samples, sampleRate, bpm, beats }
}
