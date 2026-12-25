import assert from "node:assert/strict"
import { after, test } from "node:test"
import { loopDelivery, type Delivery } from "../src/audio/delivery.ts"
import { clockOf } from "../src/audio/desk.ts"
import { restBars } from "../src/music/bars.ts"
import { loopBeats, session, setTrack, trackIds, type Project, type Song } from "../src/music/session.ts"
import { browser, dismiss, FakeContext, FakeWorker, power, residual, workers } from "./audio-thread.ts"

const rate = loopDelivery.rate
browser()
Object.assign(globalThis, {
  AudioContext: class extends FakeContext {
    sampleRate = rate
  },
})
const { Engine } = await import("../src/audio/engine.ts")
const { renderLoop, renderMix, renderStems, warm } = await import("../src/audio/bounce.ts")
const { loopVoice } = await import("../src/audio/vocal.ts")
after(dismiss)

// One bar, so that a lap does not take long.
const song: Song = { ...session(true), progression: ["Dm7"], bpm: 150 }
const { lap } = clockOf(song, rate)
const channels = (audio: AudioBuffer) => [0, 1].map((c) => audio.getChannelData(c))
const cut = (sound: Float32Array[], from: number, to: number) =>
  sound.map((channel) => channel.slice(from, to))
const ring = (repeats: number): Delivery => ({ ...loopDelivery, repeats, ending: "ring" })

// What the speakers play from the first beat on, without the delay of the desk.
async function listen(project: Project, laps: number) {
  const { lap } = clockOf(project.song, rate)
  const engine = new Engine(project)
  engine.onError = (message) => assert.fail(message)
  await engine.play()
  const ctx = engine.context as unknown as FakeContext
  const { monitorDelay } = engine
  ctx.play(engine.beatTime(0) + monitorDelay)
  assert.ok(Math.abs(ctx.currentTime - engine.beatTime(0) - monitorDelay) < 1e-6)
  const sound = ctx.play((laps * lap) / rate)
  engine.dispose()
  return sound
}

test("il file è ciò che suonano gli altoparlanti dal secondo giro in poi, voce compresa", async () => {
  // Half a lap of singing, so that the backing also has to come back up.
  const samples = Float32Array.from({ length: lap }, (_, i) =>
    i < lap / 2 ? 0.2 * Math.sin((i * 2 * Math.PI * 215) / rate) : 0,
  )
  const take = { samples, sampleRate: rate, bpm: song.bpm, beats: loopBeats(song) }
  const sung = setTrack(song, "vocal", { enabled: true, instrument: "original" })
  const heard = await listen({ song: sung, take }, 6)
  const file = channels(await renderLoop({ song: sung, take }))
  assert.equal(file[0].length, lap)
  // A bar is so short that a hall still rings after the second lap.
  for (const n of [4, 5]) {
    const difference = residual(cut(heard, n * lap, (n + 1) * lap), file)
    assert.ok(difference < -100, `giro ${n + 1}: ${difference.toFixed(1)} dB`)
  }
  // The first lap has nothing before it, and nobody sings in the other file.
  assert.ok(residual(cut(heard, 0, lap), file) > -60)
  assert.ok(residual(file, channels(await renderLoop({ song }))) > -20)
})

test("la voce tace nelle battute in cui riposa, e con lei il segnale che abbassa la base", () => {
  const bars = { ...song, progression: ["Dm7", "G", "C", "Am"] }
  const { lap } = clockOf(bars, rate)
  const steady = (length: number, sampleRate: number) => {
    const audio = new AudioBuffer({ numberOfChannels: 1, length, sampleRate })
    audio.getChannelData(0).fill(0.5)
    return audio
  }
  const voice = { audio: steady(lap, rate), key: steady(Math.round((lap / rate) * 8000), 8000), level: 1 }
  const whole = loopVoice(voice, bars, lap)
  const sung = loopVoice(voice, restBars(bars, "vocal", [0, 2]), lap)
  for (const side of ["audio", "key"] as const) {
    const [before, after] = [whole, sung].map((lap) => lap[side].getChannelData(0))
    const bar = (at: number) => after.subarray((at * lap) / 4, ((at + 1) * lap) / 4)
    assert.ok([0, 2].every((at) => bar(at).every((x) => x === 0)))
    assert.ok([1, 3].every((at) => bar(at)[lap >> 3] === before[lap >> 3]))
    // It comes and goes in a moment, without a click.
    assert.ok(after.every((x, i) => i === 0 || Math.abs(x - after[i - 1]) < 0.01))
  }
  assert.equal(loopVoice(voice, restBars(bars, "vocal", [0, 2]), lap), sung)
})

