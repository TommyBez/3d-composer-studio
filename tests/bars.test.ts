import assert from "node:assert/strict"
import { test } from "node:test"
import { removeBar, repeatBar, restBars, takeAfter } from "../src/music/bars.ts"
import { applyEdits, changeSound } from "../src/music/edits.ts"
import { validateSong, validateTake } from "../src/music/project.ts"
import { barOf, score, wholePart } from "../src/music/score.ts"
import {
  audible,
  maxBars,
  session,
  setTrack,
  type Note,
  type Song,
  type Take,
  type TrackId,
} from "../src/music/session.ts"

const chords = ["C", "Am", "F", "G"]
const empty: Song = { ...session(), progression: chords }
const round = (n: number) => Math.round(n * 1000) / 1000
// When a part strikes, bar by bar.
const strikes = (song: Song, id: TrackId) => {
  const bars: number[][] = song.progression.map(() => [])
  for (const { at } of wholePart(song, id)) bars[barOf(at)].push(round(at - barOf(at) * 4))
  return bars.map((bar) => [...new Set(bar)].sort((a, b) => a - b).join())
}
// Every bar can be repeated or removed, and all the others stay as they were.
function follows(song: Song, id: TrackId) {
  const before = strikes(song, id)
  assert.ok(new Set(before).size > 1, "le battute sono diverse")
  song.progression.forEach((_, at) => {
    const longer = validateSong(repeatBar(song, at))
    assert.deepEqual(strikes(longer, id), before.toSpliced(at, 0, before[at]), "ripetuta " + at)
    assert.deepEqual(strikes(removeBar(longer, at), id), before, "ripetuta e tolta " + at)
    const shorter = validateSong(removeBar(song, at))
    assert.deepEqual(strikes(shorter, id), before.toSpliced(at, 1), "tolta " + at)
  })
}

test("un ritmo più lungo di una battuta segue le battute che si ripetono e si tolgono", () => {
  const taiko = applyEdits(empty, ["sound percussion taiko"]).song
  follows(setTrack(taiko, "percussion", { figure: "1.......1.......1..1..1.1..1..1." }), "percussion")
  const strokes = [0, 1.5, 5, 6.5, 7].map((at) => ({ at, length: 0.5, velocity: 0.8 }))
  for (const period of [8, 16])
    follows(setTrack(empty, "piano", { enabled: true, pattern: { period, strokes } }), "piano")
  // A rhythm of one bar has nothing to follow, and stays as it is written.
  const plain = setTrack(taiko, "percussion", { figure: "1..1..1.1..1..1." })
  assert.equal(repeatBar(plain, 1).tracks.percussion.figure, "1..1..1.1..1..1.")
})

test("una battuta di silenzio dentro un ritmo resta di silenzio, e un ritmo senza colpi non ne inventa", () => {
  const taiko = applyEdits(empty, ["sound percussion taiko"]).song
  const song = setTrack(taiko, "percussion", { figure: "1.......1......." + "................" })
  const two = { ...song, progression: ["C", "F"] }
  assert.deepEqual(strikes(repeatBar(two, 1), "percussion"), ["0,2", "", ""])
  assert.deepEqual(strikes(removeBar(two, 0), "percussion"), [""])
})

test("una nota tenuta si allunga con la battuta che attraversa, e si accorcia quando se ne va", () => {
  const written = (notes: [at: number, length: number][]) =>
    setTrack(empty, "lead", {
      enabled: true,
      notes: notes.map(([at, length]) => ({ at, length, pitch: 60, velocity: 0.8 })),
    })
  const read = (song: Song) => song.tracks.lead.notes!.map(({ at, length }) => [at, length])
  // From the second beat over the whole second bar.
  assert.deepEqual(read(repeatBar(written([[2, 8]]), 1)), [[2, 12]])
  assert.deepEqual(read(removeBar(written([[2, 8]]), 1)), [[2, 4]])
  // Struck in the repeated bar, it is struck again after four beats.
  assert.deepEqual(read(repeatBar(written([[4, 8]]), 1)), [
    [4, 4],
    [8, 8],
  ])
  // It ends inside the bar that is repeated: its end stays there.
  assert.deepEqual(read(repeatBar(written([[2, 3]]), 1)), [[2, 3]])
  // The longest note there can be stays valid.
  const song = written([[0, maxBars * 4]])
  assert.deepEqual(read(validateSong(repeatBar(song, 2))), [[0, maxBars * 4]])
})

