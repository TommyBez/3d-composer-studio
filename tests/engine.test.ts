import assert from "node:assert/strict"
import { mock, test } from "node:test"
import type { Command } from "../src/audio/desk.ts"
import { addTrack, session, setTrack, type Note, type Song } from "../src/music/session.ts"
import { browser, power, residual, type FakeContext } from "./audio-thread.ts"

browser()
const { Engine } = await import("../src/audio/engine.ts")

const rate = 48000
const song = session(true)
const contextOf = (engine: InstanceType<typeof Engine>) => engine.context as unknown as FakeContext
// The commands sent since the last time, message by message.
const sent = (engine: InstanceType<typeof Engine>) => contextOf(engine).desk!.posted.splice(0)
const names = (messages: Command[][]) => messages.map((commands) => commands.map(([name]) => name).join(" "))
const db = (sound: Float32Array[]) => 10 * Math.log10(power(sound) / 2 / sound[0].length)

async function playing(song: Song) {
  const engine = new Engine({ song })
  engine.onError = (message) => assert.fail(message)
  await engine.play()
  sent(engine)
  return engine
}

test("una modifica manda al banco solo ciò che cambia, anche dopo un preascolto", async () => {
  const engine = await playing(song)
  const mixes = (messages: Command[][]) =>
    messages.flat().flatMap((command) => (command[0] === "mix" ? [command[1]] : []))
  engine.setProject({ song: setTrack(song, "bass", { volume: 0.5 }) })
  engine.setProject({ song: setTrack(song, "bass", { volume: 0.4 }) })
  const messages = sent(engine)
  assert.deepEqual(names(messages), ["mix", "mix"])
  const [first, second] = mixes(messages)
  assert.equal(first.filter((x, i) => x !== second[i]).length, 1)
  // The same song again, or something that nobody hears.
  engine.setProject({ song: setTrack(song, "bass", { volume: 0.4 }) })
  assert.deepEqual(sent(engine), [])

  // One chord: the parts made of chords go on with other notes, the others do
  // not even know.
  const progression = [...song.progression.slice(0, 3), "Am7"]
  engine.setProject({ song: { ...song, progression } })
  const [edit] = sent(engine)
  const parts = edit.filter((command) => command[0] === "part")
  assert.ok(parts.length > 0 && parts.length < 6)
  assert.ok(parts.every(([, , , , , mode]) => mode === 1))
  // Another tempo: everybody starts again from the same beat.
  const beat = engine.position
  engine.setProject({ song: { ...song, progression, bpm: 90 } })
  const [tempo] = sent(engine)
  assert.equal(tempo[0][0], "transport")
  assert.ok(tempo.filter((command) => command[0] === "part").every(([, , , , , mode]) => mode === 0))
  assert.ok(Math.abs(engine.position - beat) < 0.001)

  // Trying a closed track opens only its fader, and leaves no trace.
  engine.pause(true)
  const quiet = setTrack(song, "bass", { enabled: false })
  engine.setProject({ song: quiet })
  const [closed] = mixes(sent(engine)).slice(-1)
  await engine.audition("bass")
  const [open] = mixes(sent(engine)).slice(-1)
  assert.ok(open.filter((x, i) => x !== closed[i]).length < 8)
  engine.stopAudition()
  assert.deepEqual(mixes(sent(engine)).slice(-1), [closed])
  assert.equal(engine.song, quiet)
  engine.dispose()
})

