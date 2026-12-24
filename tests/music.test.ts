import { test } from "node:test"
import assert from "node:assert/strict"
import {
  changeChords,
  isResting,
  removeBar,
  repeatBar,
  restBars,
  restSpans,
  restText,
} from "../src/music/bars.ts"
import { applyEdits, describe } from "../src/music/edits.ts"
import {
  changeKey,
  loopBeats,
  isNewProject,
  isFree,
  maxBars,
  session,
  setTrack,
  styles,
  synthParams,
  roles,
  tracks,
  addTrack,
  feels,
  roleOf,
  trackIds,
  type Channel,
  type Song,
  type TrackId,
} from "../src/music/session.ts"
import { keyboardVoicings } from "../src/music/voicing.ts"
import { arrangeTrack, auditionNotes, score, wholePart } from "../src/music/score.ts"
import { chordAt, parseChord, transposed, qualities } from "../src/music/theory.ts"
import { entry, kitHits, type SynthSound } from "../src/music/catalog.ts"
import { occurrences } from "../src/audio/timeline.ts"
import { gatewayBody } from "../server/cloud.ts"
import { parseCommands } from "../server/prompt.ts"

test("il progetto iniziale è silenzioso e nessun testo naturale può attivare i comandi musicali", () => {
  const song = session()
  assert.equal(Object.values(score(song)).flat().length, 0)
  assert.equal(song.tracks.lead.notes, undefined)
  const phrases = [
    "Crea una base a 122 BPM",
    "Some disco chords please",
    "suona il piano",
    "cambia il basso",
    "riproduci",
    "turn up the synth",
    "aggiungi un arpeggio",
    "esegui un comando",
  ]
  const result = applyEdits(song, phrases)
  assert.equal(result.song, song)
  assert.deepEqual(result.rejected, phrases)
  assert.deepEqual(result.accepted, [])
  assert.match(describe(song), /Active tracks: none/)
  assert.equal(Object.values(score(session(true))).filter((arr) => arr.length).length, 7)
})

test("solo stato musicale e testo vanno al compositore, nessun formato audio", () => {
  const prompt = 'Cambia il timbro "della melodia"'
  const state = describe(session(true), "lead")
  const body = gatewayBody(prompt, state)
  assert.equal(body.model, "google/gemini-helium")
  assert.equal(body.messages.length, 2)
  assert.ok(body.messages.every((m) => typeof m.content === "string"))
  assert.ok(body.messages[1].content.includes(JSON.stringify(prompt)))
  assert.ok(body.messages[1].content.includes(state))
  assert.equal(body.response_format.json_schema.strict, true)
  assert.throws(() => parseCommands(["sound piano house", null]))
  assert.throws(() => parseCommands(Array(161).fill("play")))
})

test("le note e i motivi del modello controllano davvero gli eventi, con cambio di tonalità reversibile", () => {
  const before = session()
  const commands = [
    "chords Fm7 Dbmaj7 Abmaj7 Eb7",
    "figure bass 1..5..3.1..4.3..",
    "notes lead 0:65:4 4:68:3 10:72:5",
    "sound lead flute",
    "pan lead 20",
  ]
  const { song, accepted, rejected } = applyEdits(before, commands)
  assert.deepEqual(accepted, commands)
  assert.deepEqual(rejected, [])
  assert.equal(song.tracks.lead.pan, -0.6)
  assert.equal(song.tracks.lead.instrument, "flute")
  assert.equal(song.tracks.lead.notes?.length, 12)
  const repeated = arrangeTrack(song, "lead")
  assert.deepEqual(
    repeated.slice(0, 4).map((n) => n.at),
    [0, 1, 2.5, 4],
  )
  assert.deepEqual(
    repeated.slice(0, 4).map((n) => n.pitch),
    [65, 68, 72, 65],
  )
  const bass = arrangeTrack(song, "bass")
  assert.deepEqual(
    bass.filter((n) => n.at % 4 === 0).map((n) => n.pitch % 12),
    [5, 1, 8, 3],
  )
  assert.equal(bass[1].pitch - bass[0].pitch, 12)
  const higher = changeKey(song, "G")
  assert.deepEqual(higher.progression, ["Gm7", "Ebmaj7", "Bbmaj7", "F7"])
  assert.deepEqual(
    arrangeTrack(higher, "lead").map((n) => n.pitch),
    repeated.map((n) => n.pitch + 2),
  )
  assert.deepEqual(before, session())
  assert.equal(song.tracks.piano, before.tracks.piano)
})

