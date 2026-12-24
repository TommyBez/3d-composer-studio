import assert from "node:assert/strict"
import { test } from "node:test"
import { examples, instructions, parseCommands } from "../server/prompt.ts"
import { cloudCompose } from "../server/cloud.ts"
import { compOf, driveOf, masterOf } from "../src/audio/house.ts"
import { isResting, restBars } from "../src/music/bars.ts"
import { entry, kitHits, synthSounds } from "../src/music/catalog.ts"
import { applyEdits, applyStyle, describe, limits, playBand, scoreError } from "../src/music/edits.ts"
import { exampleSong } from "../src/music/examples.ts"
import { drumLanes, lanesOf, maxNotes } from "../src/music/notation.ts"
import { maxFile, parseProject, projectText } from "../src/music/project.ts"
import { arrangeTrack, score } from "../src/music/score.ts"
import {
  echoes,
  isNewProject,
  loopBeats,
  masterParams,
  maxTracks,
  roles,
  session,
  roleOf,
  setTrack,
  spaces,
  stripParams,
  styleInfo,
  styles,
  trackIds,
  type Note,
  type Song,
  type Style,
  type TrackId,
} from "../src/music/session.ts"

function play(edits: string[], song: Song = session()) {
  const result = applyEdits(song, edits)
  assert.equal(result.rejected.length, 0, result.problem ?? result.rejected[0])
  return result.song
}
const bars = (count: number) => "chords" + " C".repeat(count)
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.0006, `${a} ≠ ${b}`)
function sameNotes(a: Note[] = [], b: Note[] = []) {
  assert.equal(a.length, b.length)
  for (const [i, n] of a.entries()) {
    near(n.at, b[i].at)
    near(n.length, b[i].length)
    assert.equal(n.pitch, b[i].pitch)
    assert.equal(Math.round(n.velocity * 127), Math.round(b[i].velocity * 127))
  }
}
// A file has no fields without a value.
function reopens(song: Song) {
  const text = projectText({ song })
  assert.deepEqual(parseProject(text).song, JSON.parse(text).song)
  return text
}
// The commands inside a description, on tracks that hold nothing yet.
function rewrite(song: Song) {
  const lines = describe(song).split("\n")
  const parts = lines.filter((line) => /^(?:notes|rhythm|figure|clear) /.test(line))
  let blank = play([bars(song.progression.length)])
  for (const id of trackIds(song))
    if (!Object.hasOwn(blank.tracks, id)) blank = play(["on " + id, "clear " + id], blank)
  for (const id of trackIds(song))
    if (id !== "vocal") blank = setTrack(blank, id, { instrument: song.tracks[id].instrument })
  return play(parts, blank)
}

let seed = 7
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]

test("battute, terzine, accordi e nomi delle note diventano gli eventi scritti", () => {
  const song = play([
    bars(8),
    "sound lead violin",
    "notes lead 0:C4:1.333@90 1.333:F#3:1.333 2.667:Bb2:1.333 | 0:60+E4+67:16 4:71:2 | 5-6=1-2 8| 15.5:G5:4",
  ])
  const notes = song.tracks.lead.notes!
  assert.equal(notes.length, 15)
  assert.deepEqual(
    notes.slice(0, 7).map((n) => n.pitch),
    [60, 54, 46, 60, 64, 67, 71],
  )
  near(notes[1].at, 1 / 3)
  assert.equal(notes[0].velocity, 90 / 127)
  sameNotes(
    notes.slice(7, 14).map((n) => ({ ...n, at: n.at - 16 })),
    notes.slice(0, 7),
  )
  assert.deepEqual([notes[14].at, notes[14].length], [31.875, 0.125])
  // Without bar numbers a phrase repeats, and a last line only closes a bar.
  assert.deepEqual(
    play([bars(4), "notes lead 0:60:4 | 4:62:4 |"]).tracks.lead.notes!.map((n) => n.at),
    [0, 5, 8, 13],
  )
  assert.equal(play(["notes bass 0:E5:4"]).tracks.bass.notes![0].pitch, 76)
  const invalid = [
    "notes lead 5| 0:60:4",
    "notes lead 0| 0:60:4",
    "notes lead 64:60:4",
    "notes lead 2-1=1 0:60:4",
    "notes lead 0:H4:4",
    "notes lead 0:C10:4",
    "notes lead 0:60:0",
    "notes lead 0:60+:4",
    "notes lead |",
    "notes vocal 0:60:4",
  ]
  assert.deepEqual(applyEdits(session(), invalid).rejected, invalid)
})

test("add continua una parte lunga e clear lascia un silenzio scritto", () => {
  const long = Array.from({ length: 16 }, (_, i) => i + ":" + (60 + i) + ":1").join(" ")
  let song = play([bars(4), "notes lead 1| " + long, "add lead 2| " + long + " 3-4=1-2"])
  assert.equal(song.tracks.lead.notes!.length, 64)
  const before = song.tracks.lead.notes!
  song = play(["add lead 0:C3:4"], song)
  assert.equal(song.tracks.lead.notes!.length, 65)
  assert.deepEqual(
    song.tracks.lead.notes!.filter((n) => n.pitch !== 48),
    before,
  )
  song = play(["add lead2 1| 0:50:32", "clear lead 2 3", "clear lead2 2"], song)
  assert.deepEqual([...new Set(song.tracks.lead.notes!.map((n) => Math.floor(n.at / 4)))], [0, 3])
  assert.equal(song.tracks.lead2.notes![0].length, 4)
  song = play(["clear lead"], song)
  assert.deepEqual(arrangeTrack(song, "lead"), [])
  assert.match(describe(song), /^clear lead$/m)
  // The automatic part of a track that starts now is not mixed with the notes.
  assert.equal(play(["sound lead flute", "add lead 0:72:4"]).tracks.lead.notes!.length, 1)
  // One that was already playing is, and is not lost.
  const automatic = play(["on lead"])
  const added = play(["add lead 0:96:4"], automatic)
  assert.equal(added.tracks.lead.notes!.length, arrangeTrack(automatic, "lead").length + 1)
  // Bars beyond a shortened loop come back with it.
  const short = play(["chords C", "add lead 0:C3:4"], play([bars(2), "notes lead 2| 0:60:4"]))
  assert.equal(play([bars(2)], short).tracks.lead.notes!.length, 2)
  assert.deepEqual(applyEdits(song, ["clear lead 4 5", "clear lead 3 2", "clear lead5"]).accepted, [])
})

