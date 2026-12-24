import { test } from "node:test"
import assert from "node:assert/strict"
import { Cleaner, type Block, type Cleaned } from "../src/voice/cleaning.ts"
import { detectNotes, quantize } from "../src/voice/melody.ts"
import { captureWindow, prepareRecording, resampleSpeech, SpeechGate } from "../src/voice/input.ts"
import { evidence } from "../src/voice/analysis.ts"
import { TakeMonitor, placeInLoop } from "../src/voice/monitor.ts"
import { session } from "../src/music/session.ts"
import { score } from "../src/music/score.ts"
import { drawField } from "../src/scene/field.ts"
import { Recorder } from "../src/voice/recorder.ts"
import { listen as hear, type Transcript } from "../src/voice/service.ts"
import type { Engine } from "../src/audio/engine.ts"
import { queue } from "../server/api.ts"
import { listen } from "../server/speech.ts"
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

test("l’anteprima riconosce le note con blocchi di ogni misura, anche più lunghi della sua finestra", () => {
  for (const [rate, size] of [
    [48000, 1024],
    [96000, 2048],
    [176400, 4096],
    [192000, 4096],
  ]) {
    const monitor = new TakeMonitor("lead", rate)
    const input = melody(rate)
    for (let i = 0; i < rate * 2; i += size)
      monitor.push({ at: i / rate, samples: input.subarray(i, i + size) }, session(), 0, 0)
    assert.deepEqual(
      monitor.part.notes.slice(0, 3).map((n) => n.pitch),
      pitches.slice(0, 3).map((p) => p + 12),
      `${rate}`,
    )
  }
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
    const audio = gate.push({ at: j * 0.02, samples })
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
    // It removes the music, here at once and beside everything else.
    Worker: class {
      onmessage?: (event: { data: Cleaned }) => void
      private cleaner!: Cleaner
      postMessage(message: Block | { rate: number }) {
        if ("rate" in message) this.cleaner = new Cleaner(message.rate)
        else this.onmessage?.({ data: this.cleaner.clean(message) })
      }
    },
    AudioWorkletNode: function () {
      return node()
    },
  })
  try {
    const sent: Float32Array[][] = [],
      phrases: Float32Array[] = [],
      early: AbortSignal[] = [],
      heard: (Promise<Transcript> | undefined)[] = []
    let finished = 0
    const nothing = () => {}
    const engine = { context, unlock: async () => context, withhold: nothing } as unknown as Engine
    const recorder = new Recorder(engine, {
      changed: nothing,
      error: assert.fail,
      cancelSpeech: nothing,
      unlocked: async () => {},
      take: nothing,
      piano: nothing,
      melody: nothing,
      phrase: (samples, _rate, _endAt, transcript) => {
        phrases.push(samples)
        heard.push(transcript)
      },
      listen: (_rate, signal) => {
        const parts: Float32Array[] = []
        sent.push(parts)
        early.push(signal)
        const text = String(early.length)
        return {
          push: (samples) => parts.push(samples),
          finish: async () => {
            finished++
            return { text, model: "", elapsedMs: 0 }
          },
        }
      },
    })
    await recorder.toggleListening()
    let frame = 0
    const say = (...blocks: Float32Array[][]) => {
      for (const samples of blocks.flat()) onChunk({ data: { at: (frame++ * 1024) / rate, samples } })
    }
    // It is sent while it is spoken, and its words are asked for in the pause.
    say(sound(0.5, 0.0004), sound(0.6, 0.15))
    assert.equal(early.length, 1)
    assert.ok(sent[0].length > 10)
    assert.equal(finished, 0)
    say(sound(0.45, 0.0004))
    assert.equal(finished, 1)
    assert.equal(early.length, 1)
    assert.equal(early[0].aborted, false)
    say(sound(0.4, 0.15))
    assert.equal(early[0].aborted, true)
    assert.equal(heard.length, 0)
    say(sound(0.9, 0.0004))
    assert.equal(early.length, 2)
    assert.equal(early[1].aborted, false)
    assert.equal((await heard[0])?.text, "2")
    assert.equal(finished, 2)
    // The second attempt starts again from the beginning of the phrase.
    const audio = Float32Array.from(sent[1].flatMap((part) => [...part]))
    assert.ok(audio.length > 1.4 * rate && audio.length < phrases[0].length)
    assert.deepEqual(audio, phrases[0].subarray(0, audio.length))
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
    // Switching the microphone off mid-word ends the phrase being sent.
    const before = heard.length
    say(sound(0.9, 0.0004), sound(0.4, 0.15))
    await recorder.toggleListening()
    assert.equal(heard.length, before + 1)
    assert.equal((await heard[before])?.text, String(early.length))
    assert.equal(early.at(-1)!.aborted, false)
  } finally {
    Object.defineProperty(globalThis, "navigator", saved)
  }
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

