import { test } from "node:test"
import assert from "node:assert/strict"
import { detectNotes, quantize } from "../src/voice/melody.ts"
import { captureWindow, intensity, prepareRecording, resampleSpeech, SpeechGate } from "../src/voice/input.ts"
import { evidence } from "../src/voice/analysis.ts"
import { TakeMonitor, placeInLoop } from "../src/voice/monitor.ts"
import { session } from "../src/music/session.ts"
import { score } from "../src/music/score.ts"
import { drawField } from "../src/scene/field.ts"
import { Recorder } from "../src/voice/recorder.ts"
import { composeAhead, generate, type Transcript } from "../src/voice/service.ts"
import type { Engine } from "../src/audio/engine.ts"
import { queue } from "../server/api.ts"
import { melody, pitches } from "./sung-input.ts"

test("dodici note sintetiche con vibrato conservano ritmo e altezze in due frequenze di campionamento", () => {
  for (const rate of [44100, 48000]) {
    const input = melody(rate)
    const raw = detectNotes(input, rate)
    assert.ok(evidence(raw))
    assert.deepEqual(
      raw.map((n) => Math.round(n.midi)),
      pitches,
    )
    const part = quantize(raw, session(), "lead")
    assert.deepEqual(
      part.map((n) => n.pitch),
      pitches.map((p) => p + 12),
    )
    assert.deepEqual(
      part.map((n) => n.at),
      pitches.map((_, i) => i),
    )
    const offset = placeInLoop(part, 11, 16)
    assert.equal(offset[0].pitch, part[5].pitch)
    assert.equal(offset.at(-1)?.pitch, part[4].pitch)
    assert.equal(part[0].at, 0)
    assert.ok(part.every((n) => n.length > 0 && n.length <= 1))
  }
})

test("l’anteprima disegna le note prima del termine e non scrive nella sessione", () => {
  const song = session()
  const capture = new TakeMonitor("lead", 48000)
  const input = melody()
  for (let i = 0; i < 48000 * 3; i += 1024)
    capture.push({ at: i / 48000, samples: input.subarray(i, i + 1024) }, song, 0, 0)
  assert.ok(capture.part.notes.length >= 5)
  let shapes = 0
  drawField(
    { song },
    score(song),
    5,
    16 / 9,
    (_, id) => {
      assert.equal(id, "lead")
      shapes++
    },
    capture.part,
  )
  assert.ok(shapes > 0)
  assert.deepEqual(song, session())
  drawField({ song }, score(song), 5, 16 / 9, () =>
    assert.fail("Una presa scartata non deve rimanere in scena"),
  )
})

test("accenti ripetuti su una nota producono accordi di piano nelle battute successive", () => {
  const pulse = [0, 0.375, 0.75, 1.25, 1.5].map((start) => ({
    start,
    end: start + 0.14,
    midi: 62,
    level: 0.9,
  }))
  const part = quantize(pulse, session(true), "piano")
  assert.equal(part.filter((n) => n.at === 0).length, 4)
  assert.deepEqual([...new Set(part.filter((n) => n.at < 4).map((n) => n.at))], [0, 0.75, 1.5, 2.5, 3])
  assert.equal(part.filter((n) => n.at === 12).length, 3)
})

test("il rilevatore conserva l’attacco, chiude la frase e ignora il silenzio", () => {
  const rate = 48000,
    gate = new SpeechGate(rate),
    out: Float32Array[] = []
  for (let j = 0; j < 90; j++) {
    const samples = new Float32Array(960).fill(j >= 20 && j < 44 ? 0.15 : 0.0002)
    const audio = gate.push({ at: j * 0.02, samples }, intensity(samples))
    if (audio) out.push(audio)
  }
  assert.equal(out.length, 1)
  assert.ok(out[0].findIndex((x) => x > 0.1) > rate * 0.18)
  assert.ok(out[0].filter((x) => x > 0.1).length === 24 * 960)
  assert.equal(resampleSpeech(out[0], rate).length, Math.floor(out[0].length / 3))
  assert.equal(gate.flush(), undefined)
  assert.throws(() => prepareRecording(new Float32Array(rate), rate))
  const sparse = captureWindow(
    [
      { at: 0, samples: Float32Array.of(1, 2, 3, 4) },
      { at: 0.6, samples: Float32Array.of(5, 6, 7) },
    ],
    10,
    0.1,
    0.7,
  )
  assert.deepEqual([...sparse], [2, 3, 4, 0, 0, 5, 6])
})