test("ogni corsia di ogni batteria e ogni colpo delle percussioni si scrive per nome", () => {
  assert.deepEqual([...drumLanes.values()].sort(), [...kitHits].sort())
  for (const lane of drumLanes.keys()) {
    const song = play(["sound drums2 tr909", `rhythm drums2 ${lane} 0@100 1.333 14.667@30`])
    const hits = song.tracks.drums2.notes!
    assert.equal(hits.length, 12)
    assert.ok(hits.every((n) => n.pitch === drumLanes.get(lane)))
    assert.equal(song.tracks.drums.enabled, false)
    assert.deepEqual(play([`rhythm drums2 ${lane} off`], song).tracks.drums2.notes, [])
  }
  for (const sound of synthSounds.filter((s) => entry(s).hits)) {
    const hits = entry(sound).hits!
    const names = [...lanesOf(sound).keys()]
    assert.equal(names.length, hits.length, sound)
    for (const [i, hit] of hits.entries())
      for (const lane of [names[i], i + 1]) {
        const song = play(["sound percussion2 " + sound, `rhythm percussion2 ${lane} 0 6`])
        assert.deepEqual([...new Set(song.tracks.percussion2.notes!.map((n) => n.pitch))], [hit])
      }
  }
  const cowbell = play(["sound percussion cowbell", "rhythm percussion 0 3 6"])
  assert.equal(cowbell.tracks.percussion.notes!.length, 12)
  // An instrument with a single hit answers to its own name.
  for (const sound of synthSounds.filter((s) => entry(s).hits?.length === 1)) {
    const edits = [`sound percussion ${sound}`, `rhythm percussion ${sound} 0@60 2@40`]
    const { notes } = play([...edits, `add percussion 8:${sound}:1`]).tracks.percussion
    assert.equal(notes!.length, 9, sound)
    assert.deepEqual([...new Set(notes!.map((n) => n.pitch))], [entry(sound).hits![0]])
  }
  // Hits are carried over to the next instrument, and keep their role.
  const congas = play(["sound percussion congas", "notes percussion 0:open:1 4:low:1 8:muted:1"])
  assert.deepEqual(
    play(["sound percussion darbuka"], congas)
      .tracks.percussion.notes!.slice(0, 3)
      .map((n) => n.pitch),
    [96, 97, 98],
  )
  // A crash in the first bar only, over the other lanes.
  const song = play([bars(8), "rhythm kick 0 8", "rhythm crash 1| 0@120", "add drums 8| 12:tom+snare:1"])
  assert.equal(song.tracks.drums.notes!.filter((n) => n.pitch === 49).length, 1)
  assert.equal(song.tracks.drums.notes!.length, 19)
  const bad = ["rhythm drums2 boom 0", "rhythm lead 0:4", "rhythm percussion 9 0 | x", "notes drums 0:60:1"]
  assert.deepEqual(applyEdits(session(), bad).rejected, bad)
})

test("gli accompagnamenti arrivano a 32 battute su tutte le tastiere, con le terzine", () => {
  const pattern = Array.from({ length: 32 }, (_, i) => (i % 2 ? "0:2@90 2.667:2@60" : "1.333:4@80")).join(
    " | ",
  )
  const song = play([bars(32), "sound piano2 wurlitzer", "rhythm piano2 " + pattern])
  assert.equal(song.tracks.piano2.pattern!.period, 128)
  assert.equal(song.tracks.piano2.pattern!.strokes.length, 48)
  assert.deepEqual(rewrite(song).tracks.piano2.pattern!.strokes[1], song.tracks.piano2.pattern!.strokes[1])
  reopens(song)
  const sparse = play([bars(8), "rhythm harmony 1| 0:4 5| 2:4"]).tracks.harmony.pattern!
  assert.deepEqual([sparse.period, sparse.strokes.length], [32, 2])
})

test("la descrizione si rilegge nelle stesse note, anche per parti casuali", () => {
  const sounds = { lead: "oboe", lead2: "cello", arp3: "harp", bass: "fretless", percussion: "tabla" }
  for (let round = 0; round < 60; round++) {
    const count = pick([1, 2, 3, 8, 16, 32])
    let song = play([bars(count), ...Object.entries(sounds).map(([id, sound]) => `sound ${id} ${sound}`)])
    const period = pick([1, 2, count])
    const phrase = (hits?: readonly number[]) => {
      const seen = new Map<string, Note>()
      for (let i = 0; i < 1 + random() * 5 * period; i++) {
        const at = Math.min(count * 4 - 0.25, Math.floor(random() * period * 48) / 12)
        const pitch = hits ? pick(hits) : 40 + Math.floor(random() * 50)
        const velocity = pick([0.84, 0.93, 0.31, 1])
        seen.set(at + "/" + pitch, {
          at,
          pitch,
          velocity,
          length: Math.min(count * 4 - at, 0.1 + random() * 5),
        })
      }
      const notes: Note[] = []
      for (let bar = 0; bar < count; bar += period)
        for (const n of seen.values()) {
          const at = n.at + bar * 4
          if (at < count * 4) notes.push({ ...n, at, length: Math.min(n.length, count * 4 - at) })
        }
      return notes.sort((a, b) => a.at - b.at || a.pitch - b.pitch)
    }
    const hits: Partial<Record<TrackId, readonly number[]>> = { drums: kitHits, percussion: [99, 100, 101] }
    for (const id of [...Object.keys(sounds), "drums"] as TrackId[])
      song = setTrack(song, id, { enabled: true, notes: phrase(hits[id]) })
    const again = rewrite(song)
    for (const id of trackIds(song)) sameNotes(again.tracks[id].notes, song.tracks[id].notes)
  }
})

test("le parti ripetute si descrivono una volta sola", () => {
  const song = play([
    bars(16),
    "notes lead 1| 0:60:4 2| 0:62:4 4:64:4 3-8=1-2 9| 0:72:16 16| 0:60:4",
    "rhythm kick 0 4 8 12",
  ])
  const text = describe(song)
  assert.match(text, /notes lead 1\| 0:60:4 2\| 0:62:4 4:64:4 3-8=1-2 9\| 0:72:16 16=1$/m)
  assert.match(text, /^rhythm drums kick 0 4 8 12$/m)
  assert.match(describe(play(["on piano"])), /automatic part, Free preset/)
})

