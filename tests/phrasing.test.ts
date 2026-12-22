import assert from "node:assert/strict"
import { test } from "node:test"
import { exampleSong } from "../src/music/examples.ts"
import { applyEdits, describe, scoreError } from "../src/music/edits.ts"
import { arrangeTrack, score } from "../src/music/score.ts"
import { isNewProject, session, setTrack, styles, type TrackId } from "../src/music/session.ts"
import { mod, parseChord } from "../src/music/theory.ts"
import { parseProject, projectText } from "../src/music/project.ts"
import { evidence } from "../src/voice/analysis.ts"
import { detectNotes } from "../src/voice/melody.ts"
import { detectStrikes, pianoPattern } from "../src/voice/rhythm.ts"
import { melody } from "./sung-input.ts"

test("Vespro conserva i motivi di diversa durata e la melodia al salvataggio", () => {
  const song = exampleSong("Vespers")
  assert.equal(song.bpm, 116)
  assert.deepEqual(song.progression, ["Am9", "Dm9", "G13", "Cmaj9"])
  assert.equal(song.tracks.lead.notes?.length, 21)
  assert.equal(song.tracks.bass.figure?.length, 32)
  assert.equal(song.tracks.harmony.figure?.length, 64)
  assert.deepEqual(score(parseProject(projectText({ song })).song), score(song))
})

test("figure di due battute e accenti per le corsie di batteria continuano fino alla fine", () => {
  const a = "1--.5.3..4..5..."
  const b = "..5..3.2...3-4.."
  const run = applyEdits(session(), [
    "chords Dm7 G7 Am7 Cmaj7",
    "figure bass " + a + " " + b,
    "rhythm kick 0@112 8@73 | 2 6 8",
    "rhythm hat 0 2 4 6 8 10 12 14",
    "rhythm open 6@73 14@100",
    "notes lead 0:69:5@84 8:72:4@105",
  ])
  assert.deepEqual(run.rejected, [])
  const song = parseProject(projectText(run)).song
  assert.equal(song.tracks.bass.figure, a + b)
  const bass = arrangeTrack(song, "bass")
  const keys = (bar: number) => bass.filter((n) => Math.floor(n.at / 4) === bar).map((n) => n.at % 4)
  assert.deepEqual(keys(0), keys(2))
  assert.deepEqual(keys(1), keys(3))
  assert.notDeepEqual(keys(0), keys(1))
  assert.ok(bass.some((n) => n.pitch !== bass[0].pitch))
  const kicks = arrangeTrack(song, "drums").filter((n) => n.pitch === 36)
  assert.deepEqual(
    kicks.map((n) => n.at),
    [0, 2, 4.5, 5.5, 6, 8, 10, 12.5, 13.5, 14],
  )
  assert.equal(kicks[1].velocity, 73 / 127)
  assert.equal(score(song).drums.filter((n) => n.pitch === 42 || n.pitch === 46).length, 32)
  assert.equal(song.tracks.lead.notes![1].velocity, 105 / 127)
  assert.match(describe(song), /8:72:4@105/)
})

test("i controlli di sintesi si salvano senza sostituire le note e non si applicano alla presa vocale", () => {
  const song = session(true)
  const edits = ["attack lead 58", "touch lead 82", "motion lead 67", "release lead 22"]
  const changed = applyEdits(song, edits)
  assert.deepEqual(changed.accepted, edits)
  assert.equal(changed.song.tracks.lead.notes, song.tracks.lead.notes)
  assert.match(describe(changed.song), /motion=67/)
  assert.equal(parseProject(projectText(changed)).song.tracks.lead.touch, 0.82)
  const other = applyEdits(session(), ["touch piano 65"])
  assert.equal(isNewProject(other), false)
  const bad = [
    "motion vocal 55",
    "attack drums fast",
    "notes lead 0:69:3@128",
    "notes bass 0:40:1@0",
    "notes lead 4:64:5@10@20",
    "rhythm kick 0 | | 4",
    "rhythm kick 0 4@68 4@60",
    "figure bass 12.... .......1..",
  ]
  assert.deepEqual(applyEdits(song, bad).rejected, bad)
})