const rate = 48000
const sound = (seconds: number, level: number) =>
  Array.from({ length: Math.round((seconds * rate) / 1024) }, () => new Float32Array(1024).fill(level))

test("l’anticipo contiene la stessa voce e ha la stessa durata della frase confermata", () => {
  for (const pause of [0.2, 0.5]) {
    const gate = new SpeechGate(rate)
    let preview: Float32Array | undefined, phrase: Float32Array | undefined
    const input = [
      ...sound(0.5, 0.0004),
      ...sound(0.6, 0.15),
      ...sound(pause, 0.0004),
      ...sound(0.5, 0.12),
      ...sound(0.8, 0.0004),
    ]
    let starts = 0
    for (const [i, samples] of input.entries()) {
      phrase ??= gate.push({ at: (i * 1024) / rate, samples }, intensity(samples))
      if (!gate.pausing) {
        if (!phrase) preview = undefined
      } else if (!preview) {
        preview = gate.preview()
        starts++
      }
    }
    assert.ok(preview && phrase)
    // Only the longer pause looks like an ending, and it is discarded.
    assert.equal(starts, pause > 0.3 ? 2 : 1)
    assert.equal(preview.length, phrase.length)
    assert.deepEqual(preview, phrase)
  }
})

test("una pausa breve non invia mezza frase e una frase confermata è riconosciuta una volta sola", async () => {
  let onChunk: (event: { data: unknown }) => void = () => {}
  const node = () => ({
    connect: (next: unknown) => next,
    disconnect() {},
    port: {
      postMessage() {},
      close() {},
      set onmessage(fn: typeof onChunk) {
        onChunk = fn
      },
    },
  })
  const context = {
    sampleRate: rate,
    currentTime: 9,
    audioWorklet: { addModule: async () => {} },
    createMediaStreamSource: node,
  }
  const saved = Object.getOwnPropertyDescriptor(globalThis, "navigator")!
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } },
  })
  Object.assign(globalThis, {
    AudioWorkletNode: function () {
      return node()
    },
  })
  try {
    const early: AbortSignal[] = [],
      heard: (Promise<Transcript> | undefined)[] = []
    let onsets = 0
    const nothing = () => {}
    const recorder = new Recorder({ context, unlock: async () => context } as unknown as Engine, {
      changed: nothing,
      error: assert.fail,
      cancelSpeech: nothing,
      take: nothing,
      piano: nothing,
      melody: nothing,
      phrase: (_samples, _rate, _endAt, transcript) => heard.push(transcript),
      speaking: () => onsets++,
      pausing: async (_samples, _rate, signal) => {
        early.push(signal)
        return { text: String(early.length), model: "", elapsedMs: 0 }
      },
    })
    await recorder.toggleListening()
    let frame = 0
    const say = (...blocks: Float32Array[][]) => {
      for (const samples of blocks.flat()) onChunk({ data: { at: (frame++ * 1024) / rate, samples } })
    }
    say(sound(0.5, 0.0004), sound(0.6, 0.15), sound(0.45, 0.0004))
    assert.equal(early.length, 1)
    assert.equal(early[0].aborted, false)
    say(sound(0.4, 0.15))
    assert.equal(early[0].aborted, true)
    assert.equal(heard.length, 0)
    say(sound(0.9, 0.0004))
    assert.equal(onsets, 1)
    assert.equal(early.length, 2)
    assert.equal(early[1].aborted, false)
    assert.equal((await heard[0])?.text, "2")
    say(sound(0.6, 0.15), sound(0.45, 0.0004))
    recorder.cancel()
    assert.equal(early.length, 3)
    assert.equal(early[2].aborted, true)
    assert.equal(heard.length, 1)
    // The 14 s limit falls on the first chunk after a pause.
    await recorder.toggleListening()
    const [loud] = sound(0.0214, 0.15)
    say(sound(0.5, 0.0004), [loud])
    const first = frame
    say(sound(13.55, 0.15))
    while (((frame - first) * 1024) / rate <= 14) say(sound(0.0214, 0.0004))
    assert.equal(early[3].aborted, false)
    assert.equal(heard.length, 1)
    say([loud])
    assert.equal(heard.length, 2)
    assert.equal(early[3].aborted, true)
    assert.equal(heard[1], undefined)
  } finally {
    Object.defineProperty(globalThis, "navigator", saved)
  }
})