test("un loop si ripete senza cucitura, una canzone parte dal silenzio e si spegne da sola", async () => {
  const loop = channels(await renderLoop({ song }))
  const { audio } = await renderMix({ song }, { ...loopDelivery, repeats: 3 })
  assert.equal(audio.length, 3 * lap)
  for (let n = 0; n < 3; n++)
    assert.equal(residual(cut(channels(audio), n * lap, (n + 1) * lap), loop), -Infinity)
  // Across the seam the wave moves as it does around it.
  for (const side of loop) {
    const step = (i: number) => Math.abs(side[(i + lap) % lap] - side[(i + lap - 1) % lap])
    const around = Math.max(...Array.from({ length: 400 }, (_, i) => step(i < 200 ? i + 1 : i - 400)))
    assert.ok(step(0) <= around * 1.5)
  }

  // Also a song that is over before anybody could tell that it is.
  for (const laps of [1, 2]) {
    const whole = channels((await renderMix({ song }, ring(laps))).audio)
    const heard = await listen({ song }, laps)
    // The very last notes are free to ring.
    const end = laps * lap - Math.round(0.3 * rate)
    const difference = residual(cut(heard, 0, end), cut(whole, 0, end))
    assert.ok(difference < -100, `${laps}: ${difference.toFixed(1)} dB`)
    const tail = whole[0].length - laps * lap
    assert.ok(tail > 0.4 * rate && tail < 20 * rate, `${tail / rate} s`)
    const last = cut(whole, whole[0].length - 2000, whole[0].length)
    assert.ok(power(last) / 4000 < 1e-9)
    // The file ends with the sound, not with a silence.
    const [closing] = cut(whole, whole[0].length - 0.55 * rate, whole[0].length)
    assert.ok(closing.some((x) => Math.abs(x) > 5e-5))
  }
})

test("un’eco che non finisce mai sfuma, invece di interrompersi", async () => {
  const { audio } = await renderMix({ song: { ...song, repeats: 1, echo: 2 } }, ring(1))
  const [left] = channels(audio)
  const peak = (from: number, to: number) =>
    Math.max(...left.slice(from * rate, to * rate).map((x) => Math.abs(x)))
  const end = audio.length / rate
  assert.ok(end > 60 && end < 120, end + " s")
  assert.ok(peak(end - 6, end - 5) > 1e-3 && peak(end - 0.01, end) < 1e-4)
})

test("i giri in mezzo a un file lungo sono copie, identiche a quelli suonati davvero", async () => {
  const quick: Song = { ...song, bpm: 200 }
  const size = clockOf(quick, rate).lap
  // More laps than anything rings for.
  const { audio } = await renderMix({ song: quick }, ring(40))
  const whole = channels(audio)
  const at = (n: number) => cut(whole, n * size, (n + 1) * size)
  assert.equal(residual(at(38), at(25)), -Infinity)
  assert.ok(residual(at(38), at(12)) < -100)
  assert.ok(whole[0].length > 40 * size)
})

test("le tracce separate sommano al mix prima della finitura", async () => {
  // The finishing at rest, and far from the limiter.
  const master = { glue: 0, warmth: 0, loudness: 0, low: 0.5, mid: 0.5, high: 0.5, width: 0.5 }
  const plain: Song = { ...song, volume: 0.25, master }
  const stems = await renderStems({ song: plain }, loopDelivery)
  const heard = trackIds(plain).filter((id) => plain.tracks[id].enabled && id !== "vocal")
  assert.deepEqual(
    stems.map(({ id }) => id),
    heard,
  )
  const sum = [0, 1].map((c) => {
    const total = new Float32Array(lap)
    for (const { audio } of stems) audio.getChannelData(c).forEach((x, i) => (total[i] += 0.25 * x))
    return total
  })
  const difference = residual(sum, channels(await renderLoop({ song: plain })))
  assert.ok(difference < -30, `${difference.toFixed(1)} dB`)
})

const kept = () => new Set([...workers].flatMap(({ kept }) => kept))
const jobs = (name: string) => [...workers].flatMap(({ jobs }) => jobs).filter((job) => name === job.name)
const until = async (condition: () => boolean) => {
  while (!condition()) await new Promise((resolve) => setTimeout(resolve, 20))
}

test("dopo un ritocco si rifà solo ciò che è cambiato, e lo stesso brano è già pronto", async () => {
  const first = await renderLoop({ song })
  assert.equal(await renderLoop({ song: structuredClone(song) }), first)
  const strips = kept()
  const louder = setTrack(song, "bass", { volume: 0.2, pan: 0, reverb: 0.4 })
  const edited = await renderLoop({ song: { ...louder, master: { glue: 1 }, bpm: song.bpm } })
  assert.ok(residual(channels(first), channels(edited)) > -30)
  await renderLoop({ song: { ...song, volume: 0.3 } })
  const pan = song.tracks.bass.pan
  await renderLoop({ song: setTrack(song, "bass", { volume: 0.2, pan }) })
  // Only the pan belongs to the strip.
  assert.ok(kept().size <= strips.size + 1, `${strips.size} → ${kept().size}`)
  await renderLoop({ song: setTrack(song, "piano", { tone: 0.1 }) })
  assert.ok(kept().size <= strips.size + 2)
  assert.equal(
    await renderLoop({ song }).then((audio) => residual(channels(audio), channels(first))),
    -Infinity,
  )
})