test("sigle musicali, alterazioni e rivolti", () => {
  assert.equal(parseChord("D-7")?.name, "Dm7")
  assert.equal(parseChord("Gbmaj9")?.name, "Gbmaj9")
  assert.equal(parseChord("Fa♯m7")?.name, "F#m7")
  assert.equal(parseChord("FM7")?.name, "Fmaj7")
  assert.equal(parseChord("Fadd9")?.name, "Fadd9")
  assert.equal(parseChord("Faug")?.name, "Faug")
  assert.equal(parseChord("Fa")?.name, "F")
  assert.equal(transposed("Em7/B", 3), "Gm7/D")
  assert.equal(parseChord("C/flute"), null)
  assert.equal(parseChord("Cconstructor"), null)
  assert.equal(parseChord("Do bar"), null)
  assert.deepEqual(parseChord("C7alt")?.tones, [0, 4, 8, 10, 15])
  assert.equal(transposed("Ab7(b9)", 2), "Bb7b9")
  assert.equal(parseChord("DbMaj9")?.name, "Dbmaj9")
  assert.equal(parseChord("Bm7b5")?.name, parseChord("Bø7")?.name)
  assert.deepEqual(parseChord("Dm6/9")?.tones, [0, 3, 7, 9, 14])
  assert.equal(parseChord("E♭13sus")?.name, "Eb13sus4")
  for (const name of qualities) {
    for (const root of ["C", "F#", "Ab"]) {
      const label = root + name
      const chord = parseChord(label)!
      assert.equal(chord.name, label)
      for (const bass of [false, true]) {
        const before = setTrack(session(), "bass", { enabled: bass })
        const chordPart = applyEdits(before, ["chords " + label, "sound piano piano", "rhythm piano 0:4"])
        const pitches = arrangeTrack(chordPart.song, "piano").map((n) => n.pitch)
        assert.ok(pitches.length >= 3, label)
        assert.ok(pitches.every((p) => chord.tones.some((t) => (chord.root + t) % 12 === p % 12)))
        assert.equal(new Set(pitches).size, pitches.length)
      }
    }
  }
})

test("cambiare una corsia della batteria conserva il resto della parte", () => {
  const original = session(true)
  const result = applyEdits(original, ["rhythm kick 0 7 11 14"])
  const beats = arrangeTrack(result.song, "drums")
  const old = arrangeTrack(original, "drums")
  assert.deepEqual(
    beats.filter((x) => x.pitch !== 36),
    old.filter((x) => x.pitch !== 36),
  )
  assert.deepEqual(
    beats.filter((x) => x.pitch === 36 && x.at < 4).map((x) => x.at),
    [0, 1.75, 2.75, 3.5],
  )
  assert.deepEqual(applyEdits(original, ["rhythm hat 0 16"]).rejected, ["rhythm hat 0 16"])
})

test("il validatore blocca istruzioni malformate e limita l’estensione della partitura", () => {
  const invalid = [
    "sound piano live",
    "sound constructor natural",
    "notes bass -1:36:3",
    "notes lead 1:55:1:4",
    "notes lead 64:12:8",
    "bpm NaN",
    "chords" + " C".repeat(33),
    "figure arp ................",
    "tempo 400",
    "on drums extra",
    "solo __proto__",
    "record harmony",
    "play audio.mp3",
    "<script>alert(1)</script>",
  ]
  const song = session()
  const result = applyEdits(song, invalid)
  assert.strictEqual(result.song, song)
  assert.deepEqual(result.rejected, invalid)
  const restricted = applyEdits(song, ["bpm 500", "volume bass -80", "pan lead 240", "master 165"])
  assert.equal(restricted.song.bpm, 200)
  assert.equal(restricted.song.volume, 1)
  assert.equal(restricted.song.tracks.lead.pan, 1)
  assert.equal(restricted.song.tracks.bass.volume, 0)
  assert.throws(() => setTrack(song, "bass", { instrument: "live" }))
})

test("tutti gli stili e i timbri producono note finite, ordinate, dentro il giro e l’estensione", () => {
  for (const id of roles)
    for (const instrument of tracks[id].sounds)
      for (const style of styles) {
        const base = { ...session(), style, swing: 1, progression: ["Dbm9", "D7sus4", "Bdim7", "G13"] }
        const song = setTrack(base, id, { instrument, enabled: true })
        const part = score(song)[id]
        if (id === "vocal") {
          assert.equal(part.length, 0)
          continue
        }
        const label = [style, id, instrument].join(" ")
        assert.ok(part.length, label)
        const { range, hits = kitHits } = entry(instrument as SynthSound)
        const beats = loopBeats(song) + 1e-8
        let previous = -1
        for (const n of part) {
          const inside = range ? n.pitch >= range[0] && n.pitch <= range[1] : hits.includes(n.pitch)
          if (!(n.at >= previous && n.at >= 0 && n.length > 0 && n.at + n.length <= beats))
            assert.fail(label + " at " + n.at)
          if (!(Number.isInteger(n.pitch) && inside)) assert.fail(label + " pitch " + n.pitch)
          if (!(n.velocity > 0 && n.velocity <= 1)) assert.fail(label + " velocity " + n.velocity)
          previous = n.at
        }
      }
})