test("le tracce in più arrivano a 32 e la successiva spiega il limite", () => {
  const extra = Array.from({ length: 24 }, (_, i) => `sound lead${i + 2} violin`)
  const full = applyEdits(session(), extra)
  assert.deepEqual(full.rejected, [])
  assert.equal(trackIds(full.song).length, maxTracks)
  for (const edit of ["sound bass2 tuba", "notes harmony2 0:60:4", "rhythm drums2 kick 0", "on arp9"]) {
    const over = applyEdits(full.song, ["bpm 90", edit])
    assert.deepEqual(over.rejected, [edit])
    assert.match(scoreError(over)!, /up to 32 tracks/)
  }
  const removed = applyEdits(full.song, ["remove lead7", "sound bass2 tuba"])
  assert.deepEqual(removed.rejected, [])
  assert.equal(removed.last, "bass2")
  assert.equal(Object.hasOwn(removed.song.tracks, "lead7"), false)
  assert.equal(applyEdits(full.song, ["volume lead7 20", "remove lead7"]).last, undefined)
  assert.doesNotThrow(() => describe(removed.song, "lead7"))
  const base = play(["notes lead 0:60:4", "remove lead"])
  assert.deepEqual([base.tracks.lead.enabled, base.tracks.lead.notes], [false, undefined])
})

test("nessun nome del prototipo è una traccia, una corsia o un suono", () => {
  const names = [
    "constructor",
    "__proto__",
    "toString",
    "hasOwnProperty",
    "lead1",
    "lead02",
    "vocal2",
    "lead100",
  ]
  const ops = [
    "on X",
    "sound X violin",
    "notes X 0:60:4",
    "add X 0:60:4",
    "rhythm X 0",
    "remove X",
    "clear X",
  ]
  const edits = names.flatMap((name) => ops.map((op) => op.replace("X", name)))
  edits.push(
    "sound lead constructor",
    "rhythm drums2 constructor 0",
    "rhythm percussion __proto__ 0",
    "style constructor",
  )
  const song = session()
  const result = applyEdits(song, edits)
  assert.deepEqual(result.rejected, edits)
  assert.equal(result.song, song)
})

test("l'interprete non cade su nessuna stringa malformata", () => {
  const words = [
    ..."notes add rhythm figure clear chords style swing feel duck band remove sound on key vary".split(" "),
    ..."rest rest low comp space echo master none hall glue 1-4 3 6 45".split(" "),
    ..."lead lead2 drums drums2 percussion piano vocal kick hat 1 2 3 off C Dm7 violin congas Free".split(
      " ",
    ),
    ..."| 1| 32| 33| 5-8=1-4 2=1 9=9 32=31 4-1=2 0:60:4 0:C4+E4:2.5@90 15.999:12:0.001 0:kick:1 x...x...x...x...".split(
      " ",
    ),
    ..."0 4@90 1.333:2 : @ + = - . ,, 1e9 NaN Infinity -5 999 0:60:4@ @@ 😀 \u0000 constructor __proto__".split(
      " ",
    ),
  ]
  let song = session()
  for (let i = 0; i < 4000; i++) {
    const edits = Array.from({ length: 1 + Math.floor(random() * 4) }, () =>
      Array.from({ length: Math.floor(random() * 8) }, () => pick(words)).join(
        pick([" ", " ", " ", "", "\t"]),
      ),
    )
    const result = applyEdits(song, edits)
    assert.equal(result.accepted.length + result.rejected.length, edits.length)
    song = result.song
    for (const id of trackIds(song))
      for (const [i, bar] of song.tracks[id].rests?.entries() ?? [])
        assert.ok(bar < song.progression.length && !(bar <= song.tracks[id].rests![i - 1]))
    if (i % 50 === 0) {
      assert.deepEqual(Object.keys(parseProject(projectText({ song })).song.tracks), Object.keys(song.tracks))
      describe(song, result.last)
      for (const n of Object.values(score(song)).flat())
        assert.ok(n.length > 0 && n.velocity > 0 && n.at + n.length <= loopBeats(song) + 1e-6)
    }
    if (random() < 0.02) song = session()
  }
  for (const odd of [null, 4, {}, [], undefined] as never[])
    assert.equal(applyEdits(song, [odd]).rejected.length, 1)
})

test("una parte illeggibile non blocca le altre e non fa partire quella automatica", () => {
  const result = applyEdits(session(), [
    "chords Am F",
    "sound lead flute",
    "notes lead 0:72:4 0:nota:4",
    "sound bass upright",
    "notes bass 0:A1:8",
  ])
  assert.equal(scoreError(result), undefined)
  assert.match(result.problem!, /Invalid note · 0:nota:4/)
  assert.equal(result.song.tracks.lead.enabled, false)
  assert.equal(result.song.tracks.bass.notes!.length, 2)
  const alone = applyEdits(session(), ["sound lead2 flute", "notes lead2 0:nota:4"])
  assert.match(scoreError(alone)!, /Invalid note/)
  assert.deepEqual(Object.keys(alone.song.tracks), Object.keys(session().tracks))
  assert.match(
    scoreError(applyEdits(session(), ["sound bass sub", "chords C Zz"]))!,
    /Unrecognized chord · Zz/,
  )
})

