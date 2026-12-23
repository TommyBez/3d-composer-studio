import {
  audible,
  duckOf,
  loopBeats,
  roleOf,
  secondsPerBeat,
  trackIds,
  type Role,
  type Song,
  type TrackId,
} from "../music/session.ts"
import { entry, type SynthSound } from "../music/catalog.ts"
import { cutoffOf, places, timbreOf } from "./timbres.ts"

function gain(ctx: BaseAudioContext, value: number) {
  const node = ctx.createGain()
  node.gain.value = value
  return node
}

type Glide = (param: AudioParam, target: number, tau: number) => void

// Schedule only the parameters whose target has moved. A repeated target
// would leave the exponential ramp already in flight on the same curve.
function controls() {
  const targets = new Map<AudioParam, number>()
  return (at: number, immediate: boolean): Glide =>
    (param, target, tau) => {
      if (targets.get(param) === target) return
      targets.set(param, target)
      if (immediate) {
        param.cancelScheduledValues(0)
        param.value = target
      } else if (tau) param.setTargetAtTime(target, at, tau)
      else param.setValueAtTime(target, at)
    }
}

// The echoes and the room are below -80 dB after this time.
export const reverbSeconds = 2.26
const feedback = 0.34
export function tailSeconds(song: Song) {
  const repeats = Math.ceil(Math.log(1e-4) / Math.log(feedback))
  return Math.max(reverbSeconds, secondsPerBeat(song) * (0.75 * repeats + 0.5)) + 0.2
}

const impulses = new Map<string, AudioBuffer>()
// Generated stereo response: asymmetric early reflections followed by
// a diffuse field. High frequencies decay faster than the body of the room.
function impulseResponse(rate: number, studio: boolean) {
  const key = rate + (studio ? "/studio" : "")
  const ready = impulses.get(key)
  if (ready) return ready
  const seconds = studio ? 0.46 : reverbSeconds
  const impulse = new AudioBuffer({
    numberOfChannels: 2,
    length: Math.ceil(rate * seconds),
    sampleRate: rate,
  })
  for (let c = 0; c < 2; c++) {
    const data = impulse.getChannelData(c)
    let seed = 217 + c * 19,
      low = 0
    const pre = studio ? 0.006 : 0.026
    for (let i = 0; i < data.length; i++) {
      const t = i / rate - pre
      if (t < 0) continue
      seed = (seed * 16807) % 2147483647
      const x = seed / 1073741824 - 1
      low = 0.74 * low + 0.26 * x
      const density = Math.min(1, t / (studio ? 0.008 : 0.034))
      const decay = Math.exp((-6.9 * t) / seconds)
      data[i] = (low + 0.44 * (x - low) * decay) * decay * density
    }
    for (const [j, ms] of [1.3, 4.7, 8.5, 13.4, 19.5, 27.7].entries()) {
      const sample = Math.round(rate * (pre + 0.001 * ms * (c ? 0.91 : 1.04)))
      data[sample] += ((j % 2 ? -1 : 1) * (studio ? 6 : 9)) / (1 + 0.42 * j)
    }
    const scale = 1 / Math.sqrt(data.reduce((energy, v) => energy + v * v, 0))
    for (let i = 0; i < data.length; i++) data[i] *= scale
  }
  impulses.set(key, impulse)
  return impulse
}

// The two ears never mix, so the bounce can render either one on its own.
export function createRoom(ctx: BaseAudioContext, studio = false, ear?: number) {
  const reverb = ctx.createConvolver()
  reverb.normalize = false
  const impulse = impulseResponse(ctx.sampleRate, studio)
  if (ear === undefined) reverb.buffer = impulse
  else {
    const side = ctx.createBuffer(1, impulse.length, impulse.sampleRate)
    side.copyToChannel(impulse.getChannelData(ear), 0)
    reverb.buffer = side
  }
  const filter = ctx.createBiquadFilter()
  filter.type = "highpass"
  filter.frequency.value = studio ? 222 : 248
  filter.Q.value = -3
  const roof = ctx.createBiquadFilter()
  roof.type = "lowpass"
  roof.frequency.value = studio ? 8460 : 7050
  roof.Q.value = -3
  filter.connect(roof).connect(reverb)
  return { input: filter, output: reverb }
}