test("il trasporto riprende le note sospese e include ogni attacco una sola volta a cavallo del loop", () => {
  const part = [
    { at: 0, length: 2, pitch: 72, velocity: 1 },
    { at: 3, length: 1, pitch: 69, velocity: 1 },
  ]
  const played: number[][] = []
  const emit = (_: unknown, at: number, offset: number) => played.push([at, offset])
  occurrences(part, 4, 1, 3, true, emit)
  occurrences(part, 4, 3, 4, false, emit)
  occurrences(part, 4, 4, 4.1, false, emit)
  occurrences(part, 4, 4.1, 7, false, emit)
  assert.deepEqual(played, [
    [1, 1],
    [3, 0],
    [4, 0],
  ])
  const lap: number[] = []
  occurrences(
    [{ at: 0.32, pitch: 72, length: 0.5, velocity: 1 }],
    4,
    0.32 + 1e-14,
    4.32 + 1e-14,
    true,
    (_, __, offset) => lap.push(offset),
  )
  assert.deepEqual(lap, [0])
})

test("la partitura in memoria coincide sempre con un calcolo da zero dopo modifiche casuali", async () => {
  let seed = 41
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]
  const grids = ["1..5..3.1..4.3..", "x..x..x...x-----", "1-.4..3-.2..4-1.1-.5..3-.4..5.1."]
  const progressions = [["C"], ["Dm7", "G7"], ["Am9", "Dm9", "G13", "Cmaj9"], ["C7alt", "F#m7b5", "Bb/D"]]
  const notes = () =>
    Array.from({ length: 1 + Math.floor(random() * 6) }, (_, i) => ({
      at: i,
      length: 0.5,
      pitch: pick([38, 42, 46, 60, 67]),
      velocity: 0.7,
    }))
  const patches: ((song: Song, id: TrackId) => Partial<Channel>)[] = [
    (song, id) => ({ enabled: !song.tracks[id].enabled }),
    (song, id) => ({ enabled: true, solo: !song.tracks[id].solo }),
    (_, id) => ({ instrument: pick(tracks[roleOf(id)].sounds) }),
    () => ({ volume: pick([0, 0.3, 0.8]) }),
    () => ({ variant: Math.floor(random() * 12), notes: undefined }),
    () => ({ octave: pick([-2, -1, 0, 1, 2]) }),
    () => ({ notes: notes() }),
    () => ({ figure: pick(grids) }),
    (_, id) =>
      ["piano", "harmony"].includes(roleOf(id))
        ? { pattern: { period: pick([4, 8]), strokes: [{ at: random() * 3, length: 0.5, velocity: 0.8 }] } }
        : { notes: undefined },
    () => ({ rests: pick([undefined, [], [0], [1, 2], [0, 3, 9]]) }),
  ]
  let song = session(true)
  const history = [song]
  for (let step = 0; step < 500; step++) {
    const from = random() < 0.12 ? pick(history) : song
    const id = pick(trackIds(from))
    if (from !== song) song = from
    else if (random() < 0.08 && trackIds(song).length < 14)
      song = addTrack(song, pick(["bass", "piano", "harmony", "drums", "lead"] as const)).song
    else if (random() < 0.3)
      song = {
        ...song,
        ...pick<Partial<Song>>([
          { bpm: 55 + Math.floor(random() * 145) },
          { swing: random() },
          { swings: pick([8, 16, undefined]) },
          { feel: pick([...feels, undefined]) },
          { style: pick(styles) },
          { progression: pick(progressions) },
          { volume: random() },
          { phaser: !song.phaser },
        ]),
      }
    else song = setTrack(song, id, pick(patches)(song, id))
    history.push(song)
    // A new instance of the module has nothing in memory.
    const fresh = await import("../src/music/score.ts?" + step)
    assert.deepEqual(score(song), fresh.score(song))
    for (const each of trackIds(song)) {
      assert.deepEqual(arrangeTrack(song, each), fresh.arrangeTrack(song, each))
      assert.deepEqual(wholePart(song, each), fresh.wholePart(song, each))
    }
    assert.deepEqual(auditionNotes(song, id, 4), fresh.auditionNotes(song, id, 4))
    // A move of the mixer alone returns the very same arrays.
    const played = score(song)
    const knob = pick(["pan", "reverb", "delay", "tone", ...synthParams])
    const mixed = setTrack({ ...song, volume: random() }, id, { [knob]: random() })
    for (const each of trackIds(song)) if (played[each].length) assert.equal(score(mixed)[each], played[each])
    const chords = song.progression.map(chordAt)
    const { instrument } = song.tracks.piano
    const bass = song.tracks.bass.enabled
    const voicing = await import("../src/music/voicing.ts?" + step)
    assert.deepEqual(
      keyboardVoicings(chords, "piano", instrument, bass),
      voicing.keyboardVoicings(chords, "piano", instrument, bass),
    )
  }
  // The left hand of a keyboard depends on who else is playing.
  const trio = ["bass2", "piano", "harmony"] as const
  song = addTrack(session(), "bass", { enabled: false }).song
  for (const id of ["piano", "harmony"] as const) song = setTrack(song, id, { instrument: "piano" })
  for (const id of [...trio, ...trio, "piano", "bass2", "harmony", "piano", "bass", "harmony"] as const) {
    song = setTrack(song, id, { enabled: !song.tracks[id].enabled })
    const fresh = await import("../src/music/score.ts?trio-" + history.push(song))
    assert.deepEqual(score(song), fresh.score(song))
  }
})

