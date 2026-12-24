import assert from "node:assert/strict"
import { test } from "node:test"
import { readMidi } from "../src/audio/midi-reader.ts"
import { encodeMidi } from "../src/audio/midi.ts"
import { exampleSong } from "../src/music/examples.ts"
import { projectText, parseProject } from "../src/music/project.ts"
import { score } from "../src/music/score.ts"
import { addTrack, audible, loopBeats, session, setTrack, trackIds, type Song } from "../src/music/session.ts"

const bytes = (text: string) => [...Buffer.from(text, "latin1")]
const chunk = (name: string, data: number[]) => {
  const size = Buffer.alloc(4)
  size.writeUInt32BE(data.length)
  return [...bytes(name), ...size, ...data]
}
const variable = (value: number): number[] =>
  value < 128 ? [value] : [...variable(value >> 7).map((byte) => byte | 128), value & 127]
const meta = (type: number, data: number[]) => [0xff, type, ...variable(data.length), ...data]
const title = (name: string) => meta(3, bytes(name))
const tempo = (bpm: number) => {
  const period = Math.round(60e6 / bpm)
  return meta(0x51, [period >> 16, (period >> 8) & 255, period & 255])
}
// Eventi con il loro istante in battiti, come li scriverebbe un sequencer.
type Timed = [beat: number, data: number[]]
function trackOf(events: Timed[], ppq = 96) {
  let last = 0
  const sorted = events.map((event, i) => [...event, i] as const).sort((a, b) => a[0] - b[0] || a[2] - b[2])
  const data = sorted.flatMap(([beat, data]) => {
    const tick = Math.round(beat * ppq)
    const wait = variable(tick - last)
    last = tick
    return [...wait, ...data]
  })
  return chunk("MTrk", [...data, 0, ...meta(0x2f, [])])
}
const note = (at: number, length: number, pitch: number, channel = 0, velocity = 100): Timed[] => [
  [at, [0x90 | channel, pitch, velocity]],
  [at + length, [0x80 | channel, pitch, 0]],
]
const file = (tracks: number[][], format = 1, ppq = 96) =>
  new Uint8Array([...chunk("MThd", [0, format, 0, tracks.length, ppq >> 8, ppq & 255]), ...tracks.flat()])
const heard = (song: Song) => trackIds(song).filter((id) => audible(song, id))

test("un brano esportato in MIDI e riaperto conserva tempo, accordi, tracce, suoni e note", () => {
  const disco = addTrack(session(true), "harmony", { instrument: "strings" }).song
  for (const song of [disco, exampleSong("Vespers"), exampleSong("Nocturne")]) {
    const opened = readMidi(encodeMidi(song))
    assert.equal(opened.song.bpm, song.bpm)
    assert.deepEqual(opened.song.progression, song.progression)
    assert.equal(opened.bars, song.progression.length)
    assert.equal(opened.left, 0)
    const played = score(song)
    const again = score(opened.song)
    const ids = trackIds(song).filter((id) => played[id].length)
    assert.deepEqual(heard(opened.song), ids)
    for (const id of ids) {
      const before = song.tracks[id]
      const after = opened.song.tracks[id]
      assert.equal(after.instrument, before.instrument, id)
      const beaten = id === "drums" || id === "percussion"
      if (!beaten) {
        assert.ok(Math.abs(after.volume - before.volume) < 0.01, id)
        assert.ok(Math.abs(after.pan - before.pan) < 0.01, id)
      }
      // Entro un tick, e con lo stesso livello. Due colpi più vicini di un tick
      // possono scambiarsi di posto.
      const rest = [...again[id]]
      for (const n of played[id]) {
        const i = rest.findIndex((m) => m.pitch === n.pitch && Math.abs(m.at - n.at) < 0.003)
        assert.ok(i >= 0, id + " " + n.at)
        const [m] = rest.splice(i, 1)
        const next = played[id].find((other) => other.pitch === n.pitch && other.at > n.at)
        const length = Math.min(n.length, (next?.at ?? Infinity) - n.at)
        assert.ok(Math.abs(m.length - length) < 0.005, id + " " + n.at)
        const level = Math.abs(m.velocity * after.volume - n.velocity * before.volume)
        assert.ok(level < 0.02, id + " " + n.at)
      }
      assert.equal(rest.length, 0, id)
    }
    // Il risultato è un progetto valido.
    assert.deepEqual(parseProject(projectText({ song: opened.song })).song.progression, song.progression)
  }
})

