import { test } from "node:test"
import assert from "node:assert/strict"
import { kitHits } from "../src/music/catalog.ts"
import { arrangeTrack, score, swung } from "../src/music/score.ts"
import { loopBeats, session, setTrack, type Note, type Song, type TrackId } from "../src/music/session.ts"
import {
  grids,
  nearestLine,
  noteFrom,
  noteOf,
  noteUnder,
  padKeys,
  pianoKeys,
  piecesOf,
  withNotes,
  type Played,
} from "../src/hands/keys.ts"

const straight: Song = { ...session(), swing: 0 }
const key = (pitch: number, from: number, to = from + 0.2, velocity = 0.8) => ({ pitch, from, to, velocity })
const written = (song: Song, id: TrackId, part: Note[], played: Played[], grid: number) =>
  withNotes(
    part,
    played.map((key) => noteOf(song, id, key, grid).note),
  )

test("i tasti del computer sono quelli di un pianoforte, e i tasti neri stanno nella fila sopra", () => {
  assert.equal(new Set(pianoKeys).size, 18)
  assert.equal(noteUnder("KeyA", straight, "lead", 60), 60)
  assert.equal(noteUnder("KeyW", straight, "lead", 60), 61)
  assert.equal(noteUnder("KeyK", straight, "lead", 60), 72)
  assert.equal(noteUnder("KeyZ", straight, "lead", 60), undefined)
  assert.equal(noteUnder("Quote", straight, "lead", 96), undefined, "oltre l'ultima nota non si suona")
})

test("sulla batteria ogni tasto è un pezzo e tutti i pezzi si raggiungono", () => {
  const reached = padKeys.map((code) => noteUnder(code, straight, "drums", 60))
  assert.deepEqual([...reached].sort(), [...kitHits].sort())
  assert.equal(reached[0], 36, "la cassa sta sotto il primo dito")
  const congas = setTrack(straight, "percussion", { instrument: "congas" })
  assert.deepEqual(piecesOf(congas, "percussion"), [63, 64, 62])
  assert.equal(noteUnder("KeyS", congas, "percussion", 60), 64)
  assert.equal(noteUnder("KeyU", congas, "percussion", 60), undefined)
})

test("una tastiera MIDI suona sempre qualcosa di sensato sullo strumento scelto", () => {
  assert.equal(noteFrom(64, straight, "piano"), 64)
  assert.equal(noteFrom(120, straight, "piano"), undefined)
  assert.equal(noteFrom(35, straight, "drums"), 36, "la seconda cassa è la cassa")
  assert.equal(noteFrom(57, straight, "drums"), 49)
  const congas = setTrack(straight, "percussion", { instrument: "congas" })
  for (let midi = 36; midi < 84; midi++)
    assert.ok([62, 63, 64].includes(noteFrom(midi, congas, "percussion")!), String(midi))
})

test("una nota va alla riga che si voleva colpire, contando lo swing che si sente", () => {
  assert.equal(nearestLine(straight, 1.04, 0.25), 1)
  assert.equal(nearestLine(straight, 1.21, 0.25), 1.25)
  assert.equal(nearestLine(straight, -0.03, 0.25), 0)
  assert.equal(nearestLine(straight, 1.234, 0), 1.234)
  // With a full triplet swing the second eighth is heard two thirds into the
  // beat, nearer to the next sixteenth than to its own place on the grid.
  const shuffle: Song = { ...straight, swing: 1, swings: 8 }
  const heard = swung(shuffle, 2.5)
  assert.ok(Math.abs(heard - 2.667) < 0.01)
  assert.equal(nearestLine(shuffle, heard, 0.5), 2.5)
  assert.equal(nearestLine(shuffle, heard, 0.25), 2.5)
  // Every line of every grid is heard again where it was played, even where a
  // swung eighth and a triplet fall on the same instant.
  const heardAt = (song: Song, at: number) =>
    Math.abs(at * 4 - Math.round(at * 4)) < 0.01 ? swung(song, at) : at
  for (const swings of [8, 16] as const)
    for (const swing of [0, 0.3, 0.66, 1])
      for (const { value: grid } of grids.filter(({ value }) => value))
        for (let line = 0; line < 4 / grid; line++) {
          const song: Song = { ...straight, swing, swings }
          const played = heardAt(song, line * grid)
          const chosen = heardAt(song, nearestLine(song, played, grid))
          assert.ok(Math.abs(chosen - played) < 1e-9, [swings, swing, grid, line].join(" "))
        }
})

