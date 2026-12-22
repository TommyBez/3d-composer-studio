import { loopBeats, secondsPerBeat, type Instrument, type Song, type Take } from "../music/session.ts"
import { mod } from "../music/theory.ts"

const cache = new WeakMap<Take, Map<string, Promise<AudioBuffer>>>()

export function prepareVocal(take: Take, sound: Instrument, bpm: number) {
  let buffers = cache.get(take)
  if (!buffers) {
    buffers = new Map()
    cache.set(take, buffers)
  }
  const key = sound + "@" + bpm
  const previous = buffers.get(key)
  if (previous) return previous
  const buffer = renderTake(take, sound, bpm)
  if (buffers.size >= 4) buffers.delete(buffers.keys().next().value!)
  buffers.set(key, buffer)
  buffer.catch(() => buffers.delete(key))
  return buffer
}

// Bake once, away from the real-time graph. This way live playback, repeated
// loops and offline bounces use identical audio and have no worklet latency.
async function renderTake(take: Take, sound: Instrument, bpm: number) {
  const { sampleRate, samples } = take
  const length = Math.round(((take.beats * 60) / bpm) * sampleRate)
  if (sound === "natural" && bpm === take.bpm) {
    const buffer = new AudioBuffer({ numberOfChannels: 1, length, sampleRate })
    buffer.getChannelData(0).set(samples.subarray(0, length))
    return buffer
  }

  const { default: create } = await import("signalsmith-stretch")
  const pre = Math.floor(sampleRate * 0.24)
  const offline = new OfflineAudioContext(2, length + pre, sampleRate)
  const bright = sound === "bright"
  const output = offline.createBiquadFilter()
  output.type = "highpass"
  output.frequency.value = bright ? 212 : 35
  output.Q.value = -3
  output.connect(offline.destination)
  // Create different performances for the two sides. Panning one copy twice
  // would only change its level. Small independent offsets preserve the beat.
  const layers =
    sound === "choir"
      ? [
          [0, 0, 0.7, 0, 0],
          [12.1, 3, 0.39, -0.74, 0.021],
          [-12.11, -2, 0.34, 0.74, 0.032],
        ]
      : bright
        ? [
            [12, 2.8, 0.89, 0, 0],
            [11.86, 2.35, 0.39, -0.94, 0.026],
            [12.14, 3.65, 0.36, 0.94, 0.042],
          ]
        : sound === "deep"
          ? [[-12, -3, 0.96, 0, 0]]
          : [[0, 0, 1, 0, 0]]
  const worklets = []
  for (const [semitones, formants, volume, pan, offset] of layers) {
    const node = await create(offline, { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] })
    worklets.push(node)
    // Short, overlapping windows keep rapidly changing syllables intelligible.
    if (bright) await node.configure({ blockMs: 69, intervalMs: 9 })
    const amp = offline.createGain()
    amp.gain.value = volume
    const panner = offline.createStereoPanner()
    panner.pan.value = pan
    if (bright) {
      const body = offline.createBiquadFilter()
      body.type = "lowpass"
      body.frequency.value = 3440
      body.Q.value = -3
      node.connect(body).connect(amp)
    } else node.connect(amp)
    amp.connect(panner).connect(output)
    await node.addBuffers([samples])
    await node.schedule({
      active: true,
      output: pre / sampleRate + offset,
      input: 0,
      rate: bpm / take.bpm,
      semitones,
      formantSemitones: formants,
      formantCompensation: true,
      formantBaseHz: bright ? 130 : 0,
      tonalityHz: bright ? 2600 : 8000,
    })
  }
  // Keep the high-frequency breath and consonants in their original band.
  if (bright) {
    const source = offline.createBufferSource()
    const buffer = offline.createBuffer(1, samples.length, sampleRate)
    buffer.getChannelData(0).set(samples)
    source.buffer = buffer
    source.playbackRate.value = bpm / take.bpm
    const breath = offline.createBiquadFilter()
    breath.type = "highpass"
    breath.frequency.value = 3200
    breath.Q.value = -3
    const volume = offline.createGain()
    volume.gain.value = 0.26
    source.connect(breath).connect(volume).connect(output)
    source.start(pre / sampleRate)
  }
  const rendered = await offline.startRendering()
  for (const node of worklets) {
    node.disconnect()
    node.port.close()
  }
  const buffer = new AudioBuffer({ numberOfChannels: 2, length, sampleRate })
  let peak = 0
  for (let c = 0; c < 2; c++) {
    const data = buffer.getChannelData(c)
    data.set(rendered.getChannelData(c).subarray(pre))
    for (let i = 0; i < length; i++) peak = Math.max(peak, Math.abs(data[i]))
  }
  if (!Number.isFinite(peak) || peak < 0.00001)
    throw new Error("Non riesco a elaborare la voce. Prova la versione originale.")
  for (let c = 0; c < 2; c++) {
    const data = buffer.getChannelData(c)
    for (let i = 0; i < length; i++)
      data[i] *= Math.min(1.7, 0.84 / peak) * Math.min(1, i / 96, (length - i) / 192)
  }
  return buffer
}

export const vocalLevel = (song: Song) => (song.tracks.vocal.instrument === "bright" ? 0.91 : 0.68)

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