function periodic(hz: number, song: Song) {
  const period = secondsPerBeat(song) * loopBeats(song)
  return Math.max(1, Math.round(hz * period)) / period
}

// The modulated paths of a strip are built only once a sound uses them. They
// join at zero gain, next to a dry path that never changes its connections.
function ensemble(input: AudioNode, output: AudioNode, id: TrackId) {
  const ctx = input.context
  const wet = gain(ctx, 0)
  const dry = gain(ctx, 1)
  input.connect(dry).connect(output)
  let lfos: { lfo: OscillatorNode; hz: number }[] = []
  function build() {
    const bright = ctx.createBiquadFilter()
    bright.type = "highpass"
    bright.frequency.value = 245
    input.connect(bright)
    lfos = [-1, 1].map((side) => {
      const delay = ctx.createDelay(0.05)
      delay.delayTime.value = side < 0 ? 0.0121 : 0.0232
      const pan = ctx.createStereoPanner()
      pan.pan.value = side * 0.98
      const lfo = ctx.createOscillator()
      const hz = side < 0 ? 0.515 : 0.864
      lfo.frequency.value = hz
      lfo.connect(gain(ctx, side < 0 ? 0.0028 : -0.00191)).connect(delay.delayTime)
      lfo.start()
      bright.connect(delay).connect(pan).connect(wet)
      return { lfo, hz }
    })
    wet.connect(output)
  }
  return {
    set(song: Song, glide: Glide) {
      const channel = song.tracks[id]
      const amount = timbreOf(channel.instrument).chorus
      const target = amount * (0.47 + 1.06 * (channel.motion ?? 0.5))
      if (target && !lfos.length) build()
      glide(wet.gain, target, 0.019)
      glide(dry.gain, 1 - target * 0.49, 0.019)
      for (const { hz, lfo } of lfos) glide(lfo.frequency, periodic(hz, song), 0)
    },
    close() {
      for (const { lfo } of lfos) lfo.stop()
    },
  }
}

// A dual-speed rotor modulates short delays and stereo position, with a
// separate all-pass cascade so phaser and rotary speaker remain independent.
function rotary(keys: AudioNode, output: AudioNode, id: TrackId) {
  const ctx = keys.context
  const lfos: { node: OscillatorNode; hz: number }[] = []
  function lfo(hz: number, phase = 0) {
    const node = ctx.createOscillator()
    if (phase)
      node.setPeriodicWave(
        ctx.createPeriodicWave([0, Math.sin(phase)], [0, Math.cos(phase)], { disableNormalization: true }),
      )
    node.frequency.value = hz
    node.start()
    lfos.push({ node, hz })
    return node
  }
  function patch(source: AudioNode, param: AudioParam, amount: number) {
    source.connect(gain(ctx, amount)).connect(param)
  }
  const input = gain(ctx, 1)
  const direct = gain(ctx, 1)
  const contour = gain(ctx, 0)
  const clean = gain(ctx, 1)
  const phased = gain(ctx, 0)
  const wet = gain(ctx, 0)
  keys.connect(direct).connect(input).connect(clean).connect(output)

  function buildPhaser() {
    const sweep = lfo(0.635, 1.67)
    // Place the moving formant before the split. Both microphones hear the
    // same registration, but with their own path length and phase.
    const mouth = ctx.createBiquadFilter()
    mouth.type = "bandpass"
    mouth.frequency.value = 576
    mouth.Q.value = 1.48
    patch(sweep, mouth.detune, 1770)
    keys.connect(mouth).connect(contour).connect(input)
    let previous = input
    for (const center of [260, 610, 870, 1360, 1820, 3300]) {
      const stage = ctx.createBiquadFilter()
      stage.type = "allpass"
      stage.frequency.value = center
      stage.Q.value = 0.81
      patch(sweep, stage.frequency, -center * 0.68)
      previous.connect(stage)
      previous = stage
    }
    previous.connect(phased).connect(output)
  }

  function buildHorn() {
    wet.connect(output)
    for (const upper of [false, true]) {
      const band = ctx.createBiquadFilter()
      band.type = upper ? "highpass" : "lowpass"
      band.frequency.value = 750
      band.Q.value = -3
      input.connect(band)
      const rotation = lfo(upper ? 0.639 : 0.76)
      // Two microphones listen to opposite sides of the horn. At one side
      // of the rotation the left path shortens as the right path lengthens.
      for (const side of [-1, 1]) {
        const delay = ctx.createDelay(0.04)
        delay.delayTime.value = upper ? 0.0057 : 0.0039
        const pan = ctx.createStereoPanner()
        pan.pan.value = side * (upper ? 0.98 : 0.78)
        const pulse = gain(ctx, upper ? 0.77 : 0.63)
        patch(rotation, delay.delayTime, side * (upper ? 0.00291 : 0.00174))
        patch(rotation, pulse.gain, -side * (upper ? 0.46 : 0.39))
        band.connect(delay).connect(pulse).connect(pan).connect(wet)
      }
    }
  }

  let phaser = false,
    horn = false
  return {
    set(song: Song, glide: Glide) {
      const timbre = song.tracks[id]
      // The first chords always go through the cabinet. Behind them only other
      // keyboards do: a string section would not spin with the organ.
      const plugged = id === "harmony" || entry(timbre.instrument as SynthSound).family === "Keyboards"
      const phasing = song.phaser && plugged
      const turning = song.leslie && plugged
      if (phasing && !phaser) buildPhaser()
      if (turning && !horn) buildHorn()
      phaser ||= phasing
      horn ||= turning
      for (const { node, hz } of lfos) glide(node.frequency, periodic(hz, song), 0)
      const shape = phasing
        ? (timbre.instrument === "organ" ? 0.93 : 0.48) * (0.6 + 0.8 * (timbre.motion ?? 0.5))
        : 0
      glide(direct.gain, Math.max(0.064, 1 - shape), 0.018)
      glide(contour.gain, shape * 1.94, 0.018)
      glide(clean.gain, turning ? 0.27 : phasing ? 0.6 : 1, 0.018)
      glide(phased.gain, phasing ? 0.5 : 0, 0.018)
      glide(wet.gain, turning ? 0.88 : 0, 0.018)
    },
    close() {
      for (const { node } of lfos) node.stop()
    },
  }
}

