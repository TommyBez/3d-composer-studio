import assert from "node:assert/strict"
import { test } from "node:test"
import { repeatBar, restBars, removeBar } from "../src/music/bars.ts"
import { changeOf } from "../src/music/changes.ts"
import { applyEdits, applyStyle, changeSound, dropTrack, playBand } from "../src/music/edits.ts"
import { wholePart } from "../src/music/score.ts"
import {
  addTrack,
  changeKey,
  session,
  setTrack,
  type Note,
  type Song,
  type Take,
} from "../src/music/session.ts"
import { playersChanged } from "../src/ui/dialogs/song-sheet.ts"
import { characters } from "../src/ui/dock/master/characters.ts"

const demo = session(true)
const changed = (after: Song, before = demo) => changeOf({ song: before }, { song: after })
const asked = (...edits: string[]) => changed(applyEdits(demo, edits).song)
const note = (at: number, pitch = 60): Note => ({ at, pitch, length: 1, velocity: 0.8 })

test("una modifica si chiama con il nome di ciò che è cambiato", () => {
  assert.equal(changed({ ...demo, bpm: 130 }), "Tempo 122 to 130 BPM")
  assert.equal(changed(setTrack(demo, "bass", { volume: 0.3 })), "Volume of Bass")
  assert.equal(changed(setTrack(demo, "bass", { enabled: false })), "Bass off")
  assert.equal(changed(demo, setTrack(demo, "bass", { enabled: false })), "Bass on")
  // The mixer also turns on what is heard alone.
  const quiet = setTrack(demo, "lead", { enabled: false })
  assert.equal(changed(setTrack(quiet, "lead", { enabled: true, solo: true }), quiet), "Solo of Melody")
  assert.equal(changed(setTrack(demo, "bass", { name: "Low end" })), "Name of Bass")
  assert.equal(
    changed(setTrack(setTrack(demo, "bass", { name: "Low end" }), "bass", { pan: 1 })),
    "2 changes in Bass",
  )
  assert.equal(changed(setTrack(demo, "bass", { low: 0.6, high: 0.4, drive: 0.7 })), "3 changes in Bass")
  assert.equal(changed(restBars(demo, "drums", [0, 1])), "Rests of Drums")
  assert.equal(changed(applyStyle(demo, "Trap")), "Style Trap")
  assert.equal(changed({ ...demo, swing: 0.4 }), "Swing")
  assert.equal(changed({ ...demo, space: "Plate" }), "Reverb Plate")
  const { master } = characters.find(({ name }) => name === "Loud")!
  assert.equal(changed({ ...demo, master }), "Master Loud")
  assert.equal(changed({ ...demo, master: { ...master, width: 0.7 } }, { ...demo, master }), "Master width")
  assert.equal(changeOf({ song: demo }, { song: demo, name: "Una notte" }), "Name of the song")
})

test("accordi, battute e tonalità portano con sé le parti scritte, e contano una volta", () => {
  const [first, second, , last] = demo.progression
  assert.equal(changed({ ...demo, progression: [first, second, "Am7", last] }), "Chord of bar 3")
  assert.equal(changed({ ...demo, progression: ["Am7", second, "Am7", last] }), "Chords of 2 bars")
  assert.equal(changed(repeatBar(demo, 1)), "1 bar added")
  assert.equal(changed(removeBar(demo, 0)), "1 bar removed")
  assert.equal(changed(changeKey(demo, "Em")), "Key E minor")
})

test("delle note si dice quante sono cambiate, anche in una parte che era automatica", () => {
  const written = setTrack(demo, "lead", { notes: [note(0), note(2), note(4)] })
  const more = [0, 1, 2, 3].map((i) => note(8 + i))
  const { notes } = written.tracks.lead
  assert.equal(
    changed(setTrack(written, "lead", { notes: [...notes!, ...more] }), written),
    "4 notes in Melody",
  )
  // A note that moves is one note.
  const moved = [...notes!.slice(0, 2), note(5, 67)]
  assert.equal(changed(setTrack(written, "lead", { notes: moved }), written), "1 note in Melody")
  assert.equal(changed(setTrack(written, "lead", { notes: [] }), written), "3 notes in Melody")
  const part = wholePart(demo, "arp")
  const byHand = setTrack(demo, "arp", { notes: [...part.map((n) => ({ ...n })), note(15.5, 90)] })
  assert.equal(changed(byHand), "1 note in Arpeggio")
  assert.equal(changed(demo, byHand), "Part of Arpeggio")
  assert.equal(changed(setTrack(demo, "arp", { variant: 1 })), "Pattern of Arpeggio")
})

test("chi entra e chi esce si chiama con il suo strumento, o con il suo nome", () => {
  const { song, id } = addTrack(demo, "harmony", { instrument: "strings" })
  assert.equal(changed(song), "Strings added")
  assert.equal(changed(demo, song), "Strings removed")
  assert.equal(changed(demo, setTrack(song, id, { name: "Swells" })), "Swells removed")
  // The first track of a role is always in the song: it is there once it is used.
  const empty = session()
  const joined = setTrack(empty, "bass", { instrument: "sub", enabled: true })
  assert.equal(changed(joined, empty), "Sub bass added")
  assert.equal(changed(dropTrack(joined, "bass"), joined), "Sub bass removed")
  assert.equal(changed(setTrack(demo, "piano", { instrument: "rhodes" })), "Sound of Piano")
  const congas = changeSound(setTrack(demo, "percussion", { notes: [note(0, 54)] }), "percussion", "congas")
  assert.equal(changed(setTrack(demo, "percussion", congas)), "Sound of Percussion")
})

test("la voce che arriva o se ne va porta la sua traccia, e il troppo non si elenca", () => {
  const take: Take = { samples: new Float32Array(8), sampleRate: 8000, bpm: 122, beats: 4 }
  const sung = { song: setTrack(demo, "vocal", { enabled: true }), take }
  assert.equal(changeOf({ song: demo }, sung), "Voice recorded")
  assert.equal(changeOf(sung, { song: demo }), "Recording removed")
  assert.equal(asked("bpm 100", "volume bass 40"), "Tempo 122 to 100 BPM · Volume of Bass")
  assert.equal(asked("bpm 100", "volume bass 40", "off drums"), "Several changes")
})

test("una band che prende il posto di un'altra si racconta per nome", () => {
  const told = (song: Song) => playersChanged(song, playBand(song))
  const house = playBand(applyStyle(session(), "House"))
  assert.equal(
    told(applyStyle(session(), "Techno")),
    "Rave stab, Synth bass, Acid, Shaker, Sync lead and 909 kit joined.",
  )
  assert.equal(
    told(applyStyle(house, "Techno")),
    "Acid joined. Strings left. House piano is muted. Chords now play Rave stab, Melody now plays Sync lead.",
  )
  assert.equal(
    told(applyStyle(house, "Bossa nova")),
    "Chords, Bass, Piano, Melody and Drums have a new sound.",
  )
})