test("rest fa tacere una traccia in alcune battute e conserva quello che vi è scritto", () => {
  const groove = play([bars(16), "sound drums tr909", "rhythm kick 0 4 8 12", "notes lead 0:C4:4 | 0:D4:4"])
  const heard = (song: Song, id: TrackId) => [
    ...new Set(arrangeTrack(song, id).map((n) => Math.floor(n.at / 4) + 1)),
  ]
  const result = applyEdits(groove, ["rest drums 1-4 16", "rest lead 9"])
  assert.deepEqual(result.labels, ["Drums · Rests in bars 1-4, 16", "Melody · Rests in bar 9"])
  assert.equal(result.last, "lead")
  const { song } = result
  assert.deepEqual(heard(song, "drums"), [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15])
  assert.equal(song.tracks.drums.notes, groove.tracks.drums.notes)
  assert.equal(song.tracks.harmony, groove.tracks.harmony)
  assert.match(describe(song), /^drums .*\nrest drums 1-4 16\nrhythm drums kick 0 4 8 12$/m)
  assert.match(describe(song), /^lead .*\nrest lead 9\nnotes lead 0:60:4 \| 0:62:4$/m)
  reopens(song)
  // Each rest replaces the last one, in whatever way the bars are written.
  for (const [words, rests] of [
    ["2", [1]],
    ["1,3-4", [0, 2, 3]],
    ["3, 1 2", [0, 1, 2]],
    ["1 | 2 |", [0, 1]],
    ["5–6 6", [4, 5]],
    ["1-16", Array.from({ length: 16 }, (_, i) => i)],
    ["none", undefined],
    ["off", undefined],
  ] as const)
    assert.deepEqual(play(["rest drums " + words], song).tracks.drums.rests, rests)
  assert.deepEqual(applyEdits(song, ["rest drums none"]).labels, ["Drums · No rests"])
  assert.doesNotMatch(describe(play(["rest drums none", "rest lead none"], song)), /^rest/m)
  // The part may change under them. Only a track that is removed forgets them.
  for (const edit of ["rhythm kick 0", "clear drums", "vary drums", "sound drums tr808", "off drums"])
    assert.deepEqual(play([edit], song).tracks.drums.rests, song.tracks.drums.rests, edit)
  for (const id of ["drums", "vocal"] as const)
    assert.equal(play([`rest ${id} 1`, `remove ${id}`], song).tracks[id].rests, undefined)
  // A track that is off stays so, and says that it would rest.
  const off = play(["rest bass 1-2"], song)
  assert.equal(off.tracks.bass.enabled, false)
  assert.match(describe(off), /^bass .* OFF .*\nrest bass 1-2$/m)
  const wrong = [
    "rest",
    "rest drums",
    "rest drums 0",
    "rest drums 17",
    "rest drums 8-17",
    "rest drums 4-1",
    "rest drums 1-",
    "rest drums -1",
    "rest drums 1.5",
    "rest drums none 3",
    "rest drums all",
    "rest kick 1",
    "rest lead2 1",
    "rest 1-4 drums",
    "clear lead -1",
    "clear lead 2-3 4",
    "clear lead 16-17",
  ]
  const refused = applyEdits(song, wrong)
  assert.deepEqual(refused.rejected, wrong)
  assert.equal(refused.song, song)
  assert.match(applyEdits(song, ["rest drums 8-17"]).problem!, /Bar 17 does not exist, the last one is 16/)
  // Both ways to name a row of bars clear the same ones.
  assert.deepEqual(play(["clear lead 2-5"], song), play(["clear lead 2 5"], song))
})

test("modificare una parte automatica in pausa non perde le note delle battute in silenzio", () => {
  const disco = session(true)
  const resting = play(["rest drums 1-2", "rest lead 1"], disco)
  for (const edit of ["rhythm crash 4| 0", "add drums 4| 12:tom:1", "clear drums 4", "rhythm hat off"]) {
    const changed = play([edit], resting)
    assert.ok(arrangeTrack(changed, "drums").every((n) => n.at >= 8))
    sameNotes(play(["rest drums none"], changed).tracks.drums.notes, play([edit], disco).tracks.drums.notes)
  }
  // Its lanes are those of the whole part, even when it never plays.
  const never = play(["rest drums 1-4"], disco)
  assert.equal(describe(never).replace("\nrest drums 1-4", ""), describe(disco))
})

test("nel Notturno la batteria entra alla terza battuta, sugli altri che già suonano", () => {
  const song = exampleSong("Nocturne")
  const starts = (["piano", "bass", "lead", "drums"] as const).map((id) => arrangeTrack(song, id)[0].at)
  assert.deepEqual(starts, [0, 0, 0, 8])
  // The crash that marked the first bar goes with it.
  assert.deepEqual(
    arrangeTrack(song, "drums")
      .filter((n) => n.pitch === 49)
      .map((n) => n.at),
    [8],
  )
  reopens(song)
})

test("nuovi accordi tengono le pause delle battute che restano, e solo quelle", () => {
  const song = play([bars(8), "rest drums 1-2 7-8", "rest bass 8"])
  const shorter = play([bars(4)], song)
  assert.deepEqual([shorter.tracks.drums.rests, shorter.tracks.bass.rests], [[0, 1], undefined])
  assert.deepEqual(play([bars(16)], shorter).tracks.drums.rests, [0, 1])
  assert.deepEqual(play([bars(16)], song).tracks.drums.rests, [0, 1, 6, 7])
  // The length comes first, as the instructions say.
  assert.deepEqual(applyEdits(shorter, ["rest lead 5", bars(8)]).rejected, ["rest lead 5"])
  assert.deepEqual(applyEdits(shorter, [bars(8), "rest lead 5"]).rejected, [])
  // Repeating the same chords is not a change of anything else.
  assert.equal(play([bars(8)], song).tracks, song.tracks)
})