export function createCompressor(ctx: BaseAudioContext) {
  const compressor = ctx.createDynamicsCompressor()
  compressor.threshold.value = -11
  compressor.knee.value = 7
  compressor.ratio.value = 2.4
  compressor.attack.value = 0.01
  compressor.release.value = 0.117
  return compressor
}

export function createEcho(ctx: BaseAudioContext, song: Song, output: AudioNode) {
  const delay = ctx.createDelay(2)
  const highcut = ctx.createBiquadFilter()
  highcut.type = "lowpass"
  highcut.frequency.value = 3800
  const echoPan = ctx.createStereoPanner()
  echoPan.pan.value = 0.38
  const echoHP = ctx.createBiquadFilter()
  echoHP.type = "highpass"
  echoHP.frequency.value = 250
  echoHP.Q.value = -2
  delay.connect(echoHP).connect(highcut).connect(echoPan).connect(output)
  highcut.connect(gain(ctx, feedback)).connect(delay)
  const second = ctx.createDelay(1)
  const replyPan = ctx.createStereoPanner()
  replyPan.pan.value = -0.64
  highcut.connect(second).connect(gain(ctx, 0.57)).connect(replyPan).connect(output)
  function set(next: Song, glide: Glide) {
    glide(delay.delayTime, secondsPerBeat(next) * 0.75, 0.05)
    glide(second.delayTime, secondsPerBeat(next) * 0.5, 0.05)
  }
  set(song, controls()(0, true))
  return {
    input: delay,
    set,
    close() {
      highcut.disconnect()
    },
  }
}

const playing = (s: Song, role: Role) => trackIds(s).filter((id) => roleOf(id) === role && audible(s, id))
const loudest = (s: Song) => Math.max(0, ...playing(s, "drums").map((id) => s.tracks[id].volume))
export const duckDepth = (s: Song) => duckOf(s) * loudest(s)
// What a drums track adds to the common pump, next to the loudest one.
export const kickShare = (s: Song, id: TrackId) => (audible(s, id) ? s.tracks[id].volume / loudest(s) : 1)

