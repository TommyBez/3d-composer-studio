import { audible, loopBeats, secondsPerBeat, trackIds, type Song, type TrackId } from "../music/session.ts"

function gain(ctx: BaseAudioContext, value: number) {
  const node = ctx.createGain()
  node.gain.value = value
  return node
}

function room(ctx: BaseAudioContext, studio = false) {
  const reverb = ctx.createConvolver()
  const seconds = studio ? 0.46 : 2.26
  const impulse = ctx.createBuffer(2, Math.ceil(ctx.sampleRate * seconds), ctx.sampleRate)
  // Generated stereo response: asymmetric early reflections followed by
  // a diffuse field. High frequencies decay faster than the body of the room.
  for (let c = 0; c < 2; c++) {
    const data = impulse.getChannelData(c)
    let seed = 217 + c * 19,
      low = 0
    const pre = studio ? 0.006 : 0.026
    for (let i = 0; i < data.length; i++) {
      const t = i / ctx.sampleRate - pre
      if (t < 0) continue
      seed = (seed * 16807) % 2147483647
      const x = seed / 1073741824 - 1
      low = 0.74 * low + 0.26 * x
      const density = Math.min(1, t / (studio ? 0.008 : 0.034))
      const decay = Math.exp((-6.9 * t) / seconds)
      data[i] = (low + 0.44 * (x - low) * decay) * decay * density
    }
    for (const [j, ms] of [1.3, 4.7, 8.5, 13.4, 19.5, 27.7].entries()) {
      const sample = Math.round(ctx.sampleRate * (pre + 0.001 * ms * (c ? 0.91 : 1.04)))
      data[sample] += ((j % 2 ? -1 : 1) * (studio ? 6 : 9)) / (1 + 0.42 * j)
    }
    const scale = 1 / Math.sqrt(data.reduce((energy, v) => energy + v * v, 0))
    for (let i = 0; i < data.length; i++) data[i] *= scale
  }
  reverb.normalize = false
  reverb.buffer = impulse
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

function ensemble(input: AudioNode, output: AudioNode, id: TrackId) {
  const ctx = input.context
  const wet = gain(ctx, 0)
  const dry = gain(ctx, 1)
  input.connect(dry).connect(output)
  const bright = ctx.createBiquadFilter()
  bright.type = "highpass"
  bright.frequency.value = 245
  input.connect(bright)
  const lfos = [-1, 1].map((side) => {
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
  return {
    set(song: Song, at: number) {
      const channel = song.tracks[id]
      const sound = channel.instrument
      const amount =
        sound === "organ"
          ? 0
          : sound === "saw"
            ? 0.29
            : sound === "house"
              ? 0.32
              : sound === "rhodes"
                ? 0.36
                : sound === "synth"
                  ? 0.153
                  : sound === "strings"
                    ? 0.23
                    : sound === "piano"
                      ? 0.06
                      : 0.14
      const target = amount * (0.47 + 1.06 * (channel.motion ?? 0.5))
      wet.gain.setTargetAtTime(target, at, 0.019)
      dry.gain.setTargetAtTime(1 - target * 0.49, at, 0.019)
      for (const { hz, lfo } of lfos) lfo.frequency.setValueAtTime(periodic(hz, song), at)
    },
    close() {
      for (const { lfo } of lfos) lfo.stop()
    },
  }
}

// A dual-speed rotor modulates short delays and stereo position, with a
// separate all-pass cascade so phaser and rotary speaker remain independent.
function rotary(keys: AudioNode, output: AudioNode) {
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
  const sweep = lfo(0.635, 1.67)
  const input = gain(ctx, 1)
  const direct = gain(ctx, 1)
  keys.connect(direct).connect(input)
  // Place the moving formant before the split. Both microphones hear the
  // same registration, but with their own path length and phase.
  const contour = gain(ctx, 0)
  const mouth = ctx.createBiquadFilter()
  mouth.type = "bandpass"
  mouth.frequency.value = 576
  mouth.Q.value = 1.48
  patch(sweep, mouth.detune, 1770)
  keys.connect(mouth).connect(contour).connect(input)
  const clean = gain(ctx, 1)
  input.connect(clean).connect(output)
  const phased = gain(ctx, 0)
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
  const wet = gain(ctx, 0)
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
  return {
    set(song: Song, at: number) {
      for (const { node, hz } of lfos) node.frequency.setValueAtTime(periodic(hz, song), at)
      const timbre = song.tracks.harmony
      const shape = song.phaser
        ? (timbre.instrument === "organ" ? 0.93 : 0.48) * (0.6 + 0.8 * (timbre.motion ?? 0.5))
        : 0
      direct.gain.setTargetAtTime(Math.max(0.064, 1 - shape), at, 0.018)
      contour.gain.setTargetAtTime(shape * 1.94, at, 0.018)
      clean.gain.setTargetAtTime(song.leslie ? 0.27 : song.phaser ? 0.6 : 1, at, 0.018)
      phased.gain.setTargetAtTime(song.phaser ? 0.5 : 0, at, 0.018)
      wet.gain.setTargetAtTime(song.leslie ? 0.88 : 0, at, 0.018)
    },
    close() {
      for (const { node } of lfos) node.stop()
    },
  }
}

export function createMixer(
  ctx: BaseAudioContext,
  module: WebAssembly.Module,
  song: Song,
  fail: (msg: string) => void,
) {
  const sum = gain(ctx, 1)
  const compressor = ctx.createDynamicsCompressor()
  compressor.threshold.value = -11
  compressor.knee.value = 7
  compressor.ratio.value = 2.4
  compressor.attack.value = 0.01
  compressor.release.value = 0.117
  const master = gain(ctx, song.volume)
  const ceiling = new AudioWorkletNode(ctx, "composer-master", {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    channelCount: 2,
    channelCountMode: "explicit",
    outputChannelCount: [2],
    processorOptions: { module },
  })
  ceiling.onprocessorerror = () => fail("Uscita audio interrotta. Riapri lo studio per ripristinarla.")
  sum.connect(compressor).connect(master).connect(ceiling).connect(ctx.destination)
  const verb = room(ctx)
  verb.output.connect(sum)
  const studio = room(ctx, true)
  studio.output.connect(sum)
  const delay = ctx.createDelay(2)
  delay.delayTime.value = secondsPerBeat(song) * 0.75
  const highcut = ctx.createBiquadFilter()
  highcut.type = "lowpass"
  highcut.frequency.value = 3800
  const echoPan = ctx.createStereoPanner()
  echoPan.pan.value = 0.38
  const echoHP = ctx.createBiquadFilter()
  echoHP.type = "highpass"
  echoHP.frequency.value = 250
  echoHP.Q.value = -2
  delay.connect(echoHP).connect(highcut).connect(echoPan).connect(sum)
  highcut.connect(gain(ctx, 0.34)).connect(delay)
  const second = ctx.createDelay(1)
  second.delayTime.value = secondsPerBeat(song) * 0.5
  const reply = ctx.createStereoPanner()
  reply.pan.value = -0.64
  highcut.connect(second).connect(gain(ctx, 0.57)).connect(reply).connect(sum)

  function depth(s: Song) {
    const strength = s.style === "House" || s.style === "Techno" ? 1.2 : s.style === "Disco" ? 0.94 : 0.48
    return audible(s, "drums") ? strength * s.tracks.drums.volume : 0
  }
  const sidechain = gain(ctx, depth(song))

  function strip(id: TrackId) {
    const input = ctx.createGain()
    const filter = ctx.createBiquadFilter()
    filter.type = "lowpass"
    filter.Q.value = -0.25
    const source = gain(ctx, 1)
    const horn = id === "harmony" ? rotary(input, source) : undefined
    if (!horn) input.connect(source)
    const chorus = ["harmony", "lead", "piano", "arp"].includes(id) ? ensemble(source, filter, id) : undefined
    if (!chorus) source.connect(filter)
    const lowCut = ctx.createBiquadFilter()
    lowCut.type = "highpass"
    const body = ctx.createBiquadFilter()
    body.type = "peaking"
    body.frequency.value = id === "drums" ? 1350 : id === "bass" ? 330 : id === "lead" ? 670 : 555
    body.Q.value = id === "drums" ? 1.5 : 0.85
    const presence = ctx.createBiquadFilter()
    presence.type = "highshelf"
    presence.frequency.value = id === "piano" ? 3300 : 3800
    const volume = gain(ctx, 0)
    const pan = ctx.createStereoPanner()
    const duck = gain(ctx, 1)
    const amount =
      id === "bass" ? 0.29 : id === "harmony" ? 0.18 : id === "piano" ? 0.063 : id === "arp" ? 0.11 : 0
    if (amount) sidechain.connect(gain(ctx, amount)).connect(duck.gain)
    filter
      .connect(lowCut)
      .connect(body)
      .connect(presence)
      .connect(volume)
      .connect(duck)
      .connect(pan)
      .connect(sum)
    const early = gain(ctx, 0)
    pan.connect(early).connect(studio.input)
    const space = gain(ctx, 0)
    const send = gain(ctx, 0)
    pan.connect(space).connect(verb.input)
    pan.connect(send).connect(delay)
    return {
      input,
      set(s: Song, at: number, immediate = false) {
        const channel = s.tracks[id]
        function setValue(param: AudioParam, target: number) {
          if (immediate) param.value = target
          else param.setTargetAtTime(target, at, 0.012)
        }
        const balance = {
          harmony: 0.765,
          piano: 0.944,
          bass: 0.969,
          drums: 0.918,
          lead: 0.944,
          arp: 0.849,
          percussion: 1.04,
          vocal: 1,
        }
        // Match perceived solo levels so a change of patch keeps the line
        // in front of the keyboards. A chord normally sounds 3–4 notes.
        const patch = channel.instrument
        // A solo piano needs the left hand. Carve out space only when
        // a real bass part is active, including when a channel is soloed.
        const hasBass = audible(s, "bass")
        const keys = patch === "piano" || patch === "rhodes"
        const cutoff =
          id === "bass" || id === "drums"
            ? 28
            : id === "percussion"
              ? 460
              : keys
                ? hasBass
                  ? 116
                  : 43
                : id === "piano"
                  ? hasBass
                    ? 221
                    : 121
                  : id === "harmony"
                    ? hasBass
                      ? 163
                      : 69
                    : 95
        setValue(lowCut.frequency, cutoff)
        const trim =
          id === "lead"
            ? patch === "synth"
              ? 1.83
              : patch === "piano"
                ? 1.55
                : patch === "bell"
                  ? 1.96
                  : patch === "rhodes"
                    ? 1.23
                    : patch === "pluck"
                      ? 1.13
                      : 1
            : (id === "harmony" || id === "piano") && patch === "synth"
              ? 1.23
              : patch === "piano"
                ? 0.88
                : patch === "organ" && id === "harmony" && s.phaser
                  ? 0.87
                  : 1
        setValue(volume.gain, audible(s, id) ? channel.volume * balance[id] * trim : 0)
        setValue(pan.pan, channel.pan)
        const bright = channel.instrument === "house"
        setValue(
          body.gain,
          id === "lead" ? -1.6 : id === "harmony" ? -2.15 : id === "bass" ? -0.63 : id === "drums" ? 1.52 : 0,
        )
        setValue(
          presence.gain,
          bright
            ? 7.75
            : id === "drums"
              ? -0.7
              : patch === "rhodes"
                ? 3.9
                : patch === "piano"
                  ? 3.2
                  : id === "lead"
                    ? 1.5
                    : 0,
        )
        setValue(filter.frequency, Math.min(ctx.sampleRate * 0.46, 260 * 2 ** (channel.tone * 7.35)))
        setValue(
          early.gain,
          channel.reverb * (id === "drums" ? 4.03 : id === "percussion" ? 1.46 : id === "bass" ? 1 : 1.09),
        )
        setValue(
          space.gain,
          channel.reverb * (id === "lead" ? 1.47 : id === "drums" ? 0.65 : id === "bass" ? 0.55 : 1.01),
        )
        setValue(send.gain, channel.delay)
        horn?.set(s, at)
        chorus?.set(s, at)
      },
      close() {
        horn?.close()
        chorus?.close()
        input.disconnect()
      },
    }
  }
  const strips = {} as Record<TrackId, ReturnType<typeof strip>>
  for (const id of trackIds) {
    strips[id] = strip(id)
    strips[id].set(song, ctx.currentTime, true)
  }
  return {
    strips,
    output: ceiling,
    sidechain,
    set(next: Song, at: number) {
      sidechain.gain.setTargetAtTime(depth(next), at, 0.009)
      master.gain.setTargetAtTime(next.volume, at, 0.012)
      delay.delayTime.setTargetAtTime(secondsPerBeat(next) * 0.75, at, 0.05)
      second.delayTime.setTargetAtTime(secondsPerBeat(next) * 0.5, at, 0.05)
      for (const id of trackIds) strips[id].set(next, at)
    },
    close() {
      for (const id of trackIds) strips[id].close()
      highcut.disconnect()
      ceiling.port.postMessage(null)
      ceiling.port.close()
      ceiling.disconnect()
    },
  }
}
