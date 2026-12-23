import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { drySynth } from "../scripts/dry-synth.ts"
import type { Engine } from "../src/audio/engine.ts"
import { batchSize } from "../src/audio/bounce.ts"
import { hasKick, lapEvents } from "../src/audio/instruments.ts"
import { encodeMidi } from "../src/audio/midi.ts"
import { createPump, createStrip, duckDepth, kickShare, makeRoom, sendLevels } from "../src/audio/mixer.ts"
import { cutoffOf, places, timbreOf } from "../src/audio/timbres.ts"
import { entry, synthSounds, type SynthSound } from "../src/music/catalog.ts"
import {
  addTrack,
  maxTracks,
  removeTrack,
  roles,
  session,
  setTrack,
  trackIds,
  type Channel,
  type Note,
  type PlayedRole,
  type Song,
  type TrackId,
} from "../src/music/session.ts"

// A stand-in for Web Audio that remembers the graph instead of rendering it.
class Param {
  value: number
  owner: FakeNode
  constructor(owner: FakeNode, value: number) {
    this.owner = owner
    this.value = value
  }
  setTargetAtTime(value: number) {
    this.value = value
  }
  setValueAtTime(value: number) {
    this.value = value
  }
  cancelScheduledValues() {}
}
class FakeNode {
  context: FakeContext
  kind: string
  outputs = new Set<FakeNode | Param>()
  port = { postMessage() {}, close() {} }
  curve?: Float32Array
  constructor(context: FakeContext, kind: string) {
    this.context = context
    this.kind = kind
    const params = ["gain", "frequency", "Q", "detune", "pan", "delayTime", "playbackRate"]
    for (const name of [...params, "threshold", "knee", "ratio", "attack", "release"])
      Object.assign(this, { [name]: new Param(this, name === "gain" ? 1 : 0) })
    context.nodes.push(this)
  }
  connect(target: FakeNode | Param) {
    this.outputs.add(target)
    return target
  }
  disconnect(target?: FakeNode) {
    if (!target) this.outputs.clear()
    else assert.ok(this.outputs.delete(target), "disconnesso due volte")
  }
  setPeriodicWave() {}
  start() {}
  stop() {}
}
class FakeContext {
  nodes: FakeNode[] = []
  sampleRate = 48000
  currentTime = 0
  state = "running"
  destination = new FakeNode(this, "destination")
  audioWorklet = { addModule: async () => {} }
  addEventListener() {}
  async resume() {}
  async suspend() {}
  async close() {}
  createGain = () => new FakeNode(this, "gain")
  createBiquadFilter = () => new FakeNode(this, "filter")
  createStereoPanner = () => new FakeNode(this, "pan")
  createDelay = () => new FakeNode(this, "delay")
  createOscillator = () => new FakeNode(this, "oscillator")
  createWaveShaper = () => new FakeNode(this, "shaper")
  createConvolver = () => new FakeNode(this, "convolver")
  createPeriodicWave = () => ({})
  createDynamicsCompressor = () => new FakeNode(this, "compressor")

  // Everything that a connection, in either direction, ties to the speakers.
  get alive() {
    const links = new Map<FakeNode, FakeNode[]>(this.nodes.map((node) => [node, []]))
    for (const node of this.nodes)
      for (const output of node.outputs) {
        const target = output instanceof Param ? output.owner : output
        links.get(node)!.push(target)
        links.get(target)!.push(node)
      }
    const found = new Set([this.destination])
    for (const node of found) for (const next of links.get(node)!) found.add(next)
    return [...found]
  }
}
const asContext = (ctx: FakeContext) => ctx as unknown as BaseAudioContext
const asNode = (node: FakeNode) => node as unknown as AudioNode

const wasm = readFileSync(new URL("../public/instruments.wasm", import.meta.url))
const module = new WebAssembly.Module(wasm)
const everyone = roles.reduce((song, id) => setTrack(song, id, { enabled: true }), session(true))
const line = (pitch: number): Note[] =>
  Array.from({ length: 16 }, (_, at) => ({ at, length: 1, pitch: pitch + (at % 3), velocity: 0.8 }))
function crowd(count: number, song = everyone) {
  const order: PlayedRole[] = ["lead", "harmony", "percussion", "drums", "bass", "arp", "piano"]
  for (let i = 0; trackIds(song).length < count; i++) {
    const role = order[i % order.length]
    const pitch = { drums: 36, percussion: 54, bass: 33 }[role as string] ?? 60
    song = addTrack(song, role, { notes: line(pitch) }).song
  }
  return song
}

