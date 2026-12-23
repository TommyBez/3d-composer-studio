import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { drySynth } from "../scripts/dry-synth.ts"
import { entry, synthSounds, type SynthSound } from "../src/music/catalog.ts"
import { auditionNotes, score } from "../src/music/score.ts"
import { session, setTrack, synthParams } from "../src/music/session.ts"

// A track that can play the sound, and a few of its notes or hits.
function player(instrument: SynthSound) {
  const { family, range, hits } = entry(instrument)
  const id = family === "Drum kits" ? "drums" : family === "Percussion" ? "percussion" : "lead"
  const song = setTrack(session(), id, { instrument, enabled: true })
  const middle = family === "Basses" ? 38 : 50
  const low = range ? Math.max(range[0], Math.min(middle, range[1] - 12)) : 0
  const pitch = (i: number) =>
    id === "drums" ? [36, 38, 46, 42][i] : id === "percussion" ? hits![i % hits!.length] : low + i * 2
  return { id, song, pitch } as const
}

test("tutti gli strumenti rispondono ai quattro parametri nel WASM distribuito", () => {
  assert.equal(synthSounds.length, 142)
  for (const instrument of synthSounds) {
    const { id, song, pitch } = player(instrument)
    const notes = [0, 0.65].map((at, i) => ({
      at,
      length: 0.31,
      velocity: i ? 0.57 : 0.87,
      pitch: pitch(i),
    }))
    for (const param of synthParams) {
      const render = (v: number) => drySynth(setTrack(song, id, { [param]: v }), id, notes, 0.88)
      const a = render(0),
        b = render(1)
      let power = 0,
        delta = 0
      for (let ear = 0; ear < 2; ear++)
        for (let i = 0; i < a[ear].length; i++) {
          const left = a[ear][i],
            right = b[ear][i]
          power += left * left + right * right
          delta += (left - right) ** 2
        }
      // Reject silence, non-finite output and placeholder parameters
      // whose residual is more than 35 dB below the combined signal.
      assert.ok(
        Number.isFinite(power) && power > 0.01 && delta / power > 10 ** -3.5,
        instrument + " · " + param + " · " + 10 * Math.log10(delta / power) + " dB",
      )
    }
  }
})

test("gli eventi e i rilasci attraversano i confini dei blocchi senza cambiare la forma d’onda", () => {
  const song = session(true)
  const part = score(song)
  for (const id of ["piano", "lead", "bass", "drums"] as const) {
    const small = drySynth(song, id, part[id], 1.22, 48000, 61)
    const full = drySynth(song, id, part[id], 1.22, 48000, 512)
    for (let i = 0; i < 2; i++)
      assert.ok(Buffer.from(small[i].buffer).equals(Buffer.from(full[i].buffer)), id)
  }
})

test("il preascolto riprende dalla battuta corrente e mantiene dinamica e ottava", () => {
  const song = setTrack(session(true), "lead", { octave: -1 })
  const original = structuredClone(song)
  const opening = auditionNotes(song, "lead", 0)
  const next = auditionNotes(song, "lead", 6.5)
  assert.equal(opening[0].pitch, 69)
  assert.equal(next[0].pitch, 64)
  assert.equal(next[0].at, 0)
  const note = { pitch: 70, velocity: 0.85, at: 0.75, length: 0.5 }
  assert.deepEqual(auditionNotes(song, "lead", 0, note), [{ ...note, pitch: 58, at: 0 }])
  assert.deepEqual(auditionNotes(song, "vocal", 0, note), [])
  assert.deepEqual(song, original)
})

const file = (name: string) => readFileSync(new URL("../public/" + name, import.meta.url))
const wasm = new WebAssembly.Module(file("instruments.wasm"))
const same = (a: Float32Array, b: Float32Array) => Buffer.from(a.buffer).equals(Buffer.from(b.buffer))