test("un file a traccia unica si divide per canale, sceglie i ruoli e ricava gli accordi", () => {
  const chords = [
    [57, 60, 64],
    [53, 57, 60],
    [48, 52, 55],
    [55, 59, 62],
  ]
  const events: Timed[] = [
    [0, tempo(96)],
    [0, [0xc0, 48]],
    [0, [0xc1, 33]],
    [0, [0xc2, 73]],
    [0, [0xb0, 7, 90]],
    [0, [0xb1, 7, 90]],
    [0, [0xb2, 7, 90]],
    [0, [0xb2, 10, 127]],
  ]
  for (const [bar, chord] of chords.entries()) {
    for (const pitch of chord) events.push(...note(4 + bar * 4, 4, pitch))
    for (let i = 0; i < 4; i++) events.push(...note(4 + bar * 4 + i, 0.9, chord[0] - 24, 1))
    events.push(...note(4 + bar * 4, 1.5, chord[2] + 24, 2), ...note(6 + bar * 4, 1.5, chord[1] + 24, 2))
    // Cassa e rullante con i numeri alternativi, un tamburello e le conga.
    events.push(...note(4 + bar * 4, 0.1, 35, 9), ...note(5 + bar * 4, 0.1, 40, 9))
    events.push(...note(6 + bar * 4, 0.1, 54, 9), ...note(7 + bar * 4, 0.1, 63, 9))
  }
  const { song, bars } = readMidi(file([trackOf(events)], 0))
  assert.equal(song.bpm, 96)
  // La battuta vuota all'inizio non c'è più.
  assert.equal(bars, 4)
  assert.deepEqual(song.progression, ["Am", "F", "C", "G"])
  assert.deepEqual(heard(song), ["harmony", "bass", "percussion", "percussion2", "lead", "drums"])
  assert.equal(song.tracks.harmony.instrument, "strings")
  assert.equal(song.tracks.bass.instrument, "electric")
  assert.equal(song.tracks.lead.instrument, "flute")
  assert.equal(song.tracks.lead.pan, 1)
  assert.equal(song.tracks.percussion.instrument, "tamb")
  assert.equal(song.tracks["percussion2" as "percussion"].instrument, "congas")
  assert.deepEqual(
    song.tracks.drums.notes!.slice(0, 2).map(({ at, pitch }) => [at, pitch]),
    [
      [0, 36],
      [1, 38],
    ],
  )
  // Cursori uguali nel file: resta l'equilibrio dello studio.
  assert.equal(song.tracks.harmony.volume, session().tracks.harmony.volume)
})

test("legge lo stato sottinteso, la velocità zero, il pedale e le note rimaste giù", () => {
  const events: Timed[] = [
    [0, [0xb0, 64, 127]],
    [0, [0x90, 60, 80]],
    // Stesso stato, senza ripeterlo: fine della prima nota e inizio della seconda.
    [1, [60, 0]],
    [1, [64, 80]],
    [2, [64, 0]],
    [4, [0xb0, 64, 0]],
    [4, [0x90, 67, 80]],
    [8, meta(1, bytes("fine"))],
  ]
  const { song } = readMidi(file([trackOf(events)]))
  const notes = trackIds(song).flatMap((id) => song.tracks[id].notes ?? [])
  assert.deepEqual(
    notes.map(({ at, length, pitch }) => [at, length, pitch]),
    [
      [0, 4, 60],
      [1, 3, 64],
      [4, 4, 67],
    ],
  )
})

test("tiene il tempo prevalente e riporta i tempi estremi al passo dello studio", () => {
  const line = (bars: number) => Array.from({ length: bars * 4 }, (_, i) => note(i, 1, 60 + (i % 5))).flat()
  const changing: Timed[] = [[0, tempo(100)], [4, tempo(140)], [30, tempo(90)], ...line(8)]
  assert.equal(readMidi(file([trackOf(changing)])).song.bpm, 140)
  const slow = readMidi(file([trackOf([[0, tempo(40)], ...line(2)])]))
  assert.equal(slow.song.bpm, 80)
  assert.equal(slow.bars, 4)
  assert.equal(slow.song.tracks.lead.notes![1].at, 2)
  const fast = readMidi(file([trackOf([[0, tempo(240)], ...line(8)])]))
  assert.equal(fast.song.bpm, 120)
  assert.equal(fast.bars, 4)
})

test("di un file lungo restano le prime 128 battute e al massimo 32 tracce", () => {
  const tracks = Array.from({ length: 40 }, (_, i) =>
    trackOf([[0, [0xc0, i]], ...Array.from({ length: 600 }, (_, n) => note(n, 0.5, 60 + (i % 12))).flat()]),
  )
  const { song, bars, parts, left } = readMidi(file(tracks))
  assert.equal(bars, 150)
  assert.equal(song.progression.length, 128)
  assert.equal(parts, 40)
  assert.equal(trackIds(song).length, 32)
  assert.equal(heard(song).length + left, 40)
  for (const id of heard(song))
    assert.ok(song.tracks[id].notes!.every((n) => n.at + n.length <= loopBeats(song)))
  assert.ok(parseProject(projectText({ song })))
})