test("una risposta anticipata vale solo per le stesse parole e lo stesso brano", async (t) => {
  const sent: { state: string; signal: AbortSignal }[] = []
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    init.signal!.throwIfAborted()
    const { state } = JSON.parse(init.body as string)
    sent.push({ state, signal: init.signal! })
    await new Promise((resolve) => setTimeout(resolve, 2))
    init.signal!.throwIfAborted()
    return Response.json({ edits: [state] })
  })
  const { signal } = new AbortController()
  composeAhead("più veloce", "bpm 100", "local", signal)
  assert.deepEqual((await generate("più veloce", "bpm 100", "local", signal)).edits, ["bpm 100"])
  assert.equal(sent.length, 1)
  await generate("più veloce", "bpm 100", "local", signal)
  assert.equal(sent.length, 2, "Una risposta non si riusa per un secondo comando")
  composeAhead("più veloce", "bpm 100", "local", signal)
  assert.deepEqual((await generate("più veloce", "bpm 120", "local", signal)).edits, ["bpm 120"])
  assert.equal(sent.length, 4)
  assert.equal(sent[2].signal.aborted, true)
  const resumed = new AbortController()
  composeAhead("più", "bpm 120", "local", resumed.signal)
  resumed.abort()
  assert.deepEqual((await generate("più", "bpm 120", "local", signal)).edits, ["bpm 120"])
  assert.equal(sent.length, 6)
})

test("una risposta anticipata che fallisce mostra l’errore senza ripetere la richiesta", async (t) => {
  let sent = 0
  t.mock.method(globalThis, "fetch", async () => {
    sent++
    return new Response(JSON.stringify({ error: "Troppo lungo" }), { status: 500 })
  })
  const { signal } = new AbortController()
  composeAhead("più veloce", "brano", "local", signal)
  await assert.rejects(generate("più veloce", "brano", "local", signal), /Troppo lungo/)
  assert.equal(sent, 1)
})

test("una richiesta annullata libera subito il posto in coda senza essere eseguita", async () => {
  const schedule = queue()
  const { signal } = new AbortController()
  let finish: (text: string) => void = () => {}
  const first = schedule(signal, () => new Promise<string>((resolve) => (finish = resolve)))
  const cancelled = Array.from({ length: 3 }, () => {
    const controller = new AbortController()
    const job = schedule(controller.signal, async () => assert.fail("Richiesta annullata"))
    return { controller, job: assert.rejects(job, { name: "AbortError" }) }
  })
  assert.throws(() => schedule(signal, async () => ""), RangeError)
  for (const { controller } of cancelled) controller.abort()
  const last = [1, 2, 3].map((n) => schedule(signal, async () => n))
  assert.throws(() => schedule(signal, async () => 4), RangeError)
  await new Promise((resolve) => setTimeout(resolve))
  finish("fine")
  assert.equal(await first, "fine")
  assert.deepEqual(await Promise.all(last), [1, 2, 3])
  await Promise.all(cancelled.map((c) => c.job))
  assert.equal(await schedule(signal, async () => 5), 5)
})