test("ogni regolazione del suono si scrive, si rilegge nelle stesse parole e si salva", () => {
  // Nothing is said about what nobody has touched.
  assert.doesNotMatch(describe(session(true)), /low=|mid=|high=|comp=|drive=|space|echo|Whole/)
  for (const id of roles)
    for (const [i, param] of stripParams.entries()) {
      const on = setTrack(session(), id, { enabled: true })
      const song = play([`${param} ${id} ${20 + i * 15}`], on)
      assert.equal(song.tracks[id][param], (20 + i * 15) / 100)
      assert.match(describe(song), new RegExp(`^${id} .*\\b${param}=${20 + i * 15}\\b`, "m"))
      reopens(song)
    }
  const labels = (...edits: string[]) => applyEdits(session(), edits).labels
  assert.deepEqual(labels("low bass 65", "mid bass 35", "high bass 50", "comp bass 70", "drive bass 0"), [
    "Low · Bass +3.6 dB",
    "Mid · Bass −3.6 dB",
    "High · Bass 0.0 dB",
    "Compression · Bass 70%",
    "Drive · Bass 0%",
  ])
  assert.deepEqual(labels("comp drums 250", "low lead -9"), [
    "Compression · Drums 100%",
    "Low · Melody −12.0 dB",
  ])
  for (const space of spaces) {
    for (const name of [space, space.toLowerCase()]) assert.equal(play(["space " + name]).space, space)
    assert.match(
      describe(play(["space " + space])),
      new RegExp(`^Whole song: space ${space.toLowerCase()}\\.$`, "m"),
    )
  }
  for (const beats of echoes) {
    const song = play([`echo ${beats * 4} 60`])
    assert.deepEqual([song.echo, song.repeats], [beats, 0.6])
    assert.match(describe(song), new RegExp(`^Whole song: echo ${beats * 4} 60\\.$`, "m"))
    // Without the repeats they stay as they were.
    assert.equal(play(["echo 1"], song).repeats, 0.6)
    assert.equal(play([`echo ${beats * 4}`]).repeats, undefined)
  }
  assert.deepEqual(labels("echo 3", "echo 6 45", "space plate"), [
    "Echo 1/8 dotted",
    "Echo 1/4 dotted · Repeats 45%",
    "Space · Plate",
  ])
  let song = session()
  for (const [i, param] of masterParams.entries()) song = play([`master ${param} ${10 + i}`], song)
  assert.deepEqual(
    masterParams.map((param) => song.master![param]),
    masterParams.map((_, i) => (10 + i) / 100),
  )
  assert.equal(song.volume, session().volume)
  assert.match(describe(song), /^Whole song: master low 10, master mid 11, .*master loudness 16\.$/m)
  assert.deepEqual(labels("master 70", "master volume 60", "master high 60", "master loudness 55"), [
    "Volume 70%",
    "Volume 60%",
    "Master · Air +1.2 dB",
    "Master · Loudness 55%",
  ])
  reopens(play(["space plate", "echo 2 100"], song))
  const wrong = [
    "low bass|low 40|low kick 40|comp bass x|comp|high bass 1 2|attack vocal 40|eq bass 40",
    "space|space moon|space hall 40|space constructor",
    "echo|echo 50|echo 0|echo 5|echo hall|echo 3 x|echo 3 40 50",
    "master|master low|master low x|master air 40|master 50 50 50|master toString 40|master low 1 2",
  ].flatMap((edits) => edits.split("|"))
  const refused = applyEdits(song, wrong)
  assert.deepEqual(refused.rejected, wrong)
  assert.equal(refused.song, song)
})

test("un brano qualunque si ricostruisce dalla sua descrizione", () => {
  const amounts = ["volume", "tone", "reverb", "delay", "pan", ...stripParams, "attack", "motion"]
  for (let round = 0; round < 80; round++) {
    const count = pick([1, 4, 8, 32])
    const ids = ["harmony", "bass", "lead", "lead2", "drums", "arp3"].filter(() => random() < 0.7)
    const some = <T>(list: readonly T[]) => list.filter(() => random() < 0.3)
    const level = () => Math.floor(random() * 101)
    const bar = () => 1 + Math.floor(random() * count)
    const song = play([
      bars(count),
      "remove harmony",
      ...ids.flatMap((id) => [
        `on ${id}`,
        ...some(amounts).map((param) => `${param} ${id} ${level()}`),
        ...some([`rest ${id} ${bar()} ${bar()} ${bar()}`]),
        ...some([`clear ${id}`]),
      ]),
      ...some(spaces.map((space) => "space " + space)),
      ...some(echoes.map((beats) => `echo ${beats * 4} ${level()}`)),
      ...some(masterParams.map((param) => `master ${param} ${level()}`)),
    ])
    const lines = describe(song).split("\n")
    const whole = lines.find((line) => line.startsWith("Whole song: "))
    const edits = [bars(count), "remove harmony", ...(whole?.slice(12, -1).split(", ") ?? [])]
    for (const line of lines.slice(lines.findIndex((line) => line.startsWith("Active tracks")) + 1)) {
      const [, id, settings] = /^(\S+) \S+ \(.+?\) (.+)$/.exec(line) ?? []
      if (/^(rest|clear) /.test(line)) edits.push(line)
      else if (id) edits.push(`on ${id}`, ...settings.split(" ").map((one) => one.replace("=", ` ${id} `)))
    }
    assert.equal(describe(play(edits)), describe(song))
  }
})

test("lo stile è solo un punto di partenza: non tocca tempo, strumenti e parti scritte", () => {
  const song = play([
    "bpm 93",
    "sound lead oboe",
    "notes lead 0:72:4",
    "swing 60 8",
    "feel laid-back",
    "duck 100",
  ])
  assert.deepEqual([song.swing, song.swings, song.feel, song.duck], [0.6, 8, "laid-back", 1.2])
  assert.match(describe(song), /93 BPM, swing 60 on 8ths, feel laid-back, duck 100/)
  reopens(song)
  for (const [name, style] of [
    ["drum & bass", "Drum & bass"],
    ["Drum and Bass", "Drum & bass"],
    ["R&B", "R&B"],
    ["cha cha", "Cha-cha"],
    ["LOFI", "Lo-fi"],
    ["afrobeats", "Afrobeats"],
  ] as const) {
    const styled = play(["style " + name], song)
    assert.equal(styled.style, style)
    assert.equal(styled.swing, styleInfo[style].swing)
    assert.deepEqual([styled.swings, styled.feel, styled.duck], [undefined, undefined, undefined])
    assert.equal(styled.tracks, song.tracks)
    assert.equal(styled.bpm, 93)
    const band = play(["band"], styled)
    assert.equal(band.tracks.lead, song.tracks.lead)
    for (const [role, sound] of styleInfo[style].band)
      assert.ok(
        trackIds(band).some((id) => {
          const channel = band.tracks[id]
          return id.startsWith(role) && channel.instrument === sound && channel.enabled
        }),
        style + " " + role,
      )
    assert.equal(trackIds(play(["band"], band)).length, trackIds(band).length)
  }
  assert.deepEqual(
    applyEdits(song, ["style", "style Polka", "band Jazz", "swing 20 4", "feel hot"]).accepted,
    [],
  )
})

