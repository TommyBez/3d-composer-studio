import { test } from "node:test"
import assert from "node:assert/strict"
import { connectMic, intensity, musicalInput, SpeechGate, type Chunk } from "../src/voice/input.ts"
import { Cleaner, receiver } from "../src/voice/cleaning.ts"
import { blockSize, EchoCanceller, type Heard } from "../src/voice/echo.ts"
import { Recorder } from "../src/voice/recorder.ts"
import type { Engine } from "../src/audio/engine.ts"
import { drySynth } from "../scripts/dry-synth.ts"
import { session, type PlayedRole } from "../src/music/session.ts"
import { score } from "../src/music/score.ts"
import { applyEdits, playBand } from "../src/music/edits.ts"
import { frequency } from "../src/music/theory.ts"
import { singer } from "./sung-input.ts"

const rate = 48000

const band: PlayedRole[] = ["drums", "bass", "piano", "harmony"]
// A loop as it leaves the studio, at the level of a normal mix.
function music(seconds: number, rate = 48000, layers = band, song = session(true)) {
  const part = score(song)
  const played = [new Float32Array(seconds * rate), new Float32Array(seconds * rate)]
  for (const id of layers) {
    const dry = drySynth(song, id, part[id], (16 * 60) / song.bpm, rate)
    const side = id === "piano" ? 0.18 : 0.3
    for (let i = 0; i < played[0].length; i++) {
      played[0][i] += side * dry[0][i % dry[0].length]
      played[1][i] += 0.3 * dry[1][i % dry[1].length]
    }
  }
  return played
}

function noise(seed: number) {
  return () => (seed = (seed * 16807) % 2147483647) / 1073741824 - 1
}

// Small speakers that saturate, heard with some reflections after the latency.
function speakers(played: Float32Array[], latency: number, rate = 48000, seed = 7) {
  const random = noise(seed)
  const echo = new Float32Array(played[0].length)
  for (const side of played) {
    const sound = side.map((x) => 2 * Math.tanh(x))
    for (let n = 0; n < 160; n++) {
      const level = n ? 0.05 * random() * Math.exp(-n / 35) : 0.35
      const delay = Math.round((latency + n * 0.00085) * rate)
      for (let i = delay; i < echo.length; i++) echo[i] += level * sound[i - delay]
    }
  }
  return echo
}

function voiceAt(seconds: number, at: number, duration: number, level: number, rate = 48000) {
  const voice = new Float32Array(seconds * rate)
  voice.set(singer(rate).subarray(0, duration * rate), at * rate)
  return voice.map((x) => x * level)
}

// Spoken words: about four syllables a second with a falling pitch, a hiss or
// a silence before each vowel, and a longer pause every five.
function speech(duration: number, level: number) {
  const pcm = new Float32Array(Math.round(duration * rate))
  const random = noise(23)
  const vowels = [
    [730, 1090, 2440],
    [390, 1990, 2550],
    [570, 840, 2410],
  ]
  let phase = 0,
    previous = 0
  for (let i = 0; i < pcm.length; i++) {
    const t = i / rate
    const syllable = Math.floor(t / 0.24)
    const u = t - syllable * 0.24
    const hz = 150 - 25 * (t / duration) + 12 * Math.sin(syllable * 2)
    phase += (2 * Math.PI * hz) / rate
    const x = random()
    if (syllable % 6 === 5) continue
    if (u < 0.06) pcm[i] = syllable % 2 ? 0.25 * (x - previous) * Math.sin((Math.PI * u) / 0.06) : 0
    else
      for (let h = 1; h * hz < 4000; h++) {
        const near = vowels[syllable % 3].map((f) => 1 / (1 + ((h * hz - f) / 90) ** 2))
        const envelope = Math.min(1, (u - 0.06) / 0.02, (0.24 - u) / 0.03)
        pcm[i] += envelope * (0.03 + near[0] + near[1] + near[2]) * Math.sin(h * phase) * h ** -0.5
      }
    previous = x
  }
  const scale = level / intensity(pcm)
  return pcm.map((x) => x * scale)
}

