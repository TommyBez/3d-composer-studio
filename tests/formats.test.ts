import assert from "node:assert/strict"
import { test } from "node:test"
import { encodeWav } from "../src/audio/encoding.ts"
import { encodeMidi } from "../src/audio/midi.ts"
import { applyEdits } from "../src/music/edits.ts"
import { parseProject, projectText } from "../src/music/project.ts"
import { isNewProject, session, setTrack, type Project } from "../src/music/session.ts"

test("progetto e audio mono riaperti senza modificare i campioni", () => {
  const base = session()
  const samples = Float32Array.from({ length: 16003 }, (_, i) => Math.sin(i * 0.25) * 0.37)
  const project: Project = {
    song: setTrack(base, "vocal", { instrument: "bright", enabled: true }),
    take: { sampleRate: 8000, bpm: 120, beats: 4, samples: samples.subarray(2, 16002) },
  }
  const text = projectText(project)
  assert.deepEqual(parseProject(text), project)
  assert.ok(isNewProject(parseProject(projectText({ song: session() }))))
  assert.equal(isNewProject(project), false)
  const invalid = JSON.parse(text)
  invalid.vocal.beats = 8
  assert.throws(() => parseProject(JSON.stringify(invalid)))
})

test("nessun progetto incompatibile può raggiungere il sequenziatore", () => {
  const project = { song: session() }
  const json = JSON.parse(projectText(project))
  for (const invalid of [
    { ...json, format: "helium-99" },
    { ...json, song: { ...json.song, bpm: 0 } },
    { ...json, song: { ...json.song, progression: [] } },
    { ...json, song: { ...json.song, progression: ["C", "Q"] } },
    { ...json, song: { ...json.song, tracks: {} } },
    {
      ...json,
      song: {
        ...json.song,
        tracks: { ...json.song.tracks, bass: { ...json.song.tracks.bass, instrument: "choir" } },
      },
    },
    { ...json, vocal: { base64: "not a take", sampleRate: 16000, bpm: 90, beats: 8 } },
  ])
    assert.throws(() => parseProject(JSON.stringify(invalid)))
})

test("il cambio di timbro e il salvataggio conservano le note e le curve del canto", () => {
  const capture = applyEdits(session(), ["record lead"])
  assert.equal(capture.capture, "lead")
  const song = setTrack(capture.song, capture.capture, {
    enabled: true,
    notes: [
      {
        pitch: 67,
        at: 0,
        length: 1,
        velocity: 0.8,
        expression: [
          [-14, 85],
          [4, 101],
          [0, 76],
        ],
      },
      { pitch: 71, at: 1, length: 0.5, velocity: 0.6 },
    ],
  })
  const result = applyEdits(song, [
    "style Funk",
    "chords Cmaj9 Am7 Dm9 G13",
    "sound harmony rhodes",
    "sound lead flute",
  ])
  assert.deepEqual(result.rejected, [])
  const saved = parseProject(projectText(result)).song
  assert.deepEqual(saved.tracks.lead.notes, song.tracks.lead.notes)
  assert.equal(saved.tracks.lead.instrument, "flute")
  assert.equal(saved.tracks.harmony.instrument, "rhodes")
  assert.deepEqual(saved.progression, ["Cmaj9", "Am7", "Dm9", "G13"])
})

test("MIDI 1 con mappa tempo, marker di accordo e sette parti separate", () => {
  const song = session(true)
  const midi = Buffer.from(encodeMidi(song))
  assert.equal(midi.toString("ascii", 0, 4), "MThd")
  assert.equal(midi.readUInt16BE(8), 1)
  assert.equal(midi.readUInt16BE(10), 8)
  assert.equal(midi.readUInt16BE(12), 480)
  let index = 14
  const tracks = []
  while (index < midi.length) {
    assert.equal(midi.toString("ascii", index, index + 4), "MTrk")
    const size = midi.readUInt32BE(index + 4)
    const data = midi.subarray(index + 8, index + 8 + size)
    assert.deepEqual([...data.subarray(-3)], [255, 47, 0])
    tracks.push(data)
    index += 8 + size
  }
  assert.equal(index, midi.length)
  assert.equal(tracks.length, 8)
  const tempo = tracks[0].indexOf(Buffer.from([255, 81, 3]))
  assert.ok(tempo >= 0)
  assert.equal(tracks[0].readUIntBE(tempo + 3, 3), Math.round(60_000_000 / 122))
  assert.ok(tracks[0].includes("Fmaj7"))
  assert.ok(tracks.at(-1)?.includes(Buffer.from([0x99, 36])))
  assert.equal(Buffer.from(encodeMidi(setTrack(song, "bass", { solo: true }))).readUInt16BE(10), 2)
})

test("le tracce WAV sono stereo PCM16 interlacciate e non vanno in overflow", () => {
  const wav = Buffer.from(encodeWav([Float32Array.of(0, 1.08, -1.2), Float32Array.of(1, 0.5, -0.5)], 44100))
  assert.equal(wav.toString("ascii", 0, 4), "RIFF")
  assert.equal(wav.toString("ascii", 8, 12), "WAVE")
  assert.equal(wav.readUInt32LE(4), wav.length - 8)
  assert.equal(wav.readUInt16LE(22), 2)
  assert.equal(wav.readUInt32LE(24), 44100)
  assert.equal(wav.readUInt16LE(34), 16)
  assert.equal(wav.readUInt32LE(40), 12)
  assert.deepEqual(
    Array.from({ length: 6 }, (_, i) => wav.readInt16LE(44 + 2 * i)),
    [0, 32767, 32767, 16384, -32767, -16383],
  )
})

test("il bounce a 24 bit conserva i dettagli oltre i 16 bit, con padding RIFF solo alla fine", () => {
  const mono = Buffer.from(encodeWav([Float32Array.of(1 / 8388607, -0.25, 1.3)], 44100, 24))
  assert.equal(mono.readUInt16LE(34), 24)
  assert.equal(mono.readUInt32LE(40), 9)
  assert.equal(mono.length, 54)
  assert.equal(mono.readIntLE(44, 3), 1)
  assert.equal(mono.readIntLE(47, 3), -2097152)
  assert.equal(mono.readIntLE(50, 3), 8388607)
  const stereo = Buffer.from(encodeWav([Float32Array.of(-1), Float32Array.of(1)], 48000, 24))
  assert.equal(stereo.readUInt32LE(28), 288000)
  assert.equal(stereo.readUInt16LE(32), 6)
  assert.equal(stereo.readIntLE(44, 3), -8388607)
  assert.equal(stereo.readIntLE(47, 3), 8388607)
})
