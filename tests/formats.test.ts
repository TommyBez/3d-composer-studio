import assert from "node:assert/strict"
import { test } from "node:test"
import { encodeWav } from "../src/audio/encoding.ts"
import { encodeMidi } from "../src/audio/midi.ts"
import { changeChords, repeatBar, restBars } from "../src/music/bars.ts"
import { applyEdits, describe } from "../src/music/edits.ts"
import { catalog } from "../src/music/catalog.ts"
import { maxNotes } from "../src/music/notation.ts"
import { parseProject, projectText, validateSong } from "../src/music/project.ts"
import {
  addTrack,
  isNewProject,
  maxBars,
  maxTrackName,
  maxTracks,
  session,
  setTrack,
  stemName,
  trackIds,
  type Project,
} from "../src/music/session.ts"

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
    ...[[-1], [maxBars], [1.5], [2, 1], [1, 1], ["1"], [null], "1", 3].map((rests) => ({
      ...json,
      song: {
        ...json.song,
        tracks: { ...json.song.tracks, bass: { ...json.song.tracks.bass, rests } },
      },
    })),
  ])
    assert.throws(() => parseProject(JSON.stringify(invalid)))
})

test("le pause passano per il file e per il MIDI, e i progetti di prima si aprono come prima", () => {
  const demo = session(true)
  const old = projectText({ song: demo })
  assert.ok(!old.includes("rests"))
  assert.deepEqual(parseProject(old).song, demo)
  const song = restBars(restBars(demo, "drums", [0, 1]), "vocal", [3])
  const saved = parseProject(projectText({ song })).song
  assert.deepEqual(saved, song)
  assert.deepEqual(saved.tracks.drums.rests, [0, 1])
  // A track that no longer rests leaves nothing behind in the file.
  const back = restBars(restBars(song, "drums", [0, 1], false), "vocal", [3], false)
  assert.equal(projectText({ song: back }), old)
  const drums = (of: typeof song) => {
    let ticks = 0
    const starts = []
    for (const { delta, status, data } of readMidi(encodeMidi(of)).at(-1)!) {
      ticks += delta
      if (status >> 4 === 9 && data[1]) starts.push(ticks / 480)
    }
    return starts
  }
  const heard = drums(demo)
  assert.ok(heard.some((at) => at < 7.9))
  assert.deepEqual(
    drums(song),
    heard.filter((at) => at > 7.9),
  )
})

test("il nome di una traccia passa per il file, per il MIDI e per il compositore", () => {
  const { song: two, id } = addTrack(setTrack(session(true), "bass", { name: "Low end" }), "lead")
  const song = setTrack(two, id, { name: "AC/DC" })
  assert.deepEqual(parseProject(projectText({ song })).song, song)
  const tracks = readMidi(
    encodeMidi(setTrack(song, id, { notes: [{ at: 0, length: 1, pitch: 60, velocity: 1 }] })),
  )
  const names = tracks.slice(1).map((events) => Buffer.from(meta(events, 3)!).toString())
  assert.ok(names.includes("Low end") && names.includes("AC/DC"), names.join())
  assert.match(describe(song), /^bass "Low end" /m)
  assert.equal(stemName("bass", song), "Low end - " + catalog[song.tracks.bass.instrument as "electric"].name)
  assert.match(stemName(id, song), /^AC DC - /)
  assert.throws(() => validateSong(setTrack(song, "bass", { name: "x".repeat(maxTrackName + 1) })))
  assert.equal(isNewProject({ song: setTrack(session(), "bass", { name: "Low end" }) }), false)
})

test("ripetere una battuta non crea mai un file che poi non si riapre", () => {
  const note = (at: number) => ({ at, length: 1, pitch: 60, velocity: 0.8 })
  const long = { ...session(), progression: Array(maxBars).fill("C") as string[] }
  const end = maxBars * 4 - 1
  const written = setTrack(long, "lead", { enabled: true, notes: [0, 100, end].map(note), rests: [31] })
  // It keeps what comes after its end, for when it is long again.
  const shorter = changeChords(written, ["C", "F"])
  assert.deepEqual(
    parseProject(projectText({ song: shorter })).song.tracks.lead.notes,
    written.tracks.lead.notes,
  )
  const longer = repeatBar(shorter, 0)
  assert.deepEqual(parseProject(projectText({ song: longer })).song.tracks.lead.notes, [0, 4, 104].map(note))
  // A part with no more room says so.
  const full = setTrack(long, "lead", { notes: Array.from({ length: maxNotes }, (_, i) => note(i % 8)) })
  assert.throws(() => repeatBar(changeChords(full, ["C", "F"]), 1), new RegExp(`up to ${maxNotes} notes`))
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
  // To the last bit, which the dither moves.
  for (const [i, sample] of [0, 32767, 32767, 16384, -32767, -16384].entries())
    assert.ok(Math.abs(wav.readInt16LE(44 + 2 * i) - sample) <= 1)
})