test("la voce registrata segue le battute della canzone, senza scatti dove si taglia", () => {
  const rate = 8000
  const bar = rate * 2
  // Each bar of the voice has a level of its own.
  const sung = (levels: number[]): Take => ({
    samples: Float32Array.from({ length: levels.length * bar }, (_, i) => levels[Math.floor(i / bar)]),
    sampleRate: rate,
    bpm: 120,
    beats: levels.length * 4,
  })
  const heard = (take: Take) => {
    validateTake(take)
    return Array.from({ length: take.beats / 4 }, (_, i) => round(take.samples[(i + 0.5) * bar]))
  }
  const voice = sung([0.1, 0.2, 0.3, 0.4])
  assert.deepEqual(heard(takeAfter(voice, 4, 1, "repeat")), [0.1, 0.2, 0.2, 0.3, 0.4])
  assert.deepEqual(heard(takeAfter(voice, 4, 3, "repeat")), [0.1, 0.2, 0.3, 0.4, 0.4])
  assert.deepEqual(heard(takeAfter(voice, 4, 1, "remove")), [0.1, 0.3, 0.4])
  assert.deepEqual(heard(takeAfter(voice, 4, 0, "remove")), [0.2, 0.3, 0.4])
  // A shorter one is heard over and over: so it stays.
  assert.deepEqual(heard(takeAfter(sung([0.1, 0.2]), 4, 1, "repeat")), [0.1, 0.2, 0.2, 0.1, 0.2])
  // The part beyond the end of a song made shorter is kept.
  assert.deepEqual(heard(takeAfter(voice, 2, 0, "remove")), [0.2, 0.3, 0.4])
  const full = sung(Array.from({ length: maxBars }, (_, i) => i / 100))
  assert.equal(takeAfter(full, maxBars - 1, 3, "repeat").beats, maxBars * 4)
  // A held note that is cut anywhere never clicks: it moves no faster than it did.
  const held = { ...voice, samples: voice.samples.map((_, i) => Math.sin(i * 0.0817) * 0.9) }
  for (const what of ["repeat", "remove"] as const)
    for (const at of [0, 1, 2]) {
      const { samples } = takeAfter(held, 4, at, what)
      const steps = samples.subarray(40, -40).map((x, i) => Math.abs(samples[i + 41] - x))
      assert.ok(Math.max(...[...steps].filter((step) => step > 0.082)) <= 0.09, what + at)
    }
  // The recording itself is never touched.
  assert.deepEqual(heard(voice), [0.1, 0.2, 0.3, 0.4])
})

test("il solo fa sentire anche una traccia spenta, che poi torna spenta", () => {
  const demo = session(true)
  const off = setTrack(demo, "bass", { enabled: false })
  assert.equal(audible(off, "bass"), false)
  const alone = setTrack(off, "bass", { solo: true })
  assert.deepEqual(
    [alone.tracks.bass.enabled, audible(alone, "bass"), audible(alone, "drums")],
    [false, true, false],
  )
  assert.ok(score(alone).bass.length > 0)
  assert.deepEqual(setTrack(alone, "bass", { solo: false }).tracks, off.tracks)
  // Whoever turns off the track that is alone wants silence there, not everywhere.
  const both = setTrack(setTrack(demo, "bass", { solo: true }), "bass", { enabled: false })
  assert.deepEqual([both.tracks.bass.solo, audible(both, "drums")], [false, true])
  const asked = applyEdits(off, ["solo bass"]).song
  assert.deepEqual(
    [asked.tracks.bass.enabled, audible(asked, "bass"), audible(asked, "lead")],
    [false, true, false],
  )
})

test("provare altre percussioni non rovina il ritmo scritto", () => {
  const { song } = applyEdits(empty, ["sound percussion bongos", "figure percussion 1.2.1.2.1.2.1.2."])
  const notes: Note[] = [0, 1, 2, 3].map((at) => ({
    at,
    length: 0.24,
    pitch: [60, 61][at % 2],
    velocity: 0.8,
  }))
  const written = setTrack(song, "percussion", { notes })
  let tried = written
  for (const instrument of ["shaker", "cowbell", "congas", "taiko", "bongos"] as const)
    tried = setTrack(tried, "percussion", { instrument, ...changeSound(tried, "percussion", instrument) })
  assert.deepEqual(tried.tracks.percussion.notes, notes)
  assert.equal(tried.tracks.percussion.instrument, "bongos")
})

test("togliere una battuta porta via anche le sue pause", () => {
  const song = restBars(session(true), "drums", [1, 3])
  assert.deepEqual(removeBar(song, 1).tracks.drums.rests, [2])
  assert.deepEqual(repeatBar(song, 1).tracks.drums.rests, [1, 2, 4])
  assert.deepEqual(removeBar(song, 0).tracks.drums.rests, [0, 2])
})
