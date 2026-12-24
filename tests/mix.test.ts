import assert from "node:assert/strict"
import { test } from "node:test"
import { audioThread, browser, onChannel, power, residual, type FakeContext } from "./audio-thread.ts"
import { finishingOf, makeRoom, modes, pack, part, stripOf } from "../src/audio/desk.ts"
import { kicksOf, lapEvents, synthEvent } from "../src/audio/instruments.ts"
import { encodeMidi } from "../src/audio/midi.ts"
import { cutoffOf, pitched } from "../src/audio/timbres.ts"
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
} from "../src/music/session.ts"

browser()
const { Engine } = await import("../src/audio/engine.ts")
const { workersFor } = await import("../src/audio/bounce.ts")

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

test("ogni traccia aggiunta ha la stessa striscia di mixer del suo ruolo", () => {
  for (const role of roles) {
    if (role === "vocal") continue
    const { tracks } = everyone
    const { song, id } = addTrack(everyone, role, { ...tracks[role] })
    assert.deepEqual(stripOf(song, id), stripOf(song, role), role)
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

test("chi cambia solo lo strumento ritrova lo stesso equilibrio", () => {
  const spread = (role: PlayedRole, sounds: SynthSound[]) => {
    const all = sounds.map((instrument) => {
      const [soul, pop] = (["Neo soul", "Synth-pop"] as const).map((style) => {
        const song = setTrack({ ...session(), style }, role, { instrument, enabled: true })
        return onChannel(song, role, { gain: stripOf(song, role).gain }).loudness
      })
      return (soul + pop) / 2
    })
    return all.map((one) => one - all[0])
  }
  const sounds: SynthSound[] = ["piano", "organ", "bell", "nylon", "sub", "violin", "brass", "flute", "aahs"]
  for (const role of pitched)
    for (const [i, more] of spread(role, sounds).entries())
      assert.ok(Math.abs(more) < 1, `${role} · ${sounds[i]} · ${more.toFixed(1)} dB`)
  // A shaker stays behind the skins, and brushes behind a machine.
  for (const [role, sounds] of [
    ["percussion", ["congas", "shaker"]],
    ["drums", ["tr909", "brushes"]],
  ] as [PlayedRole, SynthSound[]][]) {
    const [, behind] = spread(role, sounds)
    assert.ok(behind < -1 && behind > -5, `${role} · ${behind.toFixed(1)} dB`)
  }
})

test("ogni parte ha il suo taglio dei bassi e la sua brillantezza", () => {
  const shine: Partial<Record<SynthSound, number>> = { house: 7.75, rhodes: 3.9, piano: 3.2 }
  const parts: [PlayedRole, number, number, number, SynthSound[]][] = [
    ["harmony", 163, 69, 1, ["synth", "organ", "pad", "strings", "rhodes", "piano"]],
    ["bass", 28, 28, 0, ["analog", "electric", "sub"]],
    ["piano", 221, 121, 1, ["house", "piano", "rhodes", "organ", "synth"]],
    ["arp", 95, 95, 1, ["bell", "pluck", "square", "piano"]],
    ["percussion", 460, 460, 0, ["tamb", "shaker"]],
    ["lead", 95, 95, 2, ["saw", "flute", "square", "synth", "piano", "rhodes"]],
    ["drums", 28, 28, -0.7, ["live", "machine"]],
  ]
  for (const [role, withBass, alone, presence, sounds] of parts)
    for (const instrument of sounds)
      for (const hasBass of role === "bass" ? [true] : [true, false]) {
        const song = setTrack(setTrack(session(), "bass", { enabled: hasBass }), role, {
          instrument,
          enabled: true,
        })
        const strip = stripOf(song, role)
        // Two hands play their own low notes.
        const full = ["piano", "rhodes"].includes(instrument)
        const cut = hasBass ? (full ? 116 : withBass) : full ? 43 : alone
        assert.equal(strip.lowcut, cut, role + " · " + instrument)
        assert.equal(strip.high, shine[instrument] ?? presence, role + " · " + instrument)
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
  // A held note, and the kicks of one or two tracks that nobody hears.
  const held = { at: 0, length: 4, pitch: 60, velocity: 0.8 }
  const kick = { at: 1, length: 0.25, pitch: 36, velocity: 1 }
  const beat = 24000
  const deepest = (shares: number[]) => {
    const { tell, play } = audioThread()
    const kicks = shares.map((share, i) => [i + 1, { share }] as const)
    tell(["mix", pack({ sum: 1, pump: 0.6, loudness: 1, volume: 1 }, [[0, pad], ...kicks]), 1])
    const event = (role: "harmony" | "drums", note: Note) =>
      synthEvent(everyone.tracks[role], note, note.at * beat, note.length / 2, 0, 0)
    const place = { frame: 0, period: 0, beat }
    tell(part(0, [event("harmony", held)], { ...place, mode: modes.replace }))
    for (const [slot] of kicks) tell(part(slot, [event("drums", kick)], { ...place, mode: modes.gate }))
    const [left] = play(beat * 1.2)
    const loudest = (from: number, to: number) =>
      Math.max(...left.slice(from * beat, to * beat).map(Math.abs))
    return loudest(1.05, 1.08) / loudest(0.9, 0.93)
  }
  const pad = { ...stripOf(everyone, "harmony"), kick: 1, large: 0, small: 0, echo: 0 }
  const [none, one, two] = [[], [1], [1, 0.7]].map(deepest)
  assert.ok(one < none * 0.6, `${none} → ${one}`)
  assert.ok(Math.abs(two / one - 1) < 0.05, `${one} → ${two}`)

  const { song, id } = addTrack({ ...everyone, duck: 0.8 }, "drums", { volume: 0.4 })
  const { volume } = song.tracks.drums
  assert.equal(finishingOf(song).pump, 0.8 * volume)
  assert.equal(stripOf(song, "drums").share, 1)
  assert.equal(stripOf(song, id).share, 0.4 / volume)
  assert.equal(finishingOf(setTrack(song, "drums", { enabled: false })).pump, 0.8 * 0.4)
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
  const lap = (notes: Note[], from = 0, known?: Note[]) => lapEvents(song, id, notes, from, 0, 24000, known)
  assert.equal(kicksOf(id, lap(line(36))).length, 6)
  assert.ok(!kicksOf(id, lap(line(41))).length && !kicksOf("bass", lap(line(36))).length)
  // A stroke already under way is never struck again by a seek, but goes on
  // ringing when something else is edited.
  assert.equal(lap(line(36), 2.5)[0].offset, 0)
  assert.ok(lap(line(36), 2.5, line(36))[0].offset > 0)
})

test("trentadue battute lente restano sul fotogramma esatto, anche dopo un salto", () => {
  const notes = Array.from({ length: 512 }, (_, i) => ({ at: i / 4, length: 0.2, pitch: 60, velocity: 0.8 }))
  const song = { ...setTrack(session(), "lead", { enabled: true, notes }), bpm: 55 }
  song.progression = Array(32).fill("C")
  const beat = (60 / 55) * 48000
  const all = lapEvents(song, "lead", notes, 0, 1000, beat)
  assert.equal(all.length, 512)
  assert.equal(all[511].frame, 1000 + Math.round(127.75 * beat))
  // From wherever it starts, a note falls on the same frame.
  const late = lapEvents(song, "lead", notes, 127.8, 1000, beat)
  assert.equal(late.length, 513)
  assert.equal(late[1].frame, 1000 + Math.round(128 * beat))
  assert.equal(late[1].frame, all[0].frame + Math.round(128 * beat))
  assert.ok(late[0].offset > 0 && late[0].duration < 0.17)
})

test("il bounce occupa i processori disponibili, meno quando il brano è molto lungo", () => {
  const frames = (seconds: number) => 44100 * seconds
  assert.equal(workersFor(frames(8), 6), 6)
  assert.equal(workersFor(frames(8), 2), 2)
  assert.ok(workersFor(frames(64), 10) >= 4)
  assert.equal(workersFor(frames(140), 16), 2)
})

test("un sintetizzatore riusato da un’altra traccia suona come uno nuovo, uno che si è fermato non torna", () => {
  // Nothing but the player: a strip that does not touch the sound.
  const open = { gain: 1, cutoff: 20000, ratio: 1 }
  const mix = pack(
    { sum: 1, loudness: 1, volume: 1 },
    [0, 1].map((slot) => [slot, open] as const),
  )
  function render(
    { tell, play, scope, processor }: ReturnType<typeof audioThread>,
    sound: SynthSound,
    slot: number,
  ) {
    const { range, hits } = entry(sound)
    const pitch = range ? range[0] + 12 : (hits?.[0] ?? 38)
    const channel = { ...everyone.tracks.lead, instrument: sound }
    const start = scope.currentFrame
    const event = synthEvent(channel, { at: 0, length: 0.1, pitch, velocity: 0.9 }, start + 5, 0.05, 0, 0)
    tell(["mix", mix, 1], part(slot, [event], { frame: start, period: 0, beat: 24000, mode: modes.replace }))
    // The sum of the instruments, before anything that is there for all of them.
    const heard = Array.from({ length: 48 }, () => {
      play(128)
      return [5, 6].flatMap((c) => Array.from(processor.channels[c]))
    })
    // The note is still ringing when the track closes.
    tell(["stop", slot, scope.currentFrame])
    return heard.flat()
  }
  const shared = audioThread(undefined, 48000, 1)
  for (const [i, sound] of synthSounds.entries()) {
    const reused = render(shared, sound, i % 2)
    // Until the strip is at rest as well, but for a trace that nobody hears.
    shared.play(48000)
    const fresh = render(audioThread(undefined, 48000, 1), sound, 0)
    assert.ok(
      fresh.every((x, n) => Math.abs(x - reused[n]) < 1e-6),
      sound,
    )
  }
  // A desk that fails says so at once, whatever it was doing, and is over.
  const { processor, tell, play } = audioThread()
  tell(["part", 0, 0, 0, 0, 0, new Float64Array(14), 2 ** 30] as never)
  assert.throws(() => play(128))
  processor.dsp = {
    ...processor.dsp,
    desk_render() {
      throw new WebAssembly.RuntimeError("unreachable")
    },
  }
  assert.throws(() => play(128))
})

test("tracce aggiunte, tolte e progetti cambiati mentre suona non lasciano nulla nel grafo", async () => {
  // One bar, so that it comes round soon.
  const short = { ...crowd(8), progression: ["C"], bpm: 180, style: "House" } as Song
  const small = setTrack(short, "vocal", { enabled: false })
  const large = crowd(16, small)
  const lap = Math.round((4 * 60 * 48000) / 180)
  const contextOf = (engine: InstanceType<typeof Engine>) => engine.context as unknown as FakeContext
  // What is played once rooms and compressors have forgotten the past, by
  // somebody who has just arrived and by somebody who has been through all the
  // changes.
  function steady(engine: InstanceType<typeof Engine>) {
    const ctx = contextOf(engine)
    const laps = Math.ceil(engine.position / 4) + 5
    ctx.play(engine.beatTime(4 * laps) - ctx.currentTime)
    return ctx.play(lap / 48000)
  }
  async function fresh(song: Song) {
    const engine = new Engine({ song })
    await engine.play()
    const sound = steady(engine)
    engine.dispose()
    return sound
  }
  const alike = (a: Float32Array[], b: Float32Array[], name: string) =>
    assert.ok(power(a) > 1 && residual(a, b) < -90, `${name}: ${residual(a, b).toFixed(1)} dB`)
  const errors: string[] = []
  const engine = new Engine({ song: small })
  engine.onError = (message) => errors.push(message)
  await engine.play()
  const alone = await fresh(small)
  engine.setProject({ song: large })
  alike(steady(engine), await fresh(large), "aggiunte")
  // Undo twice before the closed tracks have finished fading.
  engine.setProject({ song: small })
  engine.setProject({ song: large })
  engine.setProject({ song: removeTrack(removeTrack(large, "drums2"), "lead2") })
  contextOf(engine).play(0.01)
  engine.setProject({ song: large })
  engine.setProject({ song: small })
  alike(steady(engine), alone, "tolte")

  // A preview belongs to its track, and closes with it.
  engine.setProject({ song: large })
  engine.pause(true)
  await engine.audition("lead2")
  assert.equal(engine.auditioning, "lead2")
  engine.setProject({ song: small })
  assert.equal(engine.auditioning, undefined)
  await engine.play()
  alike(steady(engine), alone, "dopo un preascolto")

  // An edit that leaves the notes of a track as they are does not strike it again.
  const { posted } = contextOf(engine).desk!
  posted.length = 0
  engine.setProject({ song: setTrack(small, "bass", { volume: 0.3 }) })
  engine.setProject({ song: setTrack(small, "bass", { octave: 1 }) })
  const names = posted.map((commands) => commands.map(([name]) => name))
  assert.deepEqual(names, [["mix"], ["mix", "part"]])
  assert.deepEqual(errors, [])
  engine.dispose()
})