// The kicks of all the drums tracks, scaled by the depth of the ducking. Two
// on the same beat push as much as one: the shaper gives back whatever goes
// beyond a full stroke, and is exactly zero up to there.
export function createPump(ctx: BaseAudioContext, depth: number) {
  const input = gain(ctx, 1)
  const output = gain(ctx, depth)
  const excess = ctx.createWaveShaper()
  excess.curve = Float32Array.from({ length: 33 }, (_, i) => Math.max(0, 15 - i))
  input.connect(output)
  input
    .connect(gain(ctx, 1 / 16))
    .connect(excess)
    .connect(output)
  return { input, output }
}

// The typical power of each part in a finished mix, the whole band being one.
// More players would push the bus compressor and the limiter ever harder: turn
// the sum down instead, so that thirty tracks are as loud as eight and keep
// their dynamics. Parts that share a beat add up a little more than noise does.
const power: Record<Role, number> = {
  bass: 0.48,
  drums: 0.22,
  harmony: 0.07,
  lead: 0.07,
  piano: 0.06,
  vocal: 0.06,
  arp: 0.025,
  percussion: 0.015,
}
export function makeRoom(s: Song) {
  const load = trackIds(s).reduce((sum, id) => sum + (audible(s, id) ? power[roleOf(id)] : 0), 0)
  // The eight base tracks fill the room exactly, whatever their sum rounds to.
  return load > 1.001 ? load ** -0.6 : 1
}

// The backing gives way to the voice in proportion to how loud it is meant to be.
export function voiceDepth(s: Song) {
  return audible(s, "vocal") ? Math.min(1, 1.2 * s.tracks.vocal.volume) : 0
}

export function sendLevels(s: Song, id: TrackId) {
  const { reverb, delay, instrument } = s.tracks[id]
  const { studio, hall } = places[roleOf(id)]
  return {
    studio: reverb * studio,
    room: reverb * hall * (timbreOf(instrument).hall ?? 1),
    echo: delay,
    dry: 1,
  }
}

// One channel, from the instrument to the panorama. The bounce renders each
// of these on its own; the only inputs from other tracks are the two controls
// that duck it, under the kick and under the voice.
export function createStrip(
  ctx: BaseAudioContext,
  id: TrackId,
  song: Song,
  sidechain: AudioNode,
  voice: AudioNode,
) {
  const role = roleOf(id)
  const place = places[role]
  const input = ctx.createGain()
  const filter = ctx.createBiquadFilter()
  filter.type = "lowpass"
  filter.Q.value = -0.25
  const source = gain(ctx, 1)
  const horn = role === "harmony" ? rotary(input, source, id) : undefined
  if (!horn) input.connect(source)
  const chorus = place.wide ? ensemble(source, filter, id) : undefined
  if (!chorus) source.connect(filter)
  const lowCut = ctx.createBiquadFilter()
  lowCut.type = "highpass"
  const body = ctx.createBiquadFilter()
  body.type = "peaking"
  body.frequency.value = place.body.hz
  body.Q.value = place.body.q
  const presence = ctx.createBiquadFilter()
  presence.type = "highshelf"
  presence.frequency.value = place.shelf
  const volume = gain(ctx, 0)
  const pan = ctx.createStereoPanner()
  const duck = gain(ctx, 1)
  const taps = [
    { from: sidechain, tap: gain(ctx, place.kick) },
    { from: voice, tap: gain(ctx, place.voice) },
  ].filter(({ tap }) => tap.gain.value)
  for (const { from, tap } of taps) from.connect(tap).connect(duck.gain)
  filter.connect(lowCut).connect(body).connect(presence).connect(volume).connect(duck).connect(pan)
  const control = controls()
  function set(s: Song, at: number, immediate = false) {
    const glide = control(at, immediate)
    const channel = s.tracks[id]
    const setValue = (param: AudioParam, target: number) => glide(param, target, 0.012)
    const { instrument } = channel
    const { trim, presence: shine = place.presence } = timbreOf(instrument)
    // A solo piano needs the left hand. Carve out space only when
    // a real bass part is active, including when a channel is soloed.
    setValue(lowCut.frequency, cutoffOf(role, instrument, playing(s, "bass").length > 0))
    // The phaser brings the organ forward.
    const level = instrument === "organ" && role === "harmony" && s.phaser ? 0.87 : (trim?.[role] ?? 1)
    setValue(volume.gain, audible(s, id) ? channel.volume * place.level * level : 0)
    setValue(pan.pan, channel.pan)
    setValue(body.gain, place.body.db)
    setValue(presence.gain, shine)
    setValue(filter.frequency, Math.min(ctx.sampleRate * 0.46, 260 * 2 ** (channel.tone * 7.35)))
    // Modulated paths fade in even on a new graph.
    const fade = control(at, false)
    horn?.set(s, fade)
    chorus?.set(s, fade)
  }
  set(song, ctx.currentTime, true)
  return {
    input,
    output: pan,
    set,
    close() {
      horn?.close()
      chorus?.close()
      input.disconnect()
      pan.disconnect()
      for (const { from, tap } of taps) from.disconnect(tap)
    },
  }
}