// Someone humming exactly the notes that are playing, an octave below, or in
// the same octave with a voice that is almost a pure tone.
function humming(seconds: number, id: PlayedRole, level: number, pure = false) {
  const song = session(true)
  const pcm = new Float32Array(seconds * rate)
  let phase = 0
  for (const { at, length, pitch } of score(song)[id]) {
    const from = Math.round(((at * 60) / song.bpm) * rate)
    const count = ((length * 60) / song.bpm) * rate
    if (!pure) phase = 0
    for (let i = 0; i < count && from + i < pcm.length; i++) {
      const vibrato = pure ? 0.2 * Math.sin((2 * Math.PI * 5 * i) / rate) : 0
      for (let h = 1; h < 6; h++)
        pcm[from + i] +=
          ((level * Math.min(1, i / 1500, (count - i) / 1500)) / h ** (pure ? 3 : 1)) * Math.sin(h * phase)
      phase += (2 * Math.PI * frequency(pitch - (pure ? 0 : 12) + vibrato)) / rate
    }
  }
  return pcm
}

// Everything that happens between the microphone and the commands.
function listen(
  played: Float32Array[],
  echo: Float32Array,
  voice = new Float32Array(echo.length),
  rate = 48000,
  canceller = new EchoCanceller(rate),
  input = (_chunk: Chunk) => {},
) {
  const size = blockSize(rate)
  const random = noise(11)
  const gate = new SpeechGate(rate)
  const phrases: { from: number; to: number }[] = []
  const heard: Float32Array[] = []
  const left = new Float32Array(echo.length)
  for (let k = 0; k + size <= echo.length; k += size) {
    const mic = echo.slice(k, k + size).map((x, i) => x + voice[k + i] + 0.0005 * random())
    const [l, r] = played.map((side) => side.subarray(k, k + size))
    const chunk = Object.assign(canceller.process(mic, l, r), { at: k / rate })
    heard.push(chunk.samples)
    input(chunk)
    const phrase = gate.push(chunk)
    const to = (k + size) / rate
    if (phrase) phrases.push({ from: to - phrase.length / rate, to })
  }
  // Only now, because the last moments are corrected when the music is found.
  heard.forEach((samples, n) => samples.forEach((x, i) => (left[n * size + i] = x - voice[n * size + i])))
  const level = (x: Float32Array, from: number, to: number) =>
    20 * Math.log10(intensity(x.subarray(from * rate, to * rate)))
  return {
    canceller,
    phrases,
    left,
    // What is left of the music, or what has been added to the voice, in dB.
    removed: (from: number, to: number) => level(left, from, to) - level(echo, from, to),
    error: (from: number, to: number) => level(left, from, to) - level(voice, from, to),
  }
}

test("la musica degli altoparlanti sparisce dal microfono, non diventa un comando e lascia intatta la voce", () => {
  const played = music(12)
  const { phrases, removed, error } = listen(played, speakers(played, 0.04), voiceAt(12, 6, 5, 0.5))
  assert.ok(removed(3, 5.9) < -16)
  assert.ok(error(6.5, 11) < -16)
  assert.equal(phrases.length, 1)
  assert.ok(phrases[0].from > 5.5 && phrases[0].to > 11)
})

// The browser may declare no latency at all, so none is given here.
for (const [device, latency, rate] of [
  ["Bluetooth", 0.3, 48000],
  ["a 96 kHz", 0.05, 96000],
  ["televisore", 2, 48000],
] as const)
  test(`dopo un silenzio in cuffia la musica viene tolta anche con altoparlanti ${device}`, () => {
    const played = music(11, rate)
    const echo = speakers(played, latency, rate).fill(0, 0, 2 * rate)
    const { phrases, removed, error } = listen(played, echo, voiceAt(11, 7, 2, 1, rate), rate)
    assert.ok(removed(6, 7) < -8, `${removed(6, 7)}`)
    assert.ok(error(7, 9) < -8, `${error(7, 9)}`)
    // At most one short piece of music may pass before it is recognised.
    const last = phrases.pop()!
    assert.ok(last.from > 6.5 && last.to < 10)
    assert.ok(phrases.length < 2 && phrases.every(({ from, to }) => to < 4.5 && to - from < 2.7))
  })