test("ciò che si suona diventa note della parte, nel giro e senza doppioni", () => {
  const loop = loopBeats(straight)
  const notes = written(
    straight,
    "lead",
    [{ pitch: 60, at: 1, length: 0.5, velocity: 0.5 }],
    [
      key(60, 1.03, 1.98, 0.9),
      // Played on the second lap, a little early for the first beat.
      key(64, loop * 2 - 0.05, loop * 2 + 0.4),
      key(67, loop - 0.5, loop + 3),
      key(72, 2.02, 2.1),
    ],
    0.25,
  )
  assert.deepEqual(
    notes.map(({ pitch, at, length }) => [pitch, at, length]),
    [
      [64, 0, 0.5],
      [60, 1, 1],
      [72, 2, 0.08],
      [67, loop - 0.5, 0.5],
    ],
  )
  assert.equal(notes[1].velocity, 0.9, "la nota rifatta sostituisce quella di prima")
})

test("le note che il giro non mostra restano, e i colpi hanno la durata di un colpo", () => {
  const beyond = { pitch: 60, at: loopBeats(straight) + 2, length: 1, velocity: 0.5 }
  assert.ok(written(straight, "lead", [beyond], [key(62, 0)], 0.25).includes(beyond))
  const [hit] = written(straight, "drums", [], [key(36, 0.98, 3)], 0.25)
  assert.deepEqual([hit.at, hit.length], [1, 0.24])
})

test("una parte suonata a mano esce dal motore dove la si è sentita", () => {
  const groove: Song = { ...session(true), swing: 0.7, swings: 8, feel: "grid" }
  const wanted = [0, 0.5, 1, 1.5, 2.5, 3]
  const played = wanted.map((at) => key(60, swung(groove, at) + 0.02, swung(groove, at) + 0.3))
  const song = setTrack(groove, "lead", {
    notes: written(groove, "lead", [], played, 0.25),
    enabled: true,
  })
  assert.deepEqual(
    arrangeTrack(song, "lead").map((n) => n.at),
    wanted,
  )
  score(song).lead.forEach((n, i) => assert.ok(Math.abs(n.at - swung(groove, wanted[i])) < 0.02))
})

test("chi anticipa di un soffio il primo tempo intende il primo tempo", () => {
  const loop = loopBeats(straight)
  const tempo = (bpm: number): Song => ({ ...straight, bpm })
  const start = (song: Song, id: TrackId, from: number, to: number, grid = 0) =>
    noteOf(song, id, key(60, from, to), grid).note
  // 45 ms early at 120 BPM, and held: at the end it would last a tenth of a beat.
  const early = start(tempo(120), "lead", loop - 0.09, loop + 0.9)
  assert.deepEqual([early.at, early.length], [0, 0.9], "senza griglia finisce dove si è lasciato il tasto")
  assert.equal(start(tempo(120), "lead", loop - 0.13, loop + 0.9, 0.25).at, 0)
  // A sixteenth before the bar is not a mistake, not even in a fast song.
  for (const bpm of [55, 120, 200])
    assert.equal(start(tempo(bpm), "lead", loop - 0.25, loop + 1, 0.25).at, loop - 0.25)
  assert.equal(start(tempo(120), "lead", loop - 0.12, loop - 0.02).at, loop - 0.12, "una nota breve resta lì")
  assert.equal(start(tempo(120), "drums", loop - 0.06, loop).at, 0)
  assert.equal(start(tempo(120), "drums", loop - 0.12, loop).at, loop - 0.12)
  // Nothing is ever written on the very end, where a song has no notes.
  for (const from of [loop - 1e-5, loop - 0.00004, loop - 0.03]) {
    const { at, length } = start(straight, "lead", from, from + 0.01)
    assert.ok(at === 0 && length >= 0.06, String([from, at, length]))
  }
  // Before the song begins there is only its first beat.
  assert.deepEqual(
    [start(straight, "lead", -0.2, 0.8).at, start(straight, "lead", -0.2, 0.8).length],
    [0, 0.8],
  )
})

test("si sa quando il brano avrà finito di suonare la nota appena scritta", () => {
  const shuffle: Song = { ...straight, swing: 1, swings: 8 }
  // The offbeat eighth is heard late, and the note is over later than written.
  const heard = swung(shuffle, 2.5)
  const { note, over } = noteOf(shuffle, "lead", key(60, heard, heard + 0.1), 0.5)
  assert.equal(note.at, 2.5)
  assert.ok(over >= heard + 0.1 - 1e-9)
  // Moved later by the grid: the song has yet to reach it when the key is let go.
  const late = noteOf(straight, "lead", key(60, 0.9, 0.95), 0.5)
  assert.ok(late.note.at === 1 && late.over > 0.95 + 0.05)
  // A key held over the end of the loop: the note stops there.
  const loop = loopBeats(straight)
  const last = noteOf(straight, "lead", key(60, loop - 1, loop + 3), 0.25)
  assert.deepEqual([last.note.at, last.note.length, last.over], [loop - 1, 1, loop])
})