test("una traccia in pausa salta le note di quelle battute e ferma alla stanghetta quelle tenute", () => {
  const n = (at: number, length: number, pitch = 60) => ({ at, length, pitch, velocity: 0.8 })
  const notes = [
    n(0, 9),
    n(3, 1, 62),
    n(3.98, 1, 64),
    n(4, 1, 65),
    n(7.5, 4, 67),
    n(7.98, 1, 69),
    n(13, 3, 71),
  ]
  const written = setTrack(session(), "lead", { enabled: true, notes })
  const song = setTrack(written, "lead", { rests: [1] })
  // An attack a hair before the line belongs to the bar it announces.
  assert.deepEqual(arrangeTrack(song, "lead"), [n(0, 4), n(3, 1, 62), n(7.98, 1, 69), n(13, 3, 71)])
  assert.equal(song.tracks.lead.notes, notes)
  assert.equal(wholePart(song, "lead"), arrangeTrack(written, "lead"))
  // At the seam of the loop the next bar is the first one.
  const seam = setTrack(written, "lead", { notes: [n(15.98, 0.02)], rests: [0] })
  assert.deepEqual(arrangeTrack(seam, "lead"), [])
  assert.equal(arrangeTrack(setTrack(seam, "lead", { rests: [3] }), "lead").length, 1)
  assert.deepEqual(score(setTrack(song, "lead", { rests: [0, 1, 2, 3] })).lead, [])
})

test("ogni parte automatica suona uguale nelle battute in cui la traccia non tace", () => {
  const progression = ["Dm9", "G13", "Cmaj9", "A7alt", "Dm9", "G7"]
  const rests = [0, 2, 3]
  const silent = (at: number) => rests.includes(Math.floor(at / 4))
  for (const style of styles) {
    let full: Song = { ...session(), style, progression }
    for (const id of roles) if (id !== "vocal") full = setTrack(full, id, { enabled: true, variant: 3 })
    let song = full
    for (const id of roles) song = setTrack(song, id, { rests })
    for (const id of roles) {
      const whole = arrangeTrack(full, id)
      const part = arrangeTrack(song, id)
      assert.deepEqual(
        part.map(({ length: _, ...n }) => n),
        whole.filter((n) => !silent(n.at)).map(({ length: _, ...n }) => n),
      )
      for (const n of part)
        for (const bar of rests) assert.ok(n.at >= bar * 4 + 4 || n.at + n.length <= bar * 4 + 1e-6)
      // The timing and the touch of the players do not change either.
      const attacks = new Set(score(full)[id].map((n) => [n.at, n.pitch, n.velocity].join()))
      for (const n of score(song)[id]) assert.ok(attacks.has([n.at, n.pitch, n.velocity].join()))
    }
  }
})