test("la voce parte mentre si parla verso il solo modello del server e i suoni descritti non diventano parole", async () => {
  type Sent = string | Uint8Array
  const sockets: FakeSocket[] = []
  class FakeSocket {
    static CONNECTING = 0
    static OPEN = 1
    readyState = 0
    sent: Sent[] = []
    onopen = () => {}
    onmessage = (_event: { data: string }) => {}
    onclose = () => {}
    url: string
    protocols: string[]
    constructor(url: string, protocols: string[]) {
      this.url = url
      this.protocols = protocols
      sockets.push(this)
    }
    send(data: Sent) {
      this.sent.push(data)
    }
    close() {
      this.readyState = 3
      this.onclose()
    }
    open() {
      this.readyState = 1
      this.onopen()
    }
    say(part: unknown) {
      this.onmessage({ data: JSON.stringify(part) })
    }
  }
  const saved = globalThis.WebSocket
  const savedFetch = globalThis.fetch
  Object.assign(globalThis, { WebSocket: FakeSocket })
  try {
    const pcm = Buffer.from(new Int16Array(50000).map((_, i) => i % 3000).buffer)
    const phrase = listen("chiave")
    const [socket] = sockets
    const url = new URL(socket.url)
    assert.equal(url.host, "ai-gateway.vercel.sh")
    assert.equal(url.searchParams.get("ai-model-id"), "google/gemini-transcribe-live-1")
    assert.ok(socket.protocols.includes("ai-gateway-auth.chiave"))
    // Audio spoken before the connection opens is kept, in order.
    phrase.push(pcm.subarray(0, 100))
    assert.equal(socket.sent.length, 0)
    socket.open()
    phrase.push(pcm.subarray(100))
    const words = phrase.finish()
    const audio = socket.sent.filter((data) => typeof data !== "string")
    const control = socket.sent.filter((data) => typeof data === "string").map((data) => JSON.parse(data))
    assert.deepEqual(control[0].inputAudioFormat, { type: "audio/pcm", rate: 16000 })
    assert.deepEqual(
      control.map((c) => c.type),
      ["transcription-stream.start", "transcription-stream.audio-done"],
    )
    assert.equal(typeof socket.sent[0], "string")
    assert.equal(typeof socket.sent.at(-1), "string")
    assert.ok(audio.every((data) => data.length <= 65536))
    assert.deepEqual(Buffer.concat(audio), pcm)
    socket.say({ type: "transcript-partial", text: "Mute" })
    socket.say({ type: "finish", text: " [Music] Mute the drums. ♪" })
    assert.equal(await words, "Mute the drums.")

    // Without a WebSocket the whole phrase goes over HTTPS, only once it is over.
    const posts: { url: string; init: RequestInit }[] = []
    let status = 200
    globalThis.fetch = async (url, init) => {
      posts.push({ url: String(url), init: init! })
      return Response.json({ text: "Mute the drums. [Music]" }, { status })
    }
    const refused = listen("chiave")
    refused.push(pcm.subarray(0, 70000))
    sockets[1].close()
    refused.push(pcm.subarray(70000))
    assert.equal(posts.length, 0)
    assert.equal(await refused.finish(), "Mute the drums.")
    assert.equal(posts.length, 1)
    assert.equal(posts[0].url, "https://ai-gateway.vercel.sh/v4/ai/transcription-model")
    const headers = new Headers(posts[0].init.headers)
    assert.equal(headers.get("authorization"), "Bearer chiave")
    assert.equal(headers.get("ai-model-id"), "google/gemini-transcribe-1")
    assert.equal(refused.model, "google/gemini-transcribe-1")
    const sent = JSON.parse(String(posts[0].init.body))
    assert.equal(sent.mediaType, "audio/wav")
    assert.deepEqual(Buffer.from(sent.audio, "base64").subarray(44), pcm)
    status = 401
    const denied = listen("chiave")
    const answer = denied.finish()
    sockets[2].close()
    await assert.rejects(answer, /AI key is invalid/)
    // A phrase hung up before connecting is not sent.
    const dropped = listen("chiave")
    const nothing = dropped.finish()
    dropped.close()
    await assert.rejects(nothing, /interrupted/)
    assert.equal(posts.length, 2)
    const cut = listen("chiave")
    sockets[4].open()
    sockets[4].say({ type: "error", error: { message: "dettaglio" } })
    await assert.rejects(cut.finish(), /did not process/)
    assert.throws(() => listen(""), /AI_GATEWAY_API_KEY/)
    assert.equal(sockets.length, 5)
  } finally {
    globalThis.WebSocket = saved
    globalThis.fetch = savedFetch
  }
})

test("il browser invia la frase a pezzi ordinati e un pezzo perso la annulla per intero", async (t) => {
  const posts: { query: URLSearchParams; bytes: number }[] = []
  let broken = false
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const query = new URLSearchParams(url.split("?")[1])
    await new Promise((resolve) => setTimeout(resolve, posts.length ? 0 : 20))
    posts.push({ query, bytes: (init.body as ArrayBuffer).byteLength })
    if (broken) return Response.json({ error: "interrotta" }, { status: 410 })
    return Response.json(query.has("end") ? { text: "ok" } : {})
  })
  const { signal } = new AbortController()
  const phrase = hear(48000, signal)
  for (let i = 0; i < 12; i++) phrase.push(new Float32Array(1024))
  assert.equal((await phrase.finish()).text, "ok")
  assert.deepEqual(
    posts.map(({ query }) => [query.has("start"), query.has("end")]),
    [
      [true, false],
      [false, false],
      [false, true],
    ],
  )
  assert.equal(new Set(posts.map(({ query }) => query.get("id"))).size, 1)
  assert.ok(Math.abs(posts.reduce((sum, p) => sum + p.bytes, 0) - (12 * 1024 * 2) / 3) < 8)
  broken = true
  const lost = hear(48000, signal)
  for (let i = 0; i < 12; i++) lost.push(new Float32Array(1024))
  await assert.rejects(lost.finish(), /interrotta/)
  assert.equal(posts.length, 4)
})