test("un letto di accordi parte solo se nessuno ha scritto altro", () => {
  assert.equal(play(["chords C F"]).tracks.harmony.enabled, true)
  assert.equal(play(["chords C F", "notes lead 0:60+64+67:16"]).tracks.harmony.enabled, false)
  assert.equal(play(["chords C F", "on harmony2"]).tracks.harmony.enabled, false)
  // Chords are also the length of a piece for drums alone.
  const solo = play([bars(4), "sound drums dusty", "rhythm kick 0 10", "rhythm snare 4 12"])
  assert.equal(solo.tracks.harmony.enabled, false)
  const taiko = play([bars(8), "sound percussion taiko", "rhythm percussion center 0 6"])
  assert.equal(taiko.tracks.harmony.enabled, false)
  assert.equal(play([bars(8), "add drums 5-8=1-4"], solo).tracks.harmony.enabled, false)
  // Chords asked for over a beat that is already there are heard.
  assert.equal(play(["chords Am F C G"], solo).tracks.harmony.enabled, true)
})

test("la descrizione nomina le corsie di un ritmo automatico e clear permette di sostituirlo tutto", () => {
  const trap = play(["style Trap", "on drums", "sound percussion tabla"])
  const lanes = /^drums .*\nautomatic part, Trap preset, variation 0, lanes: (.+)$/m
    .exec(describe(trap))![1]
    .split(" ")
  const hits = new Set(arrangeTrack(trap, "drums").map((n) => n.pitch))
  assert.deepEqual(new Set(lanes.map((lane) => drumLanes.get(lane))), hits)
  assert.ok(lanes.includes("clap"))
  assert.match(describe(trap), /^percussion tabla .*\nautomatic part.*, lanes: ge/m)
  assert.match(describe(play(["on lead"], trap)), /^automatic part, Trap preset, variation 0$/m)
  const beat = ["rhythm kick 0", "rhythm snare 4 12", "rhythm hat 8"]
  const pitches = (song: Song) => [...new Set(song.tracks.drums.notes!.map((n) => n.pitch))].sort()
  assert.ok(pitches(play(beat, trap)).includes(39))
  assert.deepEqual(pitches(play(["clear drums", ...beat], trap)), [36, 38, 42])
})

test("remove cancella davvero una traccia: la parte nuova parte dal silenzio e dalle impostazioni iniziali", () => {
  const disco = session(true)
  const bass = play(["remove bass", "sound bass fretless", "add bass 1| 0:D2:8 3| 0:F2:8"], disco)
  assert.deepEqual(
    bass.tracks.bass.notes!.map((n) => [n.at, n.pitch]),
    [
      [0, 38],
      [8, 41],
    ],
  )
  const drums = play(["remove drums", "rhythm kick 0", "rhythm snare 4"], disco).tracks.drums.notes!
  assert.deepEqual([...new Set(drums.map((n) => n.pitch))], [36, 38])
  const changed = play(["sound lead violin", "up lead", "volume lead 20", "tone lead 10", "attack lead 100"])
  assert.deepEqual(play(["remove lead"], changed).tracks.lead, session().tracks.lead)
  const cello = play(["sound lead cello", "notes lead 1| 0:C3:8 8:G2:8"], play(["remove lead"], changed))
  assert.deepEqual(
    score(cello).lead.map((n) => n.pitch),
    [48, 43],
  )
})

test("un colpo che risuona oltre la battuta non allunga la frase", () => {
  const perBar = (song: Song, id: TrackId) =>
    song.progression.map((_, i) => song.tracks[id].notes!.filter((n) => Math.floor(n.at / 4) === i).length)
  const groove = "notes drums 0:kick:1 4:snare:1 8:kick:1 12:snare:1 0:ride 4:ride 8:ride 12:ride"
  assert.deepEqual(perBar(play([bars(4), groove]), "drums"), [8, 8, 8, 8])
  assert.deepEqual(perBar(play([bars(4), "notes drums 0:kick 15:open 15.999:rim"]), "drums"), [3, 3, 3, 3])
  assert.deepEqual(perBar(play([bars(4), "notes drums 0:kick 16:snare"]), "drums"), [1, 1, 1, 1])
  // A melody that is held over the line is a longer phrase.
  assert.deepEqual(perBar(play([bars(4), "notes bass 0:E2:3 14:A2:4"]), "bass"), [2, 0, 2, 0])
})

test("ogni parte accettata si salva e si riapre, anche con durate o colpi senza misura", () => {
  const endless = [
    "rhythm crash 0:600",
    "notes drums 0:kick:600",
    "add drums 0:crash:999",
    "notes percussion 0:1:600",
    "rhythm percussion 1 0:600@110",
  ]
  for (const edit of endless)
    for (const count of [1, 32]) {
      const song = play([bars(count), edit])
      reopens(song)
      for (const n of [...score(song).drums, ...score(song).percussion]) assert.ok(n.length <= count * 4)
    }
  const strokes = (count: number) =>
    "rhythm harmony 1| " + Array.from({ length: count }, (_, i) => i * 0.4).join(" ") + " 2-32=1"
  reopens(play([bars(32), strokes(32)]))
  const over = applyEdits(session(), [bars(32), strokes(40)])
  assert.match(over.problem!, /up to 1024 attacks/)
  reopens(over.song)
})

const withStyle = (style: Style, song: Song = session()) => applyStyle(song, style)
const enabled = (song: Song) => trackIds(song).filter((id) => song.tracks[id].enabled)
const lineup = (song: Song) =>
  enabled(song)
    .map((id) => roleOf(id) + ":" + song.tracks[id].instrument)
    .sort()
const bandOf = (style: Style) => styleInfo[style].band.map((player) => player.join(":")).sort()

test("la band si aggiunge agli strumenti scelti e non ne sostituisce nessuno", () => {
  const chosen = play(["sound lead violin", "sound bass tuba", "sound drums tr909", "volume lead 31"])
  const joined = playBand(withStyle("Bossa nova", chosen))
  for (const id of ["lead", "bass", "drums"] as const) assert.equal(joined.tracks[id], chosen.tracks[id])
  assert.deepEqual(lineup(joined), [...lineup(chosen), ...bandOf("Bossa nova")].sort())
  // Whoever already plays by himself is not doubled, and keeps his level.
  const upright = play(["sound bass upright", "volume bass 40"])
  const reused = playBand(withStyle("Bossa nova", upright))
  assert.deepEqual(reused.tracks.bass, upright.tracks.bass)
  assert.deepEqual(lineup(reused), bandOf("Bossa nova"))
  // A part that was written waits, on or off.
  const written = play(["notes lead 0:72:4", "off lead"])
  const beside = playBand(withStyle("Bossa nova", written))
  assert.equal(beside.tracks.lead, written.tracks.lead)
  assert.equal(beside.tracks.lead2.instrument, "flute")
})