test("in un file MIDI un tasto si rialza sempre prima di essere premuto di nuovo", () => {
  const song = exampleSong("Disco")
  const down = new Set<string>()
  const midi = encodeMidi(song)
  // Ricostruisce gli eventi con la stessa lettura e guarda le note di ogni parte.
  const { song: opened } = readMidi(midi)
  for (const id of trackIds(opened)) {
    for (const n of opened.tracks[id].notes ?? []) {
      const overlap = opened.tracks[id].notes!.some(
        (m) => m !== n && m.pitch === n.pitch && m.at > n.at && m.at < n.at + n.length - 1e-6,
      )
      if (overlap) down.add(id)
    }
  }
  assert.deepEqual([...down], [])
})

test("i marcatori sono accordi solo quando lo sembrano davvero, e i testi non lo sono mai", () => {
  const chord: Timed[] = [0, 4, 8, 12].flatMap((at) => [60, 64, 67].flatMap((pitch) => note(at, 4, pitch)))
  const opened = (events: Timed[]) => readMidi(file([trackOf([...events, ...chord])])).song.progression
  const mark = (at: number, text: string): Timed => [at, meta(6, bytes(text))]
  assert.deepEqual(opened([mark(0, "Cmaj7"), mark(4, "Am7"), mark(8, "F")]), ["Cmaj7", "Am7", "F", "F"])
  // Le lettere delle sezioni.
  assert.deepEqual(opened([mark(0, "A"), mark(8, "B")]), ["C", "C", "C", "C"])
  assert.deepEqual(opened([mark(0, "Intro"), mark(4, "Verse"), mark(8, "G")]), ["C", "C", "C", "C"])
  // Le sillabe di una canzone: «la», «re», «si» sono anche nomi di note.
  const lyrics = ["la", "re", "si", "mi"].map((text, i): Timed => [i * 4, meta(5, bytes(text))])
  assert.deepEqual(opened(lyrics), ["C", "C", "C", "C"])
})

test("una linea con la rotella del pitch resta un canto, con le sue curve", () => {
  const wheel = (at: number, value: number): Timed => [at, [0xe0, value & 127, value >> 7]]
  const range: Timed[] = [
    [0, [0xb0, 101, 0]],
    [0, [0xb0, 100, 0]],
    [0, [0xb0, 6, 12]],
  ]
  // Un'ottava di escursione: un dodicesimo della corsa è un semitono.
  const semitone = 8192 + Math.round(8191 / 12)
  const events = [...range, ...note(0, 2, 72), wheel(1, semitone), wheel(2, 8192), ...note(2, 1, 74)]
  const { song } = readMidi(file([trackOf(events)]))
  const [bent, straight] = song.tracks.lead.notes!
  assert.equal(bent.expression![0][0], 0)
  assert.equal(bent.expression!.at(-1)![0], 100)
  assert.equal(straight.expression, undefined)
  // Il giro completo di un canto con le curve.
  const curve = Array.from({ length: 16 }, (_, i): [number, number] => [i * 8 - 60, 70 + i * 3])
  const sung = { at: 0, length: 4, pitch: 69, velocity: 0.8, expression: curve }
  const lead = setTrack(session(), "lead", { enabled: true, notes: [sung] })
  const back = readMidi(encodeMidi(lead)).song.tracks.lead.notes![0].expression!
  for (const [i, [cents, level]] of back.entries()) {
    const [near, loud] = curve[Math.round((i / (back.length - 1)) * 15)]
    assert.ok(Math.abs(cents - near) <= 9 && Math.abs(level - loud) <= 4, i + ": " + cents + " " + level)
  }
})

test("dice quando il file non è in quattro quarti", () => {
  const meter = (above: number, below: number) => {
    const signature: Timed = [0, meta(0x58, [above, Math.log2(below), 24, 8])]
    return readMidi(file([trackOf([signature, ...note(0, 1, 60)])])).meter
  }
  assert.equal(meter(3, 4), "3/4")
  assert.equal(meter(6, 8), "6/8")
  assert.equal(meter(4, 4), undefined)
  assert.equal(meter(2, 4), undefined)
  assert.equal(meter(2, 2), undefined)
})

test("un file rovinato o senza note si rifiuta, uno tagliato si apre fin dove arriva", () => {
  assert.throws(() => readMidi(new Uint8Array(bytes("RIFF1234WAVE"))), /not a MIDI file/)
  assert.throws(() => readMidi(new Uint8Array()), /not a MIDI file/)
  assert.throws(() => readMidi(file([trackOf([[0, title("Vuoto")]])])), /no notes/)
  const whole = file([trackOf(Array.from({ length: 16 }, (_, i) => note(i, 1, 60)).flat())])
  const { song } = readMidi(whole.slice(0, whole.length - 40))
  const notes = song.tracks.lead.notes!
  assert.ok(notes.length > 8 && notes.length < 16)
})