export function createMixer(
  ctx: BaseAudioContext,
  module: WebAssembly.Module,
  song: Song,
  fail: (msg: string) => void,
) {
  const sum = gain(ctx, makeRoom(song))
  const master = gain(ctx, 0)
  const ceiling = new AudioWorkletNode(ctx, "composer-master", {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    channelCount: 2,
    channelCountMode: "explicit",
    outputChannelCount: [2],
    processorOptions: { module },
  })
  ceiling.onprocessorerror = () => fail("Audio output was interrupted. Reopen the studio to restore it.")
  sum.connect(createCompressor(ctx)).connect(master).connect(ceiling).connect(ctx.destination)
  const room = createRoom(ctx)
  room.output.connect(sum)
  const studio = createRoom(ctx, true)
  studio.output.connect(sum)
  const echo = createEcho(ctx, song, sum)
  const pump = createPump(ctx, duckDepth(song))
  const voice = gain(ctx, 0)
  const control = controls()

  function channel(id: TrackId) {
    const strip = createStrip(ctx, id, song, pump.output, voice)
    const send = controls()
    const levels = { studio: gain(ctx, 0), room: gain(ctx, 0), echo: gain(ctx, 0) }
    strip.output.connect(sum)
    strip.output.connect(levels.studio).connect(studio.input)
    strip.output.connect(levels.room).connect(room.input)
    strip.output.connect(levels.echo).connect(echo.input)
    const kick = roleOf(id) === "drums" ? gain(ctx, 0) : undefined
    kick?.connect(pump.input)
    function set(s: Song, at: number, immediate = false) {
      strip.set(s, at, immediate)
      const glide = send(at, immediate)
      const next = sendLevels(s, id)
      glide(levels.studio.gain, next.studio, 0.012)
      glide(levels.room.gain, next.room, 0.012)
      glide(levels.echo.gain, next.echo, 0.012)
      if (kick) glide(kick.gain, kickShare(s, id), 0.009)
    }
    set(song, ctx.currentTime, true)
    function close() {
      strip.close()
      kick?.disconnect()
      for (const level of Object.values(levels)) level.disconnect()
    }
    return { input: strip.input, kick, set, close }
  }
  // Tracks that have never sounded cost nothing on the audio thread.
  const channels = new Map<TrackId, ReturnType<typeof channel>>()
  // With the clock stopped nothing can sound: apply the values directly.
  function set(next: Song, at: number, immediate = false) {
    song = next
    const glide = control(at, immediate)
    glide(sum.gain, makeRoom(next), 0.03)
    glide(pump.output.gain, duckDepth(next), 0.009)
    glide(voice.gain, voiceDepth(next), 0.03)
    glide(master.gain, next.volume, 0.012)
    echo.set(next, glide)
    for (const [id, strip] of channels) {
      if (next.tracks[id]) strip.set(next, at, immediate)
      else {
        // Forget it now, so that a track of the same name starts afresh, and
        // take it apart once its last notes have faded.
        channels.delete(id)
        setTimeout(strip.close, 250)
      }
    }
  }
  set(song, ctx.currentTime, true)
  return {
    output: ceiling,
    voice,
    strip(id: TrackId) {
      let strip = channels.get(id)
      if (!strip) channels.set(id, (strip = channel(id)))
      return strip
    },
    set,
    close() {
      for (const strip of channels.values()) strip.close()
      echo.close()
      ceiling.port.postMessage(null)
      ceiling.port.close()
      ceiling.disconnect()
    },
  }
}