test("una pausa non tocca le altre tracce, e annullare ritrova le stesse note", () => {
  const song = setTrack(session(true), "lead", { rests: [1] })
  const parts = score(song)
  const changed = restBars(song, "drums", [0, 1])
  for (const id of trackIds(song)) assert.equal(score(changed)[id] === parts[id], id !== "drums")
  // The band stays as it was heard: a resting bass is still the bass.
  const trio = setTrack(setTrack(session(), "bass", { enabled: true }), "piano", { enabled: true })
  assert.equal(arrangeTrack(restBars(trio, "bass", [0]), "piano"), arrangeTrack(trio, "piano"))
  // Other songs, or other versions of this one, may be asked for in between.
  const others = [session(true), changed, { ...song, progression: ["Am", "F"] }, changeKey(song, "G")]
  for (const other of others) score(other)
  for (const id of trackIds(song)) {
    assert.equal(score(song)[id], parts[id])
    assert.equal(arrangeTrack(setTrack(song, id, { volume: 0.3 }), id), arrangeTrack(song, id))
  }
})

test("le pause seguono le battute che si ripetono, si tolgono o cambiano numero", () => {
  let seed = 7
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const below = (n: number) => Math.floor(random() * n)
  const chords = ["C", "F", "G", "Am", "Dm", "Em"]
  for (let round = 0; round < 400; round++) {
    const bars = 1 + below(8)
    const rests = Array.from({ length: 4 }, () => below(bars))
    const notes = Array.from({ length: bars }, (_, i) => ({
      at: i * 4,
      length: 1,
      pitch: 60 + i,
      velocity: 0.8,
    }))
    const progression = Array.from({ length: bars }, () => chords[below(6)])
    const song = setTrack({ ...session(), progression }, "lead", { enabled: true, notes, rests })
    const at = below(bars)
    const all = Array.from({ length: bars }, (_, i) => i)
    const pitches = (from: number[]) => from.filter((i) => !isResting(song, "lead", i)).map((i) => 60 + i)
    const heard = (song: Song) => arrangeTrack(song, "lead").map((n) => n.pitch)
    assert.deepEqual(heard(song), pitches(all))
    const longer = repeatBar(song, at)
    assert.deepEqual(heard(longer), pitches(all.toSpliced(at, 0, at)))
    assert.deepEqual(removeBar(longer, at), song)
    if (bars > 1) assert.deepEqual(heard(removeBar(song, at)), pitches(all.toSpliced(at, 1)))
    // Rests that no longer exist do not come back with other bars.
    const shorter = changeChords(song, progression.slice(0, at + 1))
    assert.deepEqual(heard(shorter), pitches(all.slice(0, at + 1)))
    const again = changeChords(shorter, progression)
    for (const bar of all)
      assert.equal(isResting(again, "lead", bar), bar <= at && isResting(song, "lead", bar))
  }
  const full = { ...session(), progression: Array(maxBars).fill("C") as string[] }
  const last = restBars(full, "bass", [maxBars - 1])
  assert.deepEqual(removeBar(last, 0).tracks.bass.rests, [maxBars - 2])
  assert.deepEqual(repeatBar(removeBar(last, 0), 0).tracks.bass.rests, [maxBars - 1])
})

test("le battute di pausa si accendono e si spengono, senza doppioni e solo dentro il brano", () => {
  const song = { ...session(), progression: Array(16).fill("C") as string[] }
  const resting = restBars(song, "vocal", [15, 2, 0, 1, 2, 3, 16, -1, 1.5])
  assert.deepEqual(resting.tracks.vocal.rests, [0, 1, 2, 3, 15])
  assert.equal(restText(resting, "vocal"), "1-4 16")
  // Where a recorded voice has to be silent, in beats.
  assert.deepEqual(restSpans(resting, "vocal"), [
    [0, 16],
    [60, 64],
  ])
  for (let beat = 0.5; beat < 64; beat++) {
    const inside = restSpans(resting, "vocal").some(([from, to]) => beat >= from && beat < to)
    assert.equal(inside, isResting(resting, "vocal", Math.floor(beat / 4)))
  }
  // Nothing to undo when nothing changes.
  assert.equal(restBars(resting, "vocal", [0, 1, 40]), resting)
  assert.equal(restBars(resting, "vocal", [5], false), resting)
  const back = restBars(resting, "vocal", [0, 1, 2, 3, 15], false)
  assert.equal(back.tracks.vocal.rests, undefined)
  assert.deepEqual(restSpans(back, "vocal"), [])
  assert.equal(restText(back, "vocal"), "")
  // A track with rests is not new, nor free. Without them it is again.
  assert.equal(isNewProject({ song: resting }), false)
  assert.equal(isNewProject({ song: { ...back, progression: song.progression.slice(0, 4) } }), true)
  const bass = restBars(song, "bass", [3])
  assert.equal(isFree(bass, "bass"), false)
  assert.equal(isFree(restBars(bass, "bass", [3], false), "bass"), true)
  assert.equal(addTrack(bass, "bass").song.tracks.bass2!.rests, undefined)
})
