import { test } from "node:test"
import assert from "node:assert/strict"
import { barsOf, fitted, heardIn, sectionAt, songOf, written } from "../src/music/section.ts"
import { wholePart } from "../src/music/score.ts"
import { loopBeats, session, setTrack, type Note, type Take } from "../src/music/session.ts"
import { browser } from "./audio-thread.ts"

browser()
const { lapOf, loopVoice, prepareVocal, punchIn } = await import("../src/audio/vocal.ts")

const note = (at: number, length: number, pitch = 60): Note => ({ at, length, pitch, velocity: 0.8 })
const round = (beats: number) => Math.round(beats * 100) / 100
const spans = (notes: Pick<Note, "at" | "length">[]) =>
  notes.map(({ at, length }) => [round(at), round(length)])
const song = { ...session(true), progression: ["C", "Am", "F", "G", "C", "Am", "F", "G"], bpm: 120, swing: 0 }

test("una sezione è fatta di battute intere, e quelle che spariscono se la portano via", () => {
  assert.deepEqual(sectionAt(song, 21), { from: 16, to: 32 })
  assert.deepEqual(sectionAt({ ...song, progression: ["C", "Am", "F"] }, 9), { from: 8, to: 12 })
  assert.deepEqual(barsOf({ from: 8, to: 16 }), [2, 3])
  assert.deepEqual(songOf(song, { from: 8, to: 16 }).progression, ["F", "G"])
  assert.equal(songOf(song, { from: 0, to: 32 }), song)
  const shorter = { ...song, progression: song.progression.slice(0, 3) }
  assert.deepEqual(fitted({ from: 8, to: 16 }, shorter), { from: 8, to: 12 })
  assert.equal(fitted({ from: 12, to: 16 }, shorter), undefined)
})

test("di una parte si sente ciò che cade nella sezione, con le note tenute da prima", () => {
  const part = [note(1, 2), note(3, 3), note(3.98, 1), note(5, 1), note(7, 4), note(7.98, 2), note(9, 1)]
  const section = { from: 4, to: 8 }
  // The attack just before the bar belongs to it, and the one before the next does not.
  assert.deepEqual(spans(heardIn(part, section, false)), [
    [0, 2],
    [0, 0.98],
    [1, 1],
    [3, 1],
  ])
  assert.deepEqual(
    heardIn(part, section, true).map(({ at }) => at),
    [0, 1, 3],
    "un colpo dato prima non si ripete",
  )
  const points = Array.from({ length: 8 }, (_, i): [number, number] => [i, 1])
  const bent = { ...note(2, 4), expression: points }
  assert.deepEqual(heardIn([bent], section, false)[0].note.expression, points.slice(4))
})

test("ciò che si registra prende il posto della sezione e di nient’altro", () => {
  const part = [note(1, 1), note(3, 3), note(5, 1), note(9, 1)]
  const before = setTrack(song, "lead", { enabled: true, notes: part, rests: [0, 1, 5] })
  const { lead } = written(before, "lead", [note(1.5, 1, 72)], { from: 4, to: 8 }).tracks
  assert.deepEqual(spans(lead.notes!), [
    [1, 1],
    [3, 1],
    [5.5, 1],
    [9, 1],
  ])
  assert.deepEqual(lead.rests, [0, 5], "le altre battute in silenzio restano in silenzio")
  // An automatic part stays as it was heard, note by note, around the section.
  const own = wholePart(setTrack(song, "lead", { enabled: true }), "lead")
  const after = written(setTrack(song, "lead", { enabled: true }), "lead", [], { from: 4, to: 8 })
  const outside = own.filter((n) => n.at < 3.955 || n.at >= 7.955)
  assert.deepEqual(
    after.tracks.lead.notes!.map((n) => [n.at, n.pitch]),
    outside.map((n) => [n.at, n.pitch]),
  )
  const off = written(setTrack(song, "lead", { enabled: false, notes: undefined }), "lead", [note(0, 1)], {
    from: 4,
    to: 8,
  })
  assert.equal(off.tracks.lead.notes!.length, 1, "una traccia spenta non porta con sé la parte automatica")
})

test("una ripresa di poche battute entra nella voce del brano senza scatti", async () => {
  const rate = 48000
  const beats = loopBeats(song)
  const tone = (hz: number, beats: number): Take => ({
    samples: Float32Array.from(
      { length: (beats * rate) / 2 },
      (_, i) => 0.3 * Math.sin((2 * Math.PI * hz * i) / rate),
    ),
    sampleRate: rate,
    bpm: song.bpm,
    beats,
  })
  // The old voice is half as long as the song: it is heard twice.
  const [old, sung] = [tone(200, 16), tone(500, 8)]
  const take = await punchIn(old, song, sung, { from: 8, to: 16 })
  assert.equal(take.beats, beats)
  assert.equal(take.samples.length, (beats * rate) / 2)
  // What there is at each beat, by its frequency.
  const crossings = (beat: number) => {
    const part = take.samples.subarray((beat * rate) / 2, ((beat + 1) * rate) / 2)
    let count = 0
    for (let i = 1; i < part.length; i++) if (part[i - 1] < 0 && part[i] >= 0) count++
    return count * 2
  }
  for (let beat = 0; beat < beats; beat++)
    assert.ok(Math.abs(crossings(beat) - (beat >= 8 && beat < 16 ? 500 : 200)) <= 4, `${beat}`)
  const steepest = (samples: Float32Array) => {
    let most = 0
    for (let i = 1; i < samples.length; i++) most = Math.max(most, Math.abs(samples[i] - samples[i - 1]))
    return most
  }
  assert.ok(steepest(take.samples) < 1.1 * steepest(sung.samples), "nessuno scatto alle giunture")
  // Both are at the tempo of what has been sung, even if the song has another by now.
  const later = await punchIn(old, { ...song, bpm: 90 }, sung, { from: 8, to: 16 })
  assert.ok(later.samples.every((x, i) => x === take.samples[i]))
  // Without a voice there is silence around what is sung.
  const alone = await punchIn(undefined, song, sung, { from: 8, to: 16 })
  assert.ok(alone.samples.subarray(0, 4 * rate).every((x) => !x) && alone.samples[5 * rate + 24] !== 0)

  // And the bars that go round begin and end with silence.
  const sings = setTrack(song, "vocal", { enabled: true, instrument: "original" })
  const lap = loopVoice(await prepareVocal(take, sings), sings, take.samples.length)
  const part = lapOf(lap, 4 * rate, 4 * rate).audio.getChannelData(0)
  assert.equal(part.length, 4 * rate)
  assert.ok(Math.abs(part[0]) + Math.abs(part.at(-1)!) < 1e-6)
  const whole = lap.audio.getChannelData(0)
  assert.deepEqual(part.subarray(1000, 2000), whole.subarray(4 * rate + 1000, 4 * rate + 2000))
})