test("una nota tenuta e quelle vicine non ripartono quando se ne modifica un’altra", async () => {
  const held: Note[] = [
    { at: 0, length: 3, pitch: 57, velocity: 0.8 },
    { at: 0.5, length: 0.4, pitch: 64, velocity: 0.7 },
    { at: 1.5, length: 0.4, pitch: 66, velocity: 0.7 },
    { at: 3.5, length: 0.4, pitch: 60, velocity: 0.7 },
  ]
  const solo = setTrack(setTrack(session(), "lead", { enabled: true }), "lead", { notes: held })
  async function listen(edit?: Note[]) {
    const engine = await playing(solo)
    const ctx = contextOf(engine)
    ctx.play(engine.beatTime(1) - ctx.currentTime)
    if (edit) engine.setProject({ song: setTrack(solo, "lead", { notes: edit }) })
    const sound = ctx.play(engine.beatTime(3.4) - ctx.currentTime)
    const last = ctx.play(engine.beatTime(4) - ctx.currentTime)
    engine.dispose()
    return [sound, last]
  }
  const [before, last] = await listen()
  const [after, changed] = await listen([...held.slice(0, 3), { ...held[3], pitch: 72 }])
  assert.ok(residual(before, after) < -100, `${residual(before, after)} dB`)
  assert.ok(residual(last, changed) > -20)
  // A note that disappears while it is held is released, and the rest goes on.
  const [without] = await listen(held.slice(1))
  assert.ok(residual(before, without) > -20 && db(without) < db(before) - 3)
})

test("i tasti suonano a brano fermo e mentre va, finché li si tiene, anche su una traccia spenta", async () => {
  const quiet = setTrack(session(), "piano", { enabled: false })
  const engine = new Engine({ song: quiet })
  engine.press("piano", 60, 0.9)
  engine.press("vocal", 60)
  await new Promise((resolve) => setTimeout(resolve, 200))
  const ctx = contextOf(engine)
  assert.deepEqual(names(sent(engine)), ["measure transport mix", "press"])
  assert.equal(engine.playing, false)
  assert.ok(db(ctx.play(0.3)) > -50)
  engine.press("piano", 67)
  engine.lift("piano", 60)
  assert.deepEqual(names(sent(engine)), ["press", "lift"])
  assert.ok(db(ctx.play(0.3)) > -50)
  engine.lift("piano")
  ctx.play(3)
  assert.ok(db(ctx.play(0.5)) < -90)
  // Every stroke has a sound of its own, as in a score.
  engine.press("piano", 60)
  engine.press("piano", 60)
  const strokes = sent(engine)
    .flat()
    .flatMap((command) => (command[0] === "press" ? [command[5]] : []))
  assert.equal(new Set(strokes).size, 2)
  engine.lift("piano")
  await engine.play()
  engine.press("lead", 72)
  assert.ok(db(ctx.play(0.3)) > -50)
  engine.dispose()
})

test("l’orologio dorme solo quando è tornato il silenzio, mai sotto un tasto o fra due ripetizioni", async () => {
  // One stroke with an echo so slow that nothing sounds between the repeats.
  const notes = [{ at: 0, length: 0.25, velocity: 1, pitch: 36 }]
  const slow = { ...session(), bpm: 60, echo: 2, repeats: 1 } as Song
  const engine = await playing(
    setTrack(slow, "drums", { enabled: true, instrument: "machine", notes, delay: 1 }),
  )
  const ctx = contextOf(engine)
  mock.timers.enable({ apis: ["setTimeout"] })
  // Both clocks together, until something happens.
  async function wait(seconds: number, until = () => false) {
    for (let at = 0; at < seconds; at += 0.05) {
      if (until()) return at
      ctx.play(0.05)
      await null
      mock.timers.tick(50)
    }
    return Infinity
  }
  const asleep = () => ctx.state === "suspended"
  try {
    assert.equal(await wait(6, asleep), Infinity)
    engine.pause(true)
    // Not even an echo that feeds itself goes on for ever after the song.
    const tail = await wait(120, asleep)
    assert.ok(tail > 8 && tail < 90, `${tail} s`)
    engine.setProject({ song: { ...engine.song, echo: 0.25, repeats: 0 } })
    engine.press("piano", 60)
    await wait(0.1)
    assert.equal(ctx.state, "running")
    assert.equal(await wait(12, asleep), Infinity)
    engine.lift("piano")
    assert.ok((await wait(30, asleep)) < 20)
    // A live microphone is somebody who listens.
    const track = { readyState: "live" }
    ctx.createMediaStreamSource({ getAudioTracks: () => [track] } as never)
    assert.equal(await wait(12, asleep), Infinity)
    track.readyState = "ended"
    assert.ok((await wait(8, asleep)) < 6)
  } finally {
    mock.timers.reset()
    engine.dispose()
  }
})