test("le consonanti separano note della stessa altezza anche senza silenzio tra le sillabe", () => {
  for (const rate of [44100, 48000]) {
    const pcm = new Float32Array(Math.round(rate * 2.41))
    const hits = [0, 0.375, 0.75, 1.125, 1.5, 1.75, 2]
    for (let i = 0; i < pcm.length; i++) {
      const t = i / rate
      const phase = t * 2 * Math.PI * 157
      const dt = t - hits.findLast((at) => at <= t)!
      const impulse = Math.min(1, dt / 0.008) * Math.exp(-dt / 0.048)
      pcm[i] =
        0.21 * Math.sin(phase) +
        0.061 * Math.sin(phase * 2) +
        impulse * (0.15 * Math.sin(phase * 8) + 0.09 * Math.sin(phase * 34))
    }
    const notes = detectNotes(pcm, rate)
    const strikes = detectStrikes(pcm, rate, notes)
    assert.equal(strikes.length, hits.length)
    assert.match(evidence(notes.slice(0, 1), strikes)!, /hum piano/)
    assert.equal(evidence(notes.slice(0, 1)), undefined)
    const song = session(true)
    const pattern = pianoPattern(strikes, song, 0, true)!
    assert.equal(pattern.period, 4)
    assert.deepEqual(
      pattern.strokes.map((s) => s.at),
      [0, 0.75, 1.5, 2.25, 3, 3.5],
    )
    const project = { song: setTrack(song, "piano", { pattern }) }
    assert.deepEqual(parseProject(projectText(project)).song.tracks.piano.pattern, pattern)
    const before = arrangeTrack(project.song, "piano")
    const after = arrangeTrack({ ...project.song, progression: ["Em7", "Cmaj7", "Dm7", "A7"] }, "piano")
    assert.notDeepEqual(
      before.map((n) => n.pitch),
      after.map((n) => n.pitch),
    )
    assert.deepEqual([...new Set(before.map((n) => n.at))], [...new Set(after.map((n) => n.at))])
    assert.equal(new Set(before.map((n) => n.at)).size, 24)
    const sung = melody(rate)
    assert.deepEqual(detectStrikes(sung, rate, detectNotes(sung, rate)), [])
  }
})

test("il piano accompagna senza un fondo indesiderato, anche quando gli accordi arrivano prima", () => {
  const keys = "sound piano piano"
  const progression = "chords Fm9 Bbm9 Eb13 Abmaj9"
  const pattern = "0:3@91 6:2@73 11:4@98 | 2:2@79 7:3@92 14:2@66"
  for (const start of [
    [keys, progression],
    [progression, keys],
  ]) {
    const changes = applyEdits(session(), [...start, "rhythm piano " + pattern])
    assert.deepEqual(changes.rejected, [])
    const song = parseProject(projectText(changes)).song
    assert.deepEqual(
      Object.keys(song.tracks).filter((k) => song.tracks[k as TrackId].enabled),
      ["piano"],
    )
    assert.ok(describe(song).includes(pattern))
    assert.equal(song.tracks.piano.pattern?.period, 8)
    const piano = arrangeTrack(song, "piano")
    const positions = (s: typeof piano) => [...new Set(s.map((n) => n.at))]
    assert.deepEqual(positions(piano), [0, 1.5, 2.75, 4.5, 5.75, 7.5, 8, 9.5, 10.75, 12.5, 13.75, 15.5])
    assert.equal(piano.filter((n) => n.at === 1.5).at(-1)?.velocity, 73 / 127)
    const other = applyEdits(song, ["chords Am7 Dm9 Em7 G13"])
    assert.equal(other.last, "piano")
    assert.equal(other.song.tracks.harmony.enabled, false)
    const moved = arrangeTrack(other.song, "piano")
    assert.deepEqual(positions(moved), positions(piano))
    assert.notDeepEqual(
      moved.map((n) => n.pitch),
      piano.map((n) => n.pitch),
    )
  }
  const pad = applyEdits(session(), [progression, "sound harmony pad", keys, "rhythm harmony " + pattern])
  assert.equal(parseProject(projectText(pad)).song.tracks.harmony.pattern?.period, 8)
  assert.equal(pad.song.tracks.harmony.enabled, true)
  assert.equal(applyEdits(session(), [progression]).song.tracks.harmony.enabled, true)
  assert.equal(applyEdits(session(), ["off harmony", progression]).song.tracks.harmony.enabled, false)
  const bad = [
    "-1",
    "0:0",
    "0:17",
    "3:",
    "16:1",
    "0:2@128",
    "4 4",
    "9 4",
    "| 4",
    "4 |",
    "0 | | 4",
    Array(9).fill("0:3").join(" | "),
  ].map((t) => "rhythm piano " + t)
  const invalid = applyEdits(pad.song, bad)
  assert.deepEqual(invalid.rejected, bad)
  assert.equal(invalid.song, pad.song)
})