for (const change of ["alzare il volume", "spostare il computer"])
  test(`${change} non crea comandi e la voce si sente ancora`, () => {
    const played = music(14)
    const echo = speakers(played, 0.04)
    if (change === "alzare il volume") for (let i = 5 * rate; i < echo.length; i++) echo[i] *= 2
    else echo.set(speakers(played, 0.045, rate, 99).subarray(5 * rate), 5 * rate)
    const { phrases, removed } = listen(played, echo, voiceAt(14, 10, 2, 1))
    assert.ok(removed(8, 10) < -7, `${removed(8, 10)}`)
    assert.equal(phrases.length, 1)
    assert.ok(phrases[0].from > 9.5 && phrases[0].to < 13)
  })

test("con le cuffie parole e canto all’unisono con la melodia arrivano identici", () => {
  for (const hum of [false, true]) {
    const played = music(7, rate, hum ? ["lead"] : band)
    const voice = hum ? humming(7, "lead", 0.05) : new Float32Array(7 * rate)
    const words = hum ? [] : [1, 4.5]
    for (const at of words) voice.set(speech(1.6, 0.03), at * rate)
    const { left, phrases } = listen(played, new Float32Array(7 * rate), voice)
    // Only the noise of the microphone, in every single sample.
    assert.ok(left.every((x) => Math.abs(x) < 0.00051))
    if (!hum) assert.equal(phrases.length, 2)
    for (const [i, at] of words.entries())
      assert.ok(phrases[i].from < at && phrases[i].to > at + 1.6 && phrases[i].to < at + 2.6)
  }
})

test("sugli altoparlanti i comandi arrivano interi, anche detti mentre la musica comincia", () => {
  const played = music(9)
  for (const side of played) side.fill(0, 0, 2 * rate)
  const echo = speakers(played, 0.04)
  const scale = 0.04 / intensity(echo.subarray(2 * rate))
  const voice = new Float32Array(9 * rate)
  const said = [1.2, 5.5]
  for (const at of said) voice.set(speech(1.8, 0.05), at * rate)
  const { left, phrases, error } = listen(
    played,
    echo.map((x) => x * scale),
    voice,
  )
  assert.equal(phrases.length, 2)
  for (const [i, at] of said.entries()) {
    assert.ok(phrases[i].from < at && phrases[i].to > at + 1.8)
    // Over the very first notes some of the music may still be heard.
    assert.ok(error(at, at + 1.8) < (i ? -12 : -5), `${error(at, at + 1.8)}`)
    let gain = 0,
      power = 0
    for (let k = at * rate; k < (at + 1.8) * rate; k++) {
      gain += (left[k] + voice[k]) * voice[k]
      power += voice[k] ** 2
    }
    assert.ok(Math.abs(20 * Math.log10(gain / power)) < 1, `${gain / power}`)
  }
})

test("una sola parola detta piano sulle prime note arriva come comando", () => {
  const played = music(4)
  for (const side of played) {
    side.copyWithin(rate, 0)
    side.fill(0, 0, rate)
  }
  const sound = speakers(played, 0.06)
  const scale = 0.03 / intensity(sound.subarray(rate))
  const echo = sound.map((x) => x * scale)
  for (const at of [1.1, 2]) {
    const voice = new Float32Array(4 * rate)
    voice.set(speech(0.45, 0.03), at * rate)
    const { phrases } = listen(played, echo, voice)
    assert.equal(phrases.length, 1)
    assert.ok(phrases[0].from < at && phrases[0].to > at + 0.45, `${at}`)
  }
})

for (const [name, level, later] of [
  ["a basso volume", 0.012, 1],
  ["dopo un calo di 12 dB", 0.08, 0.25],
] as const)
  test(`poche note di un Rhodes da solo ${name} vengono tolte e non diventano comandi`, () => {
    const played = music(12, rate, ["piano"], playBand(applyEdits(session(), ["style Soul"]).song))
    const echo = speakers(played, 0.06)
    const scale = level / intensity(echo)
    for (let i = 0; i < echo.length; i++) echo[i] *= scale * (i < 6 * rate ? 1 : later)
    const { phrases, removed } = listen(played, echo)
    assert.ok(removed(1, 5) < -6, `${removed(1, 5)}`)
    assert.ok(removed(7, 12) < -10, `${removed(7, 12)}`)
    assert.ok(phrases.length < 2, `${phrases.length}`)
  })