function strip(song: Song, id: TrackId) {
  const ctx = new FakeContext()
  const [kick, voice] = [ctx.createGain(), ctx.createGain()]
  createStrip(asContext(ctx), id, song, asNode(kick), asNode(voice))
  return ctx.nodes.map((node) => [
    node.kind,
    node.outputs.size,
    ...Object.values(node).flatMap((value) => (value instanceof Param ? [value.value] : [])),
  ])
}

test("ogni traccia aggiunta ha la stessa striscia di mixer del suo ruolo", () => {
  for (const role of roles) {
    if (role === "vocal") continue
    const { tracks } = everyone
    const { song, id } = addTrack(everyone, role, { ...tracks[role] })
    assert.deepEqual(strip(song, id), strip(song, role), role)
    assert.deepEqual(sendLevels(song, id), sendLevels(song, role), role)
  }
})

test("il taglio dei bassi lascia passare la nota più grave di chi suona nel registro basso", () => {
  // Nothing below 28 Hz is worth keeping, not even on a piano.
  const lowest = (pitch: number) => Math.max(28, 440 * 2 ** ((pitch - 69) / 12))
  for (const sound of synthSounds) {
    const { range, family } = entry(sound)
    if (family === "Drum kits") assert.ok(cutoffOf("drums", sound, true) < 30, sound)
    if (!range) continue
    assert.ok(cutoffOf("bass", sound, true) <= lowest(range[0]), sound)
    if (range[1] <= 77)
      for (const role of ["lead", "harmony", "piano", "arp"] as const)
        assert.ok(cutoffOf(role, sound, true) <= lowest(range[0]), sound + " · " + role)
  }
  assert.ok(cutoffOf("percussion", "taiko", true) < 40)
})

// How loud a few notes are at the fader, with the weighting of a loudness meter.
function loudness(sound: SynthSound, role: PlayedRole) {
  const { range, family } = entry(sound)
  const fold = (pitch: number) => {
    while (pitch < range![0]) pitch += 12
    while (pitch > range![1]) pitch -= 12
    return pitch
  }
  const pitches = role === "bass" ? [33, 40, 29, 43] : [69, 72, 76, 67]
  const notes = pitches.map((pitch, at) => ({ at, length: 0.9, pitch: fold(pitch), velocity: 0.8 }))
  const song = setTrack({ ...session(), bpm: 120 }, role, { instrument: sound })
  const shelf = 1 - Math.exp((-2 * Math.PI * 1500) / 44100)
  const cut = 1 - Math.exp((-2 * Math.PI * cutoffOf(role, sound, true)) / 44100)
  let power = 0
  for (const side of drySynth(song, role, notes, 2)) {
    let dark = 0,
      rumble = 0
    for (const x of side) {
      rumble += cut * (x - rumble)
      const y = x - rumble
      dark += shelf * (y - dark)
      power += (1.58 * y - 0.58 * dark) ** 2
    }
  }
  const level = places[role].level * (timbreOf(sound).trim?.[role] ?? 1)
  return { sound, family, db: 10 * Math.log10(power / 88200) + 20 * Math.log10(level) }
}

test("sulla traccia del basso ogni strumento è forte come un basso, e un basso altrove come gli altri", () => {
  const pitched = synthSounds.filter((sound) => entry(sound).range)
  const median = (list: { db: number }[]) => list.map(({ db }) => db).sort((a, b) => a - b)[list.length >> 1]
  for (const role of ["bass", "lead", "harmony"] as const) {
    const all = pitched.map((sound) => loudness(sound, role))
    const basses = all.filter(({ family }) => family === "Basses")
    const others = all.filter(({ family }) => family !== "Basses")
    const [guests, hosts] = role === "bass" ? [others, basses] : [basses, others]
    const target = median(hosts)
    for (const { sound, db } of guests)
      assert.ok(Math.abs(db - target) < 4, role + " · " + sound + " · " + (db - target).toFixed(1) + " dB")
  }
})

