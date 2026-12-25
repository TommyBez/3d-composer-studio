import assert from "node:assert/strict"
import { test } from "node:test"
import { drySynth } from "../scripts/dry-synth.ts"
import { entry, synthSounds, type SynthSound } from "../src/music/catalog.ts"
import { auditionNotes, score } from "../src/music/score.ts"
import { session, setTrack, synthParams } from "../src/music/session.ts"
import { modes, pack, part, type Answer } from "../src/audio/desk.ts"
import { synthEvent } from "../src/audio/instruments.ts"
import { audioThread, module } from "./audio-thread.ts"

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
    const dsp = new WebAssembly.Instance(module).exports as unknown as {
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

// A desk that leaves the sound of a player as it is.
const open = { gain: 1, cutoff: 20000, ratio: 1 }
const neutral = { sum: 1, loudness: 1, volume: 1, width: 1 }
const song = session(true)
const stroke = (frame: number, pitch: number, seconds: number, channel = song.tracks.drums) =>
  synthEvent(channel, { at: 0, length: 1, pitch, velocity: 0.9 }, frame, seconds, 0, 0)

test("il processore ripete il giro sul fotogramma esatto e chiude il ducking", () => {
  const period = 60007,
    onset = 1003,
    frames = 3 * period + 48000
  let latency = 0
  const { tell, play, scope } = audioThread((answer) => {
    if (answer[0] === "ready") latency = answer[1]
  })
  const start = onset + latency
  // How much the second lap and the third one differ.
  function change(sound: Float32Array) {
    let change = 0
    for (let i = start + period; i < start + 2 * period; i++)
      change = Math.max(change, Math.abs(sound[i] - sound[i + period]))
    return change
  }

  // The kick is silent, and a voice on the other track gives way to it.
  const voice = { ...open, kick: 1, source: 1 }
  tell([
    "mix",
    pack({ ...neutral, pump: 0.8 }, [
      [0, { ...open, share: 1 }],
      [1, voice],
    ]),
    1,
  ])
  tell(["transport", 0, period, 24000, 1], ["voice", 1, 0, 1])
  tell(part(0, [stroke(onset, 36, 0.05)], { frame: 0, period, beat: 24000, mode: modes.gate }))
  const tone = (frame: number, count: number) =>
    Float32Array.from({ length: count }, (_, i) => 0.5 * Math.sin((2000 * Math.PI * (frame + i)) / period))
  const [ducked] = play(frames, (frame, count) => [[tone(frame, count)], []])
  const loudest = (at: number) => Math.max(...ducked.slice(start + at, start + at + 120).map(Math.abs))
  const level = loudest(period - 121)
  assert.ok(level > 0.4 && loudest(1200) < 0.3 * level, `${level} → ${loudest(1200)}`)
  assert.ok(change(ducked) < 1e-5, `ducking: ${change(ducked)}`)

  tell(["voice", 1, scope.currentFrame, 0], ["mix", pack(neutral, [[0, open]]), 1])
  play(96000)
  const frame = scope.currentFrame
  const kick = stroke(frame + onset, 36, 0.05)
  tell(part(0, [kick], { frame, period, beat: 24000, mode: modes.replace }))
  const [sound] = play(frames)
  // The averages that keep the lows in the centre look 3 ms ahead.
  assert.ok(sound.subarray(0, start).every((x) => Math.abs(x) < 2e-5) && Math.abs(sound[start]) > 1e-3)
  assert.ok(sound.some((x) => x > 0.1) && change(sound) < 1e-6, `giro: ${change(sound)}`)
})

test("il processore dice quando tace, e manda i livelli solo a chi guarda e finché suona", () => {
  const answers: Answer[] = []
  const { tell, play } = audioThread((answer) => answers.push(answer))
  const heard = () => answers.splice(0).map(([name, value]) => (name === "sounding" ? value : name))
  tell(["mix", pack(neutral, [[0, open]]), 1])
  play(48000)
  assert.deepEqual(heard(), ["ready"])
  const place = { period: 0, beat: 24000, mode: modes.replace }
  tell(part(0, [stroke(48000, 36, 0.05)], { ...place, frame: 48000 }))
  play(96000)
  assert.deepEqual(heard(), [true, false])

  tell(["measure", 1], part(0, [stroke(144000, 36, 0.05)], { ...place, frame: 144000 }))
  play(24000)
  const levels = answers.filter(([name]) => name === "meters")
  assert.ok(levels.length > 12 && levels.length < 16, `${levels.length} livelli in mezzo secondo`)
  const [left, right] = levels[0][1] as Float32Array
  assert.ok(left > 0.1 && right > 0.1)
  play(144000)
  answers.length = 0
  play(48000)
  assert.deepEqual(heard(), [])
})

test("un mix immediato vale dalla prima nota, finitura compresa", () => {
  // Mono, on a desk that has just been opened.
  const { tell, play } = audioThread()
  const place = { frame: 0, period: 0, beat: 24000, mode: modes.replace }
  tell(["mix", pack({ ...neutral, width: 0 }, [[0, open]]), 1], part(0, [stroke(0, 38, 0.2)], place))
  const [left, right] = play(9600)
  assert.ok(left.some((x) => Math.abs(x) > 0.01))
  assert.ok(same(left, right))
})

test("le viste seguono la memoria che cresce, senza una rottura nel suono", () => {
  const render = (grow: boolean) => {
    const { tell, play, processor } = audioThread(undefined, 48000, 1)
    const memory = processor.dsp.memory as WebAssembly.Memory
    const { byteLength } = memory.buffer
    tell(["mix", pack(neutral, [[0, open]]), 1])
    const place = { frame: 0, period: 0, beat: 24000, mode: modes.replace }
    tell(part(0, [stroke(100, 60, 0.3, song.tracks.piano)], place))
    const before = play(9600)[0]
    if (grow) {
      tell(["reserve", 64])
      assert.ok(memory.buffer.byteLength > byteLength)
    }
    return [before, play(9600)[0]]
  }
  const [still, grown] = [false, true].map(render)
  for (const [i, sound] of still.entries()) assert.ok(same(sound, grown[i]))
  assert.ok(still[1].some((x) => Math.abs(x) > 0.01))
})