test("un guasto nel thread audio arriva a chi ascolta, e il Play successivo riparte da capo", async () => {
  const engine = await playing(song)
  const errors: string[] = []
  engine.onError = (message) => errors.push(message)
  const ctx = contextOf(engine)
  const broken = ctx.desk!
  broken.thread.processor.dsp = {
    ...broken.thread.processor.dsp,
    desk_render() {
      throw new WebAssembly.RuntimeError("unreachable")
    },
  }
  ctx.play(0.1)
  assert.equal(errors.length, 1)
  assert.match(errors[0], /The synthesizer stopped/)
  assert.equal(engine.playing, false)
  await engine.play()
  assert.notEqual(ctx.desk, broken)
  assert.ok(engine.playing && db(ctx.play(1)) > -40)
  assert.equal(errors.length, 1)
  engine.dispose()
})

test("i livelli arrivano finché qualcuno guarda, nello stesso oggetto", async () => {
  const engine = await playing(song)
  const ctx = contextOf(engine)
  const { meters } = engine
  const { tracks } = meters
  ctx.play(0.5)
  await null
  assert.equal(meters.left, 0)
  const [one, two] = [engine.watch(), engine.watch()]
  ctx.play(0.5)
  await null
  const piano = tracks.get("piano")
  assert.ok(meters.left > 0.01 && meters.right > 0.01 && piano && piano.peak > -60)
  one()
  assert.deepEqual(names(sent(engine)), ["measure"])
  ctx.play(0.5)
  await null
  assert.ok(engine.meters === meters && meters.tracks === tracks && tracks.get("piano") === piano)
  two()
  assert.deepEqual(names(sent(engine)), ["measure"])
  engine.dispose()
})

test("un salto cade sul fotogramma del suo quarto, e il metronomo sui quarti", async () => {
  const notes = [{ at: 2, length: 0.25, velocity: 1, pitch: 36 }]
  const patch = { enabled: true, instrument: "machine", notes, reverb: 0, delay: 0 } as const
  const bar = { ...session(), progression: ["C"] }
  const engine = await playing(setTrack(bar, "drums", patch))
  const ctx = contextOf(engine)
  const onset = (sound: Float32Array[]) => sound[0].findIndex((x) => Math.abs(x) > 1e-4)
  // The first frame of what crosses the desk.
  const { monitorDelay } = engine
  for (const beat of [1.5, 0.25, 3]) {
    engine.seek(beat)
    ctx.play(0.004)
    const from = ctx.frame
    const heard = from + onset(ctx.play(4))
    const due = Math.round((engine.beatTime(beat > 2 ? 6 : 2) + monitorDelay) * rate)
    assert.ok(Math.abs(heard - due) < 40, `${beat}: ${heard - due}`)
  }
  engine.setProject({ song: setTrack(engine.song, "drums", { enabled: false }) })
  ctx.play(4)
  engine.metronome = true
  engine.seek(0.5)
  const from = ctx.frame
  const heard = from + onset(ctx.play(2))
  assert.ok(Math.abs(heard - (engine.beatTime(1) + monitorDelay) * rate) < 40)
  engine.metronome = false
  ctx.play(0.5)
  assert.ok(db(ctx.play(1)) < -90)
  engine.dispose()
})