for (const [name, style, id, latency] of [
  ["la melodia Soul", "Soul", "lead", 0.04],
  ["il piano R&B", "R&B", "piano", 0.13],
] as const)
  test(`${name} senza altri strumenti non diventa mai un comando`, () => {
    const played = music(10, rate, [id], playBand(applyEdits(session(), [`style ${style}`]).song))
    const echo = speakers(played, latency)
    const scale = 0.03 / intensity(echo)
    const { phrases } = listen(
      played,
      echo.map((x) => x * scale),
    )
    assert.deepEqual(phrases, [])
  })

test("un assolo si impara di nuovo quando il computer si sposta, senza mai aggiungere altra musica", () => {
  const played = music(9, rate, ["lead"], playBand(applyEdits(session(), ["style Soul"]).song))
  const echo = speakers(played, 0.05, rate, 21)
  const scale = 0.03 / intensity(echo)
  echo.set(speakers(played, 0.09, rate, 26).subarray(5 * rate), 5 * rate)
  const { removed } = listen(
    played,
    echo.map((x) => x * scale),
  )
  assert.ok(removed(6, 7) < -4, `${removed(6, 7)}`)
  assert.ok(removed(8, 9) < -8, `${removed(8, 9)}`)
})

test("un comando finisce in tempo anche se microfono e altoparlanti non hanno lo stesso orologio", () => {
  const played = music(12, rate, band, playBand(applyEdits(session(), ["style Epic"]).song))
  const sound = speakers(played, 0.05)
  const scale = 0.03 / intensity(sound)
  // Fifty parts in a million: they part by a sample about every half a second.
  const echo = sound.map((_, i) => {
    const at = i * (1 - 5e-5)
    const n = Math.floor(at)
    return scale * (sound[n] + (at - n) * ((sound[n + 1] ?? 0) - sound[n]))
  })
  const voice = new Float32Array(12 * rate)
  voice.set(speech(1.2, 0.03), 8 * rate)
  const { phrases } = listen(played, echo, voice)
  assert.equal(phrases.length, 1)
  assert.ok(phrases[0].from < 8 && phrases[0].to > 9.2 && phrases[0].to < 11, `${phrases[0].to}`)
})

test("i primi istanti di musica corretti nella ripresa non hanno scatti tra un blocco e l’altro", () => {
  const played = music(4, rate, band, playBand(applyEdits(session(), ["style Soul"]).song))
  const echo = speakers(played, 0.05, rate, 21)
  const scale = 0.03 / intensity(echo)
  const { left } = listen(
    played,
    echo.map((x) => x * scale),
  )
  const bend = (i: number) => Math.abs(left[i - 1] - 2 * left[i] + left[i + 1])
  for (let end = 1024; end < 3 * rate; end += 1024) {
    let around = 0.004
    for (let i = end - 200; i < end + 200; i++)
      if (i < end - 2 || i > end + 1) around = Math.max(around, bend(i))
    assert.ok(Math.max(bend(end - 1), bend(end)) < 1.5 * around, `${end / rate}`)
  }
})

test("chi canticchia note quasi pure all’unisono in cuffia si sente per intero", () => {
  const played = music(9, rate, ["lead"])
  const voice = humming(9, "lead", 0.05, true)
  const { left } = listen(played, new Float32Array(9 * rate), voice)
  let kept = 0,
    sung = 0
  for (let k = 0; k + 1024 <= voice.length; k += 1024) {
    const level = intensity(voice.subarray(k, k + 1024))
    if (level < 0.01) continue
    sung++
    const heard = voice.slice(k, k + 1024).map((x, i) => x + left[k + i])
    if (intensity(heard) > level * 0.5) kept++
  }
  assert.ok(kept > 0.95 * sung, `${kept} ${sung}`)
})