test("il bounce a 24 bit conserva i dettagli oltre i 16 bit, con padding RIFF solo alla fine", () => {
  const mono = Buffer.from(encodeWav([Float32Array.of(40 / 8388607, -0.25, 1.3)], 44100, 24))
  assert.equal(mono.readUInt16LE(34), 24)
  assert.equal(mono.readUInt32LE(40), 9)
  assert.equal(mono.length, 54)
  for (const [i, sample] of [40, -2097152, 8388607].entries())
    assert.ok(Math.abs(mono.readIntLE(44 + 3 * i, 3) - sample) <= 1)
  const stereo = Buffer.from(encodeWav([Float32Array.of(-1), Float32Array.of(1)], 48000, 24))
  assert.equal(stereo.readUInt32LE(28), 288000)
  assert.equal(stereo.readUInt16LE(32), 6)
  for (const [i, sample] of [-8388607, 8388607].entries())
    assert.ok(Math.abs(stereo.readIntLE(44 + 3 * i, 3) - sample) <= 1)
})

type MidiEvent = { delta: number; status: number; data: number[] }
function readMidi(bytes: Uint8Array) {
  const midi = Buffer.from(bytes)
  const tracks: MidiEvent[][] = []
  for (let at = 14; at < midi.length; at += 8 + midi.readUInt32BE(at + 4)) {
    const events: MidiEvent[] = []
    const end = at + 8 + midi.readUInt32BE(at + 4)
    let i = at + 8
    while (i < end) {
      let delta = midi[i] & 127
      while (midi[i++] & 128) delta = delta * 128 + (midi[i] & 127)
      const status = midi[i++]
      const size = status === 255 ? 2 + midi[i + 1] : status >> 4 === 12 ? 1 : 2
      events.push({ delta, status, data: [...midi.subarray(i, i + size)] })
      i += size
    }
    tracks.push(events)
  }
  return tracks
}
const meta = (events: MidiEvent[], type: number) =>
  events.find((e) => e.status === 255 && e.data[0] === type)?.data.slice(2)

test("trentadue tracce MIDI hanno ognuna il suo canale, la sua porta e il suo strumento", () => {
  const notes = [{ at: 0, length: 1, pitch: 60, velocity: 0.8 }]
  let song = setTrack(session(true), "drums", { instrument: "jazz" })
  const melodic = ["violin", "trumpet", "sitar", "marimba"] as const
  for (let i = 0; trackIds(song).length < maxTracks - 2; i++)
    song = addTrack(song, "lead", { instrument: melodic[i % 4], notes }).song
  song = addTrack(song, "drums", { instrument: "tr808", notes: [{ ...notes[0], pitch: 36 }] }).song
  song = addTrack(song, "percussion", { instrument: "taiko", notes: [{ ...notes[0], pitch: 102 }] }).song
  const [, ...parts] = readMidi(encodeMidi(song))
  assert.equal(parts.length, maxTracks - 1)
  const seats = new Set<string>()
  for (const events of parts) {
    const name = Buffer.from(meta(events, 3)!).toString()
    const [port] = meta(events, 33)!
    const channels = new Set(events.filter((e) => e.status < 240).map((e) => e.status & 15))
    assert.equal(channels.size, 1, name)
    const [channel] = channels
    const programs = events.filter((e) => e.status >> 4 === 12).map((e) => e.data[0])
    if (/^(Drums|Percussion)/.test(name)) {
      assert.deepEqual([port, channel], [0, 9], name)
      assert.deepEqual(programs, name === "Drums" ? [catalog.jazz.gm] : [])
      continue
    }
    assert.notEqual(channel, 9)
    assert.equal(programs.length, 1)
    assert.ok(!seats.has(port + "/" + channel), name)
    seats.add(port + "/" + channel)
  }
  assert.equal(seats.size, 27)
  const named = (name: string) => parts.find((p) => Buffer.from(meta(p, 3)!).toString() === name)!
  assert.ok(named("Melody 2 - Violin").some((e) => e.status >> 4 === 12 && e.data[0] === catalog.violin.gm))
  assert.ok(named("Percussion 2 - Taiko").some((e) => e.status === 0x99 && e.data[0] === 41))
})

test("un brano che sta in una porta MIDI non ne nomina nessuna, e la demo resta com’era", () => {
  const parts = readMidi(encodeMidi(session(true)))
  assert.ok(parts.every((events) => !meta(events, 33)))
  const programs = parts.flatMap((p) => p.filter((e) => e.status >> 4 === 12))
  const expected = [
    [0xc0, 16],
    [0xc1, 33],
    [0xc2, 1],
    [0xc3, 98],
    [0xc5, 81],
  ]
  assert.deepEqual(
    programs.map((e) => [e.status, e.data[0]]),
    expected,
  )
  const { song } = addTrack(session(true), "harmony", {
    instrument: "cello",
    notes: [{ at: 0, length: 1, pitch: 48, velocity: 0.8 }],
  })
  const names = readMidi(encodeMidi(song)).map((events) => Buffer.from(meta(events, 3)!).toString())
  assert.deepEqual(names.slice(1, 3), ["Chords", "Chords 2 - Cello"])
})