test("la band di un altro preset prende il posto della precedente, per ogni coppia vicina", () => {
  const own = play(["sound lead9 theremin", "sound piano toy", "notes piano 0:60:4"])
  let song = own
  for (const style of [...styles, "House"] as Style[]) {
    song = playBand(withStyle(style, song))
    assert.deepEqual(lineup(song), [...lineup(own), ...bandOf(style)].sort(), style)
    assert.equal(song.tracks.lead9, own.tracks.lead9)
    assert.equal(song.tracks.piano, own.tracks.piano)
    assert.deepEqual(playBand(song), song)
  }
  // It is still that band with one player off, touched up or given another
  // instrument. What was written or chosen stays, and is not doubled.
  const band = playBand(withStyle("Bossa nova"))
  const count = enabled(playBand(withStyle("Swing"))).length
  const next = (edit: string) => playBand(withStyle("Swing", play([edit], band)))
  assert.equal(enabled(next("off lead")).length, count)
  assert.ok(lineup(next("sound lead violin")).includes("lead:violin"))
  assert.equal(enabled(next("sound lead violin")).length, count + 1)
  const touched = play(["add bass 4| 14:E2:2"], band)
  assert.deepEqual(lineup(playBand(touched)), lineup(touched))
  assert.equal(playBand(withStyle("Swing", touched)).tracks.bass, touched.tracks.bass)
  // Two or three instruments in common are not a band.
  const trio = play(["sound harmony nylon", "sound bass upright", "sound drums brushes"])
  const both = playBand(withStyle("House", trio))
  for (const player of lineup(trio)) assert.ok(lineup(both).includes(player), player)
  // The last track named may have left with its band.
  const swapped = applyEdits(playBand(withStyle("House")), ["volume harmony2 20", "style Bebop", "band"])
  assert.deepEqual(lineup(swapped.song), bandOf("Bebop"))
})

test("la band che prende il posto di un'altra riposa nelle stesse battute", () => {
  let song = play([bars(8)], playBand(withStyle("House")))
  for (const id of enabled(song)) song = restBars(song, id, [0, 1])
  song = restBars(song, "drums", [7])
  const next = playBand(withStyle("Bossa nova", song))
  assert.deepEqual(lineup(next), bandOf("Bossa nova"))
  for (const id of enabled(next)) {
    // Who comes in a place that nobody had has no form to follow.
    const before = Object.hasOwn(song.tracks, id) && song.tracks[id].enabled
    assert.equal(isResting(next, id, 0), before, id)
    assert.equal(isResting(next, id, 7), id === "drums", id)
  }
  // Whoever was taken away takes the rests along.
  assert.equal(play(["remove drums", "band"], song).tracks.drums.rests, undefined)
})

test("il secondo basso della band raddoppia il primo", () => {
  const starts = [session(), play(["sound bass tuba"]), play(["sound bass sub", "vary bass"])]
  for (const style of styles.filter((s) => styleInfo[s].band.filter(([role]) => role === "bass").length > 1))
    for (const start of starts) {
      const song = play(["chords Am F C G"], playBand(withStyle(style, start)))
      const lines = enabled(song)
        .filter((id) => roleOf(id) === "bass")
        .map((id) => song.tracks[id].variant)
      assert.ok(lines.length > 1)
      assert.equal(new Set(lines).size, 1, style)
    }
})

test("gli esempi delle istruzioni sono esatti e le istruzioni nominano ogni suono", () => {
  let song = session()
  const [waltz, rain, touch, twice] = examples.map(({ edits }) => edits)
  const lonely = play(rain)
  song = play(touch, play(waltz))
  const long = play(twice, play(waltz))
  assert.deepEqual([song.progression.length, lonely.progression.length], [8, 16])
  for (const each of [song, lonely, long]) {
    assert.equal(each.style, "Free")
    reopens(each)
    for (const id of trackIds(each)) {
      const { enabled, instrument, notes, pattern } = each.tracks[id]
      if (!enabled) continue
      assert.ok(notes || pattern, id)
      const range = entry(instrument as (typeof synthSounds)[number]).range
      if (range)
        assert.ok(
          arrangeTrack(each, id).every((n) => n.pitch >= range[0] && n.pitch <= range[1]),
          id,
        )
    }
  }
  // Tracks that enter one at a time, the clarinet silent in bar 3, a break.
  const silence = (song: Song, id: TrackId) => {
    const heard = new Set(arrangeTrack(song, id).map((n) => Math.floor(n.at / 4)))
    return song.progression.flatMap((_, bar) => (heard.has(bar) ? [] : [bar + 1]))
  }
  const silences = (song: Song, ...ids: TrackId[]) => ids.map((id) => silence(song, id))
  assert.deepEqual(silences(song, "lead", "bass", "drums", "percussion"), [[3], [], [1, 2], [1, 2, 3, 4]])
  assert.ok(song.tracks.lead.notes!.some((n) => Math.floor(n.at / 4) === 2))
  assert.ok(arrangeTrack(song, "drums").some((n) => n.at >= 31))
  assert.equal(long.progression.length, 16)
  assert.deepEqual(silences(long, "lead", "harmony", "bass"), [[], [], [13, 14]])
  assert.deepEqual(silences(long, "drums", "percussion"), [
    [1, 2, 13, 14],
    [1, 2, 3, 4, 13, 14],
  ])
  // The sound of the examples is what the instructions advise.
  assert.ok(song.tracks.drums.comp! > compOf(session(), "drums") && song.tracks.harmony.low! < 0.5)
  assert.deepEqual([lonely.space, lonely.echo], ["Cathedral", 1.5])
  assert.ok(lonely.tracks.arp.delay > 0 && lonely.progression.length === 16)
  for (const name of [...stripParams, ...masterParams, ...spaces])
    assert.match(instructions, new RegExp("[ |]" + name.toLowerCase() + "\\b"))
  // Where everything starts is read from the engine.
  const start = masterOf(session())
  for (const param of masterParams)
    if (start[param] !== 0.5) assert.ok(instructions.includes(`${param} ${Math.round(start[param] * 100)},`))
  const spread = (of: typeof compOf) => {
    const all = roles.map((id) => Math.round(of(session(), id) * 100)).sort((a, b) => a - b)
    return all[0] + "-" + all.at(-1)
  }
  assert.ok(instructions.includes(`at ${spread(compOf)} and ${spread(driveOf)}.`))
  for (const sound of synthSounds) assert.match(instructions, new RegExp("[ :]" + sound + "\\b"))
  for (const lane of drumLanes.keys()) assert.ok(instructions.includes(lane))
  assert.doesNotThrow(() => examples.forEach(({ edits }) => parseCommands(edits)))
  assert.ok(instructions.length / 4 < 6000)
})