test("una sezione si ripete senza che chi ci è dentro senta un taglio, e chi arriva da fuori ci resta", async () => {
  // A stroke on every beat of the second bar, or a note that is held over it.
  const strokes = [4, 5, 6, 7].map((at) => ({ at, length: 0.25, velocity: 1, pitch: 36 }))
  const held = [{ at: 2, length: 7, velocity: 0.8, pitch: 57 }]
  const dry = { enabled: true, reverb: 0, delay: 0 }
  const song = setTrack(session(), "drums", { ...dry, instrument: "machine", notes: strokes })
  const alone = setTrack(session(), "lead", { ...dry, instrument: "flute", notes: held })
  const section = { from: 4, to: 8 }
  async function listen(song: Song, repeats: boolean) {
    const engine = await playing(song)
    const ctx = contextOf(engine)
    ctx.play(engine.beatTime(5.5) - ctx.currentTime)
    if (repeats) engine.repeat(section)
    // A tenth of a beat at a time, up to the tenth beat.
    const sound = Array.from({ length: 45 }, () => ctx.play(6 / song.bpm))
    const { position } = engine
    engine.dispose()
    return { sound, position }
  }
  const [plain, again] = [await listen(song, false), await listen(song, true)]
  for (let i = 0; i < 24; i++) assert.ok(residual(plain.sound[i], again.sound[i]) < -90, `${i}`)
  // Where the song goes on with silence, the section is back at its strokes.
  assert.ok(db(again.sound[26]) > db(plain.sound[26]) + 20)
  assert.ok(Math.abs(plain.position - 10) < 0.1 && Math.abs(again.position - 6) < 0.1)
  // Only the slow movements of the room are not the same.
  const [long, kept] = [await listen(alone, false), await listen(alone, true)]
  for (let i = 0; i < 24; i++) assert.ok(Math.abs(db(long.sound[i]) - db(kept.sound[i])) < 3, `${i}`)

  mock.timers.enable({ apis: ["setTimeout"] })
  const engine = await playing(song)
  const ctx = contextOf(engine)
  const wait = (beats: number) => {
    for (let at = 0; at < beats; at += 0.1) {
      ctx.play(6 / song.bpm)
      mock.timers.tick(6000 / song.bpm)
    }
  }
  try {
    engine.repeat(section)
    assert.ok(Math.abs(engine.position - 4) < 0.1, "chi è fuori ci salta subito")
    engine.seek(1)
    wait(9)
    assert.ok(engine.position >= 4 && engine.position < 8, `${engine.position}`)
    // Back to the start of the section, and then to that of the song.
    engine.pause()
    engine.seek()
    assert.equal(engine.position, 4)
    engine.seek()
    assert.equal(engine.position, 0)
    // Bars that go take the section with them.
    engine.setProject({ song: { ...song, progression: ["C"] } })
    assert.ok(!engine.section && !engine.cycling)
  } finally {
    mock.timers.reset()
    engine.dispose()
  }
})

test("una traccia che entra mentre il brano suona trova un sintetizzatore già pronto", async () => {
  const engine = await playing(song)
  const ctx = contextOf(engine)
  const { dsp } = ctx.desk!.thread.processor as unknown as {
    dsp: { memory: WebAssembly.Memory; desk_reserve: (idle: number) => void }
  }
  // The desk makes a synthesizer only when nobody is waiting. Asking for as many
  // as are there takes no memory.
  const waiting = (idle: number) => {
    const { byteLength } = dsp.memory.buffer
    dsp.desk_reserve(idle)
    return dsp.memory.buffer.byteLength === byteLength
  }
  ctx.play(1)
  engine.setProject({ song: addTrack(song, "lead", { instrument: "flute" }).song })
  assert.deepEqual(names(sent(engine)), ["reserve mix part"])
  assert.ok(waiting(1))
  ctx.play(2)
  // All the parts start again while those that they interrupt are still fading.
  engine.seek(1)
  assert.ok(waiting(1))
  assert.ok(!waiting(40))
  engine.dispose()
})