test("le variazioni di melodia iniziano le battute su note dell'accordo e rimangono riproducibili", () => {
  const progression = ["Fm9", "Bbm9", "Eb13", "Abmaj9", "Dbmaj7", "Gm7b5", "C7", "Fm9"]
  for (const style of styles) {
    let song = { ...session(), style, progression }
    const variations = new Set<string>()
    for (let i = 0; i < 12; i++) {
      song = applyEdits(song, ["vary lead"]).song
      const part = arrangeTrack(song, "lead")
      variations.add(JSON.stringify(part))
      assert.deepEqual(arrangeTrack(song, "lead"), part)
      assert.ok(part.every((n) => n.length > 0 && n.at + n.length <= 32 && n.velocity <= 1 && n.velocity > 0))
      for (const [bar, symbol] of progression.entries()) {
        const chord = parseChord(symbol)!
        const first = part.find((n) => Math.floor(n.at / 4) === bar)!
        assert.ok(chord.tones.some((t) => mod(chord.root + t, 12) === first.pitch % 12))
      }
    }
    assert.ok(variations.size >= 8)
    const literal = applyEdits(song, ["notes lead 0:69:2@102"]).song
    assert.deepEqual(
      arrangeTrack(literal, "lead").map((n) => n.pitch),
      Array(8).fill(69),
    )
    const relative = applyEdits(literal, ["figure lead 1--............."]).song
    assert.equal(arrangeTrack(relative, "lead").length, 8)
  }
})

test("Notturno conserva gli otto accordi e passa dal piano a due mani a un quartetto", () => {
  const full = exampleSong("Nocturne")
  let song = full
  for (const [i, edits] of [
    ["off bass", "off drums", "off lead"],
    ["on bass", "on drums"],
    ["on lead"],
  ].entries()) {
    const result = applyEdits(song, edits)
    assert.deepEqual(result.rejected, [])
    assert.equal(scoreError(result), undefined)
    song = result.song
    const keys = arrangeTrack(song, "piano")
    const low = keys.filter((n) => n.pitch < 48)
    if (i === 0) {
      assert.deepEqual(
        Object.keys(song.tracks).filter((k) => song.tracks[k as TrackId].enabled),
        ["piano"],
      )
      assert.equal(low.length, 8)
      for (const [bar, note] of low.entries()) {
        assert.equal(note.pitch % 12, parseChord(song.progression[bar])!.bass)
        assert.equal(note.at, keys.find((n) => n.at >= bar * 4)!.at)
        assert.ok(note.at + note.length <= (bar + 1) * 4)
      }
    } else {
      assert.equal(low.length, 0)
    }
    assert.equal(song.tracks.piano.pattern, full.tracks.piano.pattern)
    assert.equal(song.tracks.piano.pattern?.strokes.length, 26)
    assert.equal(new Set(keys.map((n) => n.at)).size, 26)
  }
  assert.equal(song.tracks.lead.notes?.length, 22)
  assert.equal(song.tracks.bass.figure?.length, 32)
  assert.deepEqual(song.progression, ["Fm9", "Dbmaj9", "Bbm9", "C7b9", "Fm9", "Abmaj7", "Gm7b5", "C7alt"])
  assert.deepEqual(score(parseProject(projectText({ song })).song), score(full))
  const explicit = applyEdits(session(), ["sound piano piano", "notes piano 0:80:4"])
  assert.deepEqual(
    arrangeTrack(explicit.song, "piano").map((n) => n.pitch),
    Array(4).fill(80),
  )
})