test("i suoni e i ruoli di sempre conservano livello, taglio dei bassi e brillantezza", () => {
  // Gain of the part, brightness, then the gain of the sounds that had one.
  const first: [PlayedRole, number, number, Partial<Record<SynthSound, number>>][] = [
    ["harmony", 0.765, 0, { synth: 1.23, organ: 1, pad: 1, strings: 1, rhodes: 1, piano: 0.88 }],
    ["bass", 0.969, 0, { analog: 1, electric: 1, sub: 1 }],
    ["piano", 0.944, 0, { house: 1, piano: 0.88, rhodes: 1, organ: 1, synth: 1.23 }],
    ["arp", 0.849, 0, { bell: 1, pluck: 1, square: 1, piano: 0.88, synth: 1 }],
    ["percussion", 1.04, 0, { tamb: 1, shaker: 1 }],
    [
      "lead",
      0.944,
      1.5,
      { saw: 1, flute: 1, pluck: 1.13, square: 1, synth: 1.83, piano: 1.55, rhodes: 1.23, bell: 1.96 },
    ],
    ["drums", 0.918, -0.7, { live: 1, machine: 1 }],
  ]
  const shine: Partial<Record<SynthSound, number>> = { house: 7.75, rhodes: 3.9, piano: 3.2 }
  const lows = {
    harmony: [163, 69],
    piano: [221, 121],
    percussion: [460, 460],
    bass: [28, 28],
    drums: [28, 28],
  }
  for (const [role, level, presence, sounds] of first)
    for (const [name, trim] of Object.entries(sounds)) {
      const instrument = name as SynthSound
      const label = role + " · " + name
      for (const [i, hasBass] of [true, false].entries()) {
        const song = setTrack(setTrack(session(), "bass", { enabled: hasBass }), role, {
          instrument,
          enabled: true,
          volume: 1,
        })
        if (role === "bass" && !hasBass) continue
        const ctx = new FakeContext()
        const [kick, voice] = [ctx.createGain(), ctx.createGain()]
        createStrip(asContext(ctx), role, song, asNode(kick), asNode(voice))
        const value = (node: FakeNode, param: string) =>
          (node as unknown as Record<string, Param>)[param].value
        const filters = ctx.nodes.filter(({ kind }) => kind === "filter")
        const shelf = filters.find((node) => (node as unknown as BiquadFilterNode).type === "highshelf")!
        const [volume] = [...shelf.outputs] as FakeNode[]
        assert.equal(value(volume, "gain"), level * trim, label)
        assert.equal(value(shelf, "gain"), shine[instrument] ?? presence, label)
        const keys = ["piano", "rhodes"].includes(name)
        const cut = keys ? [116, 43][i] : ((lows as Record<string, number[]>)[role]?.[i] ?? 95)
        assert.equal(cutoffOf(role, instrument, hasBass), cut, label)
      }
    }
})

test("otto tracce restano al loro livello, le altre abbassano la somma a poco a poco", () => {
  for (const id of roles) assert.equal(makeRoom(setTrack(everyone, id, { enabled: false })), 1)
  assert.equal(makeRoom(everyone), 1)
  let last = 1
  for (let count = 9; count <= maxTracks; count++) {
    const room = makeRoom(crowd(count))
    assert.ok(room < last && room > last * 0.8, count + " tracce")
    last = room
  }
  assert.ok(last > 0.4)
  // A fader, or a part that is switched off, takes no space.
  const song = crowd(20)
  const quiet = trackIds(song).slice(8)
  assert.ok(makeRoom(quiet.reduce((s, id) => setTrack(s, id, { volume: 0 }), song)) > makeRoom(song))
})

test("un file MIDI scrive ogni colpo su una nota della mappa standard", () => {
  const written = (instrument: SynthSound, pitch: number) => {
    const notes = [{ at: 0, length: 1, pitch, velocity: 0.8 }]
    const bytes = encodeMidi(setTrack(session(), "percussion", { enabled: true, instrument, notes }))
    return bytes[bytes.indexOf(0x99) + 1]
  }
  assert.equal(written("maracas", 82), 70)
  assert.equal(written("snap", 31), 39)
  assert.equal(written("shaker", 70), 70)
  for (const sound of synthSounds)
    for (const pitch of entry(sound).hits ?? []) assert.ok(written(sound, pitch) >= 35, sound)
})