test("chi aspetta vede i progressi e può annullare, senza lasciare tracce nel file seguente", async () => {
  const other: Song = { ...song, bpm: 171 }
  const seen: number[] = []
  const { audio } = await renderMix({ song: other }, loopDelivery, { progress: (x) => seen.push(x) })
  // How many there are depends on the computer: one every eighty milliseconds.
  assert.ok(seen.length > 1 && seen[0] < 1)
  assert.ok(seen.every((x, i) => x >= (seen[i - 1] ?? 0) - 1e-9 && x <= 1))
  assert.ok(Math.abs(seen.at(-1)! - 1) < 1e-6)

  const next: Song = { ...song, bpm: 172 }
  const controller = new AbortController()
  let started = performance.now()
  const progress = () => {
    if (controller.signal.aborted) return
    started = performance.now()
    controller.abort()
  }
  const cancelled = renderMix({ song: next }, loopDelivery, { signal: controller.signal, progress })
  await assert.rejects(cancelled, { name: "AbortError" })
  assert.ok(performance.now() - started < 500)
  await assert.rejects(renderMix({ song: next }, loopDelivery, { signal: controller.signal }))
  const late = channels((await renderMix({ song: next }, loopDelivery)).audio)
  const size = clockOf(next, rate).lap
  assert.ok(residual(late, cut(await listen({ song: next }, 6), 5 * size, 6 * size)) < -100)
  assert.equal(audio.length, clockOf(other, rate).lap)
})

test("chi chiede un file già in lavorazione lo aspetta, anche se l'altro ci rinuncia", async () => {
  const project: Project = { song: { ...song, bpm: 129 } }
  const { rate, target, repeats, ending } = loopDelivery
  const before = jobs("mix").length
  const controller = new AbortController()
  const { signal } = controller
  const measured = renderMix(project, { rate, target, repeats, ending }, { signal })
  const exported = renderMix(project, { ending, repeats, target, rate })
  setTimeout(() => controller.abort(), 50)
  await assert.rejects(measured, { name: "AbortError" })
  assert.equal((await exported).audio.length, clockOf(project.song, rate).lap)
  assert.equal(jobs("mix").length, before + 1)
})

test("il file si prepara da solo mentre si lavora, e chi arriva dopo prende il posto", async () => {
  const [one, two, three, four] = [131, 133, 135, 137].map((bpm): Project => ({ song: { ...song, bpm } }))
  // As it does for whoever has already made a file.
  await renderMix({ song }, loopDelivery)
  const before = jobs("mix").length
  // Of several edits in a row only the last one is worth the work.
  warm(one)
  warm(two)
  await until(() => jobs("mix").length > before && jobs("mix").every(({ done }) => done))
  const strips = jobs("strip").length
  await renderLoop(two)
  assert.deepEqual([jobs("mix").length, jobs("strip").length], [before + 1, strips])

  // An export does not wait for what is being prepared.
  warm(three)
  await until(() => jobs("strip").length > strips)
  await renderLoop(four)
  assert.equal(jobs("mix").length, before + 2)
})

test("la consegna raggiunge il volume richiesto, o dice fin dove è arrivata", async () => {
  for (const [target, loudness] of [
    ["streaming", -14],
    ["broadcast", -23],
    ["loud", -9],
  ] as const) {
    const { report } = await renderMix({ song }, { ...loopDelivery, target, repeats: 4 })
    assert.ok(Math.abs(report.integrated - loudness) <= 0.2, `${target}: ${report.integrated} LUFS`)
    assert.ok(report.truePeak <= -0.9, `${target}: ${report.truePeak} dBTP`)
  }
  // A lonely snare cannot be as loud as a band.
  const notes = [{ at: 0, length: 0.25, velocity: 1, pitch: 38 }]
  const sparse = { ...setTrack(session(), "drums", { enabled: true, notes }), progression: ["C"] }
  const { report } = await renderMix({ song: sparse }, { ...loopDelivery, target: "loud", repeats: 4 })
  assert.ok(report.integrated < -9.2 && report.truePeak <= -0.9, JSON.stringify(report))
  const plain = await renderMix({ song }, loopDelivery)
  assert.ok(plain.report.integrated > -30 && plain.report.truePeak <= -0.9)
})

test("un bounce fallito segnala l’errore, e il seguente riparte con altri processori", async () => {
  await renderLoop({ song })
  const [first] = workers
  const slow: Song = { ...song, bpm: 99 }
  const render = renderLoop({ song: slow })
  // Nobody can do this.
  first.postMessage({ id: -1, name: "nothing", job: {}, gentle: false })
  await assert.rejects(render, /The synthesizer stopped/)
  assert.equal(workers.size, 0)

  // Not even the processor can be loaded.
  const { script } = FakeWorker
  FakeWorker.script = "file:///nowhere.js"
  await assert.rejects(renderLoop({ song: slow }), /The synthesizer stopped/)
  FakeWorker.script = script
  assert.equal((await renderLoop({ song: slow })).length, clockOf(slow, rate).lap)
})