test("ogni strumento produce gli stessi campioni con blocchi di qualunque misura", () => {
  for (const instrument of synthSounds) {
    const { id, song, pitch } = player(instrument)
    const strokes = id !== "lead"
    // Open hi-hats choked inside a chunk, repeated and connected notes, a gesture.
    const notes = [0, 0.13, 0.31, 0.5].map((at, i) => ({
      at,
      length: i === 2 ? 0.19 : 0.4,
      velocity: 0.8 - i * 0.1,
      pitch: id === "drums" ? [46, 42, 46, 38][i] : pitch(i),
      ...(i === 1 && !strokes
        ? {
            expression: [
              [0, 90],
              [40, 110],
              [-30, 60],
            ] as [number, number][],
          }
        : {}),
    }))
    const [odd, single, full] = [61, 1, 512].map((size) => drySynth(song, id, notes, 0.7, 48000, size))
    for (let ear = 0; ear < 2; ear++)
      assert.ok(same(odd[ear], full[ear]) && same(single[ear], full[ear]), id + " · " + instrument)
  }
})

test("il limitatore riparte da una lunga quiete e non altera il segnale sotto la soglia", () => {
  const count = 48000,
    peak = 30011,
    delay = 288
  const input = Float32Array.from({ length: count }, (_, i) =>
    Math.abs(i - peak) < 40 ? 2.5 * Math.cos(i * 0.4) : 0.4 * Math.sin(i * 0.05),
  )
  const render = (sizes: number[]) => {
    const dsp = new WebAssembly.Instance(wasm).exports as unknown as {
      memory: WebAssembly.Memory
      prepare_master: (rate: number) => number
      limit: (count: number) => void
    }
    const address = dsp.prepare_master(48000)
    const buffer = new Float32Array(dsp.memory.buffer, address, 1024)
    const out = new Float32Array(count)
    for (let at = 0, i = 0; at < count; i++) {
      const size = Math.min(sizes[i % sizes.length], count - at)
      buffer.set(input.subarray(at, at + size))
      buffer.set(input.subarray(at, at + size), size)
      dsp.limit(size)
      out.set(buffer.subarray(0, size), at)
      at += size
    }
    return out
  }
  const out = render([128])
  assert.ok(same(out, render([512])) && same(out, render([61, 1, 3, 200])))
  assert.ok(same(out.slice(delay, 29000 + delay), input.slice(0, 29000)))
  assert.ok(out.every((x) => Math.abs(x) <= 0.855 + 1e-5))
})

test("il processore ripete il giro sul fotogramma esatto e chiude il ducking", () => {
  type Processor = { process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean }
  let Instrument!: new (options: object) => Processor
  new Function(
    "AudioWorkletProcessor",
    "registerProcessor",
    "sampleRate",
    "currentFrame",
    file("synthesis.js").toString(),
  )(
    class {
      port = {}
    },
    (name: string, processor: typeof Instrument) => {
      if (name === "composer-instrument") Instrument = processor
    },
    48000,
    0,
  )
  const period = 60007,
    onset = 1003
  const kick = { frame: onset, id: 16, midi: 36, velocity: 0.9, duration: 0.05, offset: 0, glide: 0, seed: 7 }
  const event = { ...kick, attack: 0.5, release: 0.5, touch: 0.5, motion: 0.5 }
  const node = new Instrument({ processorOptions: { module: wasm, events: [event], period, step: 0.5 } })
  const sound = new Float32Array(128 * 1100),
    gate = new Float32Array(128 * 1100)
  for (let at = 0; at < sound.length; at += 128) {
    const outputs = [[new Float32Array(128), new Float32Array(128)], [new Float32Array(128)]]
    node.process([], outputs)
    sound.set(outputs[0][0], at)
    gate.set(outputs[1][0], at)
  }
  assert.ok(sound.subarray(0, onset).every((x) => x === 0) && sound[onset] !== 0)
  assert.ok(same(sound.slice(onset, onset + period), sound.slice(onset + period, onset + 2 * period)))
  for (let i = onset; i < onset + period; i++) assert.ok(Math.abs(gate[i] - gate[i + period]) < 1e-8)
  assert.ok(gate[onset + 100] < -0.3 && gate[onset + period - 1] === 0)
})
