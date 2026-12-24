import { applyStyle, playBand } from "../../music/edits.ts"
import type { ExampleName } from "../../music/examples.ts"
import { exampleSong } from "../../music/examples.ts"
import { session, styleInfo, type Song, type Style } from "../../music/session.ts"

// A style alone would play its band on a single chord: each of these brings
// its own tempo and a few chords that show it at its best.
const chords: [Style, string][] = [
  ["House", "Am7 Fmaj7 Dm7 Em7"],
  ["Techno", "Cm Cm Ab Gm"],
  ["Lo-fi", "Dm9 G13 Cmaj9 Am9"],
  ["Trap", "Fm Db Ab Eb"],
  ["Funk", "Dm7 G7 Dm7 G7"],
  ["Rock", "Em C G D"],
  ["Bossa nova", "Dm7 G7 Cmaj7 A7"],
  ["Epic", "Dm Bb F C"],
]

const once = <T>(make: () => T) => {
  let made: T | undefined
  return () => (made ??= make())
}
const play = (song: Song, style: Style, progression: string[]) =>
  playBand(applyStyle({ ...song, bpm: styleInfo[style].bpm, progression }, style))

export const bands = chords.map(([style, chords]) => {
  const progression = chords.split(" ")
  return {
    style,
    progression,
    bpm: styleInfo[style].bpm,
    join: (song: Song) => play(song, style, progression),
    preview: once(() => play(session(), style, progression)),
  }
})

// What they are is written here, so that a page can name them without having
// composed them.
const songs: [ExampleName, string][] = [
  ["Disco", "122 BPM · D minor"],
  ["Vespers", "116 BPM · A minor"],
  ["Nocturne", "92 BPM · F minor"],
]
export const examples = songs.map(([name, detail]) => ({
  name,
  detail,
  preview: once(() => exampleSong(name)),
}))

export const requests = [
  "Dark 808s with a lonely music box",
  "Nylon guitar and flute at sunset",
  "Strings that rise to a solo horn",
]