test("limiti di una risposta e del numero di note", () => {
  const events = Array.from({ length: maxNotes / 16 }, (_, i) => `${(i % 32) / 2}:${40 + (i % 60)}:1`)
  const line = "notes lead 1| " + events.join(" ")
  assert.ok(line.length <= limits.edit)
  const song = play([bars(16), line, "add lead 2-16=1"])
  assert.equal(song.tracks.lead.notes!.length, maxNotes)
  const over = applyEdits(song, ["add lead 0:60:1"])
  assert.match(scoreError(over)!, new RegExp(`up to ${maxNotes} notes`))
  assert.equal(over.song, song)
  assert.equal(applyEdits(session(), [line + " ".repeat(6000)]).accepted.length, 0)
  assert.equal(applyEdits(session(), Array(161).fill("bpm 90")).rejected.length, 1)
  assert.throws(() => parseCommands(["x".repeat(6001)]))
})

test("32 tracce piene di 32 battute si salvano e si descrivono entro il limite", () => {
  const ids = [...trackIds(session()).filter((id) => id !== "vocal")] as string[]
  for (let i = 2; ids.length < 31; i++) ids.push(`lead${i}`)
  const edits = ids.map((id) => {
    const kit = id === "drums"
    const events = Array.from({ length: 32 }, (_, bar) => {
      const notes = Array.from({ length: 12 }, (_, i) =>
        [
          i + 0.333,
          kit ? pick(kitHits) : id === "percussion" ? 54 : 48 + Math.floor(random() * 30),
          1.333,
        ].join(":"),
      )
      return bar + 1 + "| " + notes.join(" ")
    })
    return `notes ${id} ${events.join(" ")}`
  })
  const song = play([bars(32), ...edits, "volume lead9 40"])
  assert.equal(trackIds(song).length, 32)
  assert.ok(reopens(song).length < maxFile)
  const started = performance.now()
  const state = describe(song, "lead9")
  assert.ok(performance.now() - started < 1000)
  assert.ok(state.length <= limits.described, String(state.length))
  assert.match(state, /left out here for lack of space/)
  // The last track and the first ones are kept in full.
  for (const id of ["lead9", "harmony", "bass"]) assert.ok(state.includes(`\nnotes ${id} `), id)
  for (const id of ids) assert.match(state, new RegExp("^" + id + " ", "m"))
  // A part that is left out still says where it rests.
  const form = describe(play(["rest vocal 9", ...ids.map((id) => `rest ${id} 1-4 32`)], song), "lead9")
  assert.ok(form.length <= limits.described, String(form.length))
  assert.match(form, /left out here/)
  for (const id of ids) assert.match(form, new RegExp(`^rest ${id} 1-4 32$`, "m"))
  const worst =
    "notes X 1| " + Array.from({ length: 64 }, (_, i) => `${i / 4}:${40 + i}:1`).join(" ") + " 2-32=1"
  const packed = play([
    bars(32),
    ...ids.map((id) => (/^(drums|perc)/.test(id) ? "clear " + id : worst.replace("X", id))),
  ])
  assert.ok(describe(packed).length <= limits.described)
})

test("i progetti salvati prima delle tracce in più restano validi e uno vuoto resta nuovo", () => {
  const old = JSON.parse(projectText({ song: session() }))
  Object.assign(old.song, { style: "Disco", swing: 0.08 })
  const { song } = parseProject(JSON.stringify(old))
  assert.ok(isNewProject({ song }))
  assert.ok(isNewProject({ song: session() }))
  assert.equal(isNewProject({ song: play(["swing 20"]) }), false)
  assert.equal(isNewProject({ song: play(["on lead2"]) }), false)
  const with33 = structuredClone(old)
  for (let i = 2; i < 27; i++) with33.song.tracks["lead" + i] = old.song.tracks.lead
  assert.throws(() => parseProject(JSON.stringify(with33)))
  for (const wrong of [{ duck: 2 }, { feel: "fast" }, { swings: 12 }])
    assert.throws(() => parseProject(JSON.stringify({ ...old, song: { ...old.song, ...wrong } })))
})

test("una risposta tagliata o illeggibile si spiega a chi ha chiesto", async (t) => {
  const answer = (finish_reason: string, content: string) =>
    t.mock.method(globalThis, "fetch", async () =>
      Response.json({ choices: [{ finish_reason, message: { content } }] }),
    )
  answer("length", '{"edits":["bpm')
  await assert.rejects(cloudCompose("key", "a", "b"), /too long for one answer/)
  answer("stop", "no")
  await assert.rejects(cloudCompose("key", "a", "b"), /cannot be read as music/)
  answer("stop", '{"edits":["bpm 90"]}')
  assert.deepEqual((await cloudCompose("key", "a", "b")).edits, ["bpm 90"])
})

test("una nota brevissima, una figura di percussione e una riscrittura illeggibile non fanno danni", () => {
  assert.equal(play(["notes lead 0:C4:0.001"]).tracks.lead.notes!.length, 4)
  const taiko = play(["chords C C C C", "sound percussion taiko", "figure percussion 1..1..1.1..1..1."])
  assert.deepEqual(lineup(taiko), ["percussion:taiko"])
  const { song } = applyEdits(session(true), ["remove lead", "sound lead cello", "notes lead 0:H4:4"])
  assert.equal(song.tracks.lead.enabled, false)
})