test("la trascrizione riceve gli stessi campioni della frase finale, anche se la musica comincia nel mezzo", async () => {
  const played = music(8)
  for (const side of played) side.fill(0, 0, 2 * rate)
  const echo = speakers(played, 0.06)
  const scale = 0.04 / intensity(echo.subarray(2 * rate))
  const voice = new Float32Array(8 * rate)
  for (const at of [1.2, 5]) voice.set(speech(1.8, 0.05), at * rate)
  const phrases: { data: Float32Array; heard?: Promise<unknown> }[] = []
  let corrected = 0
  const recorder = new Recorder({ context: { sampleRate: rate, currentTime: 0 } } as unknown as Engine, {
    changed() {},
    error: assert.fail,
    cancelSpeech() {},
    unlocked: async () => {},
    take() {},
    piano() {},
    melody() {},
    phrase: (data, _rate, _endAt, heard) => phrases.push({ data, heard }),
    listen: () => {
      const sent: Float32Array[] = []
      return {
        push: (samples) => sent.push(samples.slice()),
        finish: async () => sent.flatMap((samples) => [...samples]) as never,
      }
    },
  })
  // What the microphone would call, without opening one.
  const inside = recorder as unknown as { gate: SpeechGate; input: (chunk: Chunk) => void }
  recorder.listening = true
  inside.gate = new SpeechGate(rate)
  listen(
    played,
    echo.map((x) => x * scale),
    voice,
    rate,
    new EchoCanceller(rate),
    (chunk) => {
      if (chunk.corrected) corrected++
      inside.input(chunk)
    },
  )
  assert.ok(corrected > 0)
  assert.equal(phrases.length, 2)
  for (const { data, heard } of phrases) {
    const sent = (await heard) as number[]
    assert.ok(sent.length > 0 && sent.length <= data.length)
    assert.ok(sent.every((x, i) => x === data[i]))
  }
})

for (const [name, alone] of [
  ["una sola melodia", "lead"],
  ["il solo basso", "bass"],
] as const)
  test(`${name} non blocca il filtro, che toglie subito anche il resto della band`, () => {
    const solo = music(5, rate, [alone]),
      all = music(9)
    const played = all.map((side, ear) => side.map((x, i) => solo[ear][i] ?? x))
    const { removed } = listen(played, speakers(played, 0.04))
    // Every new note of a solo has to be learnt.
    assert.ok(removed(1, 5) < -4, `${removed(1, 5)}`)
    assert.ok(removed(8, 9) < -16, `${removed(8, 9)}`)
  })

test("una voce forte non fa mai tornare la musica nella ripresa, nemmeno per un istante", () => {
  const played = music(12)
  const echo = speakers(played, 0.04)
  const { left, error } = listen(played, echo, voiceAt(12, 4, 7, 1.5))
  assert.ok(error(4, 11) < -24, `${error(4, 11)}`)
  let loudest = 0,
    step = 0
  for (let k = 4 * rate; k < 11 * rate; k += 1024) {
    const block = intensity(echo.subarray(k, k + 1024))
    if (block > 0.02) loudest = Math.max(loudest, intensity(left.subarray(k, k + 1024)) / block)
  }
  for (let i = 4 * rate; i < 11 * rate; i++) step = Math.max(step, Math.abs(left[i] - left[i - 1]))
  assert.ok(loudest < 0.4, `${loudest}`)
  assert.ok(step < 0.065, `${step}`)
})

test("la stanza imparata vale ancora quando il microfono si riapre", () => {
  const played = music(6)
  const echo = speakers(played, 0.3)
  const { canceller } = listen(played, echo)
  const again = listen(played, echo, undefined, rate, new EchoCanceller(rate, canceller))
  assert.ok(again.removed(0.4, 1.4) < -14, `${again.removed(0.4, 1.4)}`)
})