test("due casse insieme spingono quanto la più forte", () => {
  const ctx = new FakeContext()
  createPump(asContext(ctx), 0.7)
  const curve = ctx.nodes.find((node) => node.kind === "shaper")!.curve!
  // As the specification defines a shaper, after the gain of one sixteenth.
  const gate = (x: number) => {
    const at = ((curve.length - 1) / 2) * (x / 16 + 1)
    const k = Math.floor(at)
    return x + curve[k] + (at - k) * (curve[k + 1] - curve[k])
  }
  for (const x of [0, -0.001, -0.37, -1]) assert.equal(gate(x), x)
  for (const x of [-1.2, -2, -7.5]) assert.ok(Math.abs(gate(x) + 1) < 1e-6)

  const { song, id } = addTrack({ ...everyone, duck: 0.8 }, "drums", { volume: 0.4 })
  const { volume } = song.tracks.drums
  assert.equal(duckDepth(song), 0.8 * volume)
  assert.equal(kickShare(song, "drums"), 1)
  assert.equal(kickShare(song, id), 0.4 / volume)
  assert.equal(duckDepth(setTrack(song, "drums", { enabled: false })), 0.8 * 0.4)
})

test("melodie aggiunte, archi, fiati e bassi scorrevoli legano le note, gli altri le ribattono", () => {
  const glides = (role: PlayedRole, patch: Partial<Channel>) => {
    const { song, id } = addTrack(everyone, role, { notes: line(48), ...patch })
    return lapEvents(song, id, song.tracks[id].notes!, 0, 0, 48000).filter((e) => e.glide).length
  }
  assert.equal(glides("lead", { instrument: "saw" }), 15)
  assert.equal(glides("bass", { instrument: "acid" }), 15)
  assert.equal(glides("bass", { instrument: "tuba" }), 15)
  assert.equal(glides("bass", { instrument: "analog" }), 0)
  assert.equal(glides("harmony", { instrument: "violin" }), 0)
  const { song, id } = addTrack(everyone, "drums", { notes: line(36) })
  assert.ok(hasKick(id, line(36)) && !hasKick(id, line(41)) && !hasKick("bass", line(36)))
  // A stroke already under way is never struck again by a seek.
  assert.equal(lapEvents(song, id, line(36), 2.5, 0, 48000)[0].offset, 0)
})

test("trentadue battute lente restano sul fotogramma esatto, anche dopo un salto", () => {
  const notes = Array.from({ length: 512 }, (_, i) => ({ at: i / 4, length: 0.2, pitch: 60, velocity: 0.8 }))
  const song = { ...setTrack(session(), "lead", { enabled: true, notes }), bpm: 55 }
  song.progression = Array(32).fill("C")
  const step = (60 / 55) * 48000
  const all = lapEvents(song, "lead", notes, 0, 1000, 48000)
  assert.equal(all.length, 512)
  assert.ok(Math.abs(all[511].frame - 1000 - 127.75 * step) < 1e-3)
  const late = lapEvents(song, "lead", notes, 127.8, 1000, 48000)
  assert.equal(late.length, 513)
  assert.ok(Math.abs(late[1].frame - 1000 - 0.2 * step) < 1e-3)
  assert.ok(late[0].offset > 0 && late[0].duration < 0.17)
})

test("il bounce occupa i processori disponibili, meno quando il brano è molto lungo", () => {
  const frames = (seconds: number) => 2 * 44100 * seconds
  assert.equal(batchSize(frames(8), 10), 10)
  assert.equal(batchSize(frames(8), 2), 2)
  assert.ok(batchSize(frames(64), 10) >= 4)
  assert.equal(batchSize(frames(140), 16), 2)
})

type Processor = {
  dsp: WebAssembly.Exports
  port: { onmessage: (event: { data: unknown }) => void }
  process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean
}
// The audio thread of a new context, whose pool of synthesizers is empty.
function audioThread() {
  const script = readFileSync(new URL("../public/synthesis.js", import.meta.url)).toString()
  let Instrument!: new (options: object) => Processor
  new Function("AudioWorkletProcessor", "registerProcessor", "sampleRate", "currentFrame", script)(
    class {
      port = { close() {} }
    },
    (name: string, processor: typeof Instrument) => {
      if (name === "composer-instrument") Instrument = processor
    },
    48000,
    0,
  )
  return (sound: SynthSound) => {
    const { range, hits } = entry(sound)
    const midi = range ? range[0] + 12 : (hits?.[0] ?? 38)
    const note = { frame: 5, id: synthSounds.indexOf(sound), midi, velocity: 0.9, duration: 0.05, offset: 0 }
    const event = { ...note, glide: 0, seed: 7, attack: 0.5, release: 0.5, touch: 0.5, motion: 0.5 }
    return new Instrument({ processorOptions: { module, events: [event], period: 0, step: 0.5 } })
  }
}