test("riaprire il microfono sulla musica non crea una frase e non perde un comando detto subito", () => {
  const played = music(10)
  const echo = speakers(played, 0.12)
  const { canceller } = listen(played, echo)
  // The echo of what was played before is still arriving, but only the past
  // filter ever knew what it was.
  const from = 6 * rate
  const reopen = (voice?: Float32Array<ArrayBuffer>, silent = 0) => {
    const now = played.map((side) => side.slice(from).fill(0, 0, silent * rate))
    const room = echo.slice(from).fill(0, 0, silent * rate)
    return listen(now, room, voice, rate, new EchoCanceller(rate, canceller)).phrases
  }
  assert.deepEqual(reopen(), [])
  const voice = new Float32Array(echo.length - from)
  voice.set(speech(1.5, 0.05), 0.4 * rate)
  for (const silent of [0, 0.4]) {
    const phrases = reopen(voice, silent)
    assert.equal(phrases.length, 1)
    assert.ok(phrases[0].from < 0.45, `${phrases[0].from}`)
  }
})

test("la musica che resta non apre e non tiene aperta una frase, una voce più forte sì", () => {
  const size = 1024
  const push = (gate: SpeechGate, from: number, seconds: number, level: number) => {
    for (let at = from; at < from + seconds; at += size / rate)
      if (gate.push({ at, samples: new Float32Array(size).fill(level), masking: 0.06 })) return at
  }
  const gate = new SpeechGate(rate)
  assert.equal(push(gate, 0, 2, 0.05), undefined)
  assert.equal(gate.voiced, false)
  assert.equal(push(gate, 2, 1, 0.12), undefined)
  assert.equal(gate.voiced, true)
  assert.ok(push(gate, 3, 2, 0.05)! < 3.7)
})

test("una frase aperta dalla musica sparisce quando la musica viene riconosciuta", () => {
  const gate = new SpeechGate(rate)
  const chunks: Chunk[] = Array.from({ length: 20 }, (_, i) => ({
    at: (i * 1024) / rate,
    samples: new Float32Array(1024).fill(0.05),
  }))
  for (const chunk of chunks) gate.push(chunk)
  assert.equal(gate.voiced, true)
  for (const chunk of chunks) chunk.level = 0
  gate.push({ at: (20 * 1024) / rate, samples: new Float32Array(1024) })
  assert.equal(gate.voiced, false)
  assert.equal(gate.flush(), undefined)
})

test("senza musica il microfono passa intatto e senza ritardo", () => {
  const canceller = new EchoCanceller(rate)
  const input = singer(rate).subarray(0, 1024)
  for (const silence of [undefined, new Float32Array(1024)]) {
    assert.equal(canceller.process(input, silence).samples, input)
  }
})

test("le correzioni raggiungono i blocchi già consegnati anche dal worker", () => {
  const seconds = 6
  const played = music(seconds)
  const echo = speakers(played, 0.09)
  const voice = voiceAt(seconds, 1, 3, 0.4)
  const size = blockSize(rate)
  const direct = new EchoCanceller(rate)
  const worker = new Cleaner(rate)
  const expected: Heard[] = []
  const received: Chunk[] = []
  const receive = receiver((chunk) => received.push(chunk))
  let corrections = 0
  for (let k = 0; k + size <= echo.length; k += size) {
    const mic = echo.slice(k, k + size).map((x, i) => x + voice[k + i])
    const [left, right] = played.map((side) => side.slice(k, k + size))
    expected.push(direct.process(mic, left, right))
    if (expected.at(-1)!.corrected) corrections++
    receive(structuredClone(worker.clean({ at: k / rate, samples: mic, left, right })))
  }
  assert.ok(corrections)
  assert.deepEqual(
    received.map(({ at: _, ...heard }) => heard),
    expected,
  )
})

test("il microfono si apre senza elaborazioni da telefonata e mai su una cuffia Bluetooth se ce n’è un altro", async () => {
  const input = (deviceId: string, label: string) =>
    ({ kind: "audioinput", deviceId, label }) as MediaDeviceInfo
  const own = input("mac", "MacBook Pro Microphone (Built-in)")
  const pods = input("pods", "AirPods Pro (Bluetooth)")
  const chosen = input("default", "Default - AirPods Pro (Bluetooth)")
  assert.equal(musicalInput([chosen, pods, own]), "mac")
  assert.equal(musicalInput([input("default", "Default - " + own.label), pods, own]), undefined)
  assert.equal(musicalInput([chosen, pods]), undefined)
  assert.equal(musicalInput([input("", "")]), undefined)
  for (const [headset, other] of [
    ["Headset (AirPods Pro) (Bluetooth)", "Microphone Array (Realtek(R) Audio)"],
    ["AirPods Pro (Bluetooth)", "Yeti Stereo Microphone (046d:0ab7)"],
    ["AirPods Pro (Bluetooth)", "Studio Display Microphone (05ac:1114)"],
    ["WH-1000XM4", "MacBook Pro Microphone"],
    ["Galaxy Buds2 Pro", "USB Audio Device"],
  ]) {
    const phantom = input("loop", "BlackHole 2ch (Virtual)")
    const list = [
      input("default", "Default - " + headset),
      input("communications", "Communications - " + other),
      input("headset", headset),
      phantom,
    ]
    assert.equal(musicalInput([...list, input("other", other)]), "other", other)
    assert.equal(musicalInput(list), undefined)
  }
  // Inputs that exist but carry no voice are left alone, and a real microphone
  // comes before anything that is not called so.
  const silent = [
    "Microphone (Steam Streaming Microphone)",
    "Line In (Realtek(R) Audio)",
    "Background Music",
    "Digital Audio Interface (USB Digital Audio)",
    "Built-in Line Input",
    "Stereo Mix (Realtek(R) Audio)",
  ].map((label, i) => input(`silent${i}`, label))
  assert.equal(musicalInput([chosen, pods, ...silent]), undefined)
  const usb = input("usb", "USB Audio Device")
  assert.equal(musicalInput([chosen, pods, ...silent, usb]), "usb")
  for (const label of ["Mic (USB Audio)", "Microfono (Realtek(R) Audio)", "Mikrofon (Yeti)"])
    assert.equal(musicalInput([chosen, pods, ...silent, usb, input("mic", label)]), "mic", label)

  const asked: MediaTrackConstraints[] = []
  const stopped: string[] = []
  let allowed = false
  const saved = Object.getOwnPropertyDescriptor(globalThis, "navigator")!
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      mediaDevices: {
        enumerateDevices: async () => (allowed ? [chosen, pods, own] : [input("", "")]),
        getUserMedia: async ({ audio }: { audio: MediaTrackConstraints }) => {
          asked.push(audio)
          allowed = true
          const id = audio.deviceId ? "mac" : "pods"
          const track = {
            label: id,
            getSettings: () => ({ deviceId: id }),
            stop: () => stopped.push(id),
            addEventListener() {},
            removeEventListener() {},
          }
          return { getTracks: () => [track] }
        },
      },
    },
  })
  const wires: unknown[][] = []
  const node = () => ({
    port: { postMessage() {}, close() {}, onmessage: undefined as unknown },
    connect: (...to: unknown[]) => (wires.push(to), to[0]),
    disconnect() {},
  })
  const capture = node()
  const asides: unknown[] = []
  Object.assign(globalThis, {
    Worker: class {
      postMessage(message: unknown) {
        asides.push(message)
      }
    },
    AudioWorkletNode: function (_ctx: unknown, _name: string, { processorOptions }: AudioWorkletNodeOptions) {
      assert.equal(processorOptions?.size, blockSize(rate))
      return capture
    },
  })
  try {
    const ctx = {
      sampleRate: rate,
      audioWorklet: { addModule: async () => {} },
      createMediaStreamSource: node,
    }
    const chunks: Chunk[] = []
    const playing = node() as unknown as AudioNode
    const close = await connectMic(
      ctx as unknown as AudioContext,
      playing,
      (chunk) => chunks.push(chunk),
      assert.fail,
    )
    assert.equal(asked.length, 2)
    for (const audio of asked) {
      assert.equal(audio.echoCancellation, false)
      assert.equal(audio.noiseSuppression, false)
      assert.equal(audio.autoGainControl, false)
    }
    assert.deepEqual(asides, [{ rate, device: "mac" }])
    assert.deepEqual(stopped, ["pods"])
    assert.ok(wires.some(([to, from, into]) => to === capture && from === 0 && into === 1))
    close()
    assert.deepEqual(stopped, ["pods", "mac"])
  } finally {
    Object.defineProperty(globalThis, "navigator", saved)
  }
})