test("un sintetizzatore riusato da un’altra traccia suona come uno nuovo, uno che si è fermato non torna", () => {
  let instances = 0
  const { Instance } = WebAssembly
  WebAssembly.Instance = class extends Instance {
    constructor(module: WebAssembly.Module) {
      super(module)
      instances++
    }
  }
  function render(play: ReturnType<typeof audioThread>, sound: SynthSound) {
    const node = play(sound)
    const outputs = [[new Float32Array(6000), new Float32Array(6000)]]
    node.process([], outputs)
    // The note is still ringing when the track closes.
    node.port.onmessage({ data: null })
    assert.equal(node.process([], outputs), false)
    return Buffer.concat(outputs[0].map((channel) => Buffer.from(channel.buffer)))
  }
  try {
    const shared = audioThread()
    const reused = synthSounds.map((sound) => render(shared, sound))
    assert.equal(instances, 1)
    for (const [i, sound] of synthSounds.entries())
      assert.ok(render(audioThread(), sound).equals(reused[i]), sound)

    instances = 0
    const thread = audioThread()
    const failing = thread("sync")
    failing.dsp = {
      ...failing.dsp,
      process() {
        throw new WebAssembly.RuntimeError("unreachable")
      },
    }
    assert.throws(() => failing.process([], [[new Float32Array(128), new Float32Array(128)]]), /unreachable/)
    failing.port.onmessage({ data: null })
    assert.ok(render(thread, "piano").equals(reused[synthSounds.indexOf("piano")]))
    assert.equal(instances, 2)
  } finally {
    WebAssembly.Instance = Instance
  }
})

test("tracce aggiunte, tolte e progetti cambiati mentre suona non lasciano nulla nel grafo", async () => {
  Object.assign(globalThis, {
    window: globalThis,
    AudioContext: FakeContext,
    AudioWorkletNode: class extends FakeNode {},
    AudioBuffer: class {
      samples: Float32Array
      constructor({ length }: { length: number }) {
        this.samples = new Float32Array(length)
      }
      getChannelData() {
        return this.samples
      }
    },
    fetch: async () => new Response(wasm),
  })
  const { Engine } = await import("../src/audio/engine.ts")
  const settle = () => new Promise((resolve) => setTimeout(resolve, 300))
  const contextOf = (engine: Engine) => engine.context as unknown as FakeContext
  const census = (engine: Engine) => {
    const kinds: Record<string, number> = {}
    for (const { kind } of contextOf(engine).alive) kinds[kind] = (kinds[kind] ?? 0) + 1
    return kinds
  }
  async function fresh(song: Song) {
    const engine = new Engine({ song })
    await engine.play()
    const result = census(engine)
    engine.dispose()
    return result
  }
  const small = setTrack(everyone, "vocal", { enabled: false })
  const large = crowd(24, small)
  const engine = new Engine({ song: small })
  const errors: string[] = []
  engine.onError = (message) => errors.push(message)
  await engine.play()

  engine.setProject({ song: large })
  await settle()
  assert.deepEqual(census(engine), await fresh(large))
  const fewer = removeTrack(removeTrack(large, "drums2"), "lead2")
  engine.setProject({ song: fewer })
  await settle()
  assert.deepEqual(census(engine), await fresh(fewer))
  // Undo twice before the closed tracks have finished fading.
  engine.setProject({ song: large })
  engine.setProject({ song: small })
  engine.setProject({ song: large })
  await settle()
  assert.deepEqual(census(engine), await fresh(large))
  engine.setProject({ song: small })
  await settle()
  assert.deepEqual(census(engine), await fresh(small))

  // A preview belongs to its track, and closes with it.
  engine.setProject({ song: large })
  engine.pause()
  await settle()
  await engine.audition("lead2")
  assert.equal(engine.auditioning, "lead2")
  engine.setProject({ song: small })
  assert.equal(engine.auditioning, undefined)
  await settle()
  await engine.play()
  assert.deepEqual(census(engine), await fresh(small))

  // An edit that leaves the notes of a track as they are does not strike it again.
  const sources = () => contextOf(engine).nodes.filter((node) => node instanceof AudioWorkletNode).length
  const before = sources()
  engine.setProject({ song: setTrack(small, "bass", { volume: 0.3 }) })
  assert.equal(sources(), before)
  engine.setProject({ song: setTrack(small, "bass", { octave: 1 }) })
  assert.equal(sources(), before + 1)
  assert.deepEqual(errors, [])
  engine.dispose()
})
