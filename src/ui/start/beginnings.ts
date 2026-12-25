import { applyStyle, playBand } from "../../music/edits.ts"
import type { ExampleName } from "../../music/examples.ts"
import { exampleSong } from "../../music/examples.ts"
import { session, styleInfo, type Song, type Style } from "../../music/session.ts"

// A style alone would play its band on a single chord: each of these brings
// its own tempo and the chords one expects of it. The first is its key.
const chords: Record<Exclude<Style, "Free">, string> = {
  Disco: "Gm7 Cm7 F7 Bbmaj7 Ebmaj7 Am7b5 D7sus4 D7",
  House: "Am7 Fmaj7 Dm7 Em7",
  "Deep house": "Cm9 Fm9 Abmaj9 Gm7",
  "Tech house": "Fm7 Fm7 Fm7 Eb6",
  Techno: "Cm Cm Ab Gm",
  Trance: "F#m D A E",
  Eurodance: "Bm A G A",
  Hardstyle: "Em C D Bm",
  Electro: "C#m C#m A B",
  Breakbeat: "Am7 Am7 C D",
  "UK garage": "Bbm9 Ebm9 Ab13 Dbmaj9",
  "Drum & bass": "Fm9 Fm9 Dbmaj7 Dbmaj7 Abmaj7 Abmaj7 Eb Eb",
  Jungle: "Am9 Am9 Fmaj9 Fmaj9 Dm9 Dm9 Em7 Em7",
  Dubstep: "Gm Gm Eb F",
  "Future bass": "Abmaj9 Fm9 Dbmaj9 Eb9sus4",
  Amapiano: "F#m9 Bm9 E13 C#m7",
  Synthwave: "C#m A F#m B",
  Chiptune: "C F Ab Bb",
  Downtempo: "Gm9 Cm9 Ebmaj7 D7#9",
  Ambient: "Emaj9 Emaj9 Amaj9 Amaj9",

  Funk: "Dm7 G7 Dm7 G7",
  "Lo-fi": "Dm9 G13 Cmaj9 Am9",
  "Boom bap": "Bm7 Bm7 Gmaj7 F#7#9",
  Trap: "Fm Db Ab Eb",
  Drill: "Bbm Bbm Gb F",
  Phonk: "F#m D E C#m",
  "R&B": "Ebmaj9 Cm9 Fm9 Bb13",
  "Neo soul": "Fm9 Ebm9 Dbmaj9 C7#9",
  Soul: "A C#m7 D E7sus4",
  Motown: "Ab Fm7 Bbm7 Eb7",
  Gospel: "C C7/E F F#dim7 C/G A7 D7 G7",

  Pop: "C G Am F",
  "Synth-pop": "A F#m D E",
  Ballad: "F C/E Dm7 Dm7/C Bbmaj7 F/A Gm7 C7sus4",
  Rock: "Em C G D",
  Indie: "Emaj7 C#m7 Amaj7 B",
  Punk: "G C D C",
  Metal: "Em Em G F",
  "Post-rock": "Dadd9 Dadd9 Bm7 Gmaj7",
  "Rock and roll": "A A A A D D A A E D A E",
  Surf: "Em Em Am Em C B7 Em B7",
  Folk: "G Cadd9 G D Em C D G",
  Country: "D G D A7 D G A7 D",
  Bluegrass: "A A D A A A E7 A",

  Swing: "Bb6 G7 Cm7 F7 Bb6 Eb7 Bb6 F7",
  Bebop: "Fmaj7 Fmaj7 Em7b5 A7b9 Dm7 G7 Gm7 C7b9",
  "Jazz ballad": "Ebmaj7 Cm7 Fm7 Bb7 Gm7 C7b9 Fm7 Bb13",
  "Gypsy jazz": "Gm6 Gm6 Cm6 Cm6 Ab7 D7 Gm6 D7",
  "Second line": "Bb7 Bb7 Eb7 Eb7 Bb7 G7 C7 F7",
  Fusion: "Ebm9 Ebm9 Ab13 Ab13",
  Blues: "E7 A7 E7 E7 A7 A7 E7 E7 B7 A7 E7 B7",

  "Bossa nova": "Dm7 G7 Cmaj7 A7",
  Samba: "F6 D7b9 Gm7 C7",
  Salsa: "Gm Cm D7 Cm",
  "Cha-cha": "D G A7 G",
  Merengue: "C G7 G7 C",
  Bachata: "Bm Em A D",
  Cumbia: "Am C E7 Am",
  Reggaeton: "Cm Ab Eb Bb",
  Tango: "Dm A7 A7 Dm Gm Dm E7 A7",
  Flamenco: "Am G F E",

  Reggae: "A D Bm E",
  Dub: "Em Em Am Bm7",
  Ska: "Bb Gm Eb F",
  Dancehall: "Bbm Ab Bbm Ab",
  Soca: "Eb Bb Cm Ab",
  Afrobeat: "F#m7 F#m7 B7 B7",
  Afrobeats: "C#m7 Amaj7 B G#m7",
  Highlife: "F Bb F C F Bb C F",

  Celtic: "Em D G D Em D Bm Em",
  Balkan: "Cm Fm G7 Cm Fm Cm G7 Cm",
  Bhangra: "C#m C#m B C#m",
  Arabic: "D Eb D Cm",
  Cinematic: "Fm Db Ab/C Bbm",
  Epic: "Dm Bb F C",
  Classical: "G C/E D/F# G Em Am D7 G",
  Baroque: "D A/C# Bm F#m/A G D/F# Em7 A",
  Minimalism: "Bm Bm G/B G/B D/A D/A F#m/A F#m/A",
  March: "Bb Eb Bb F7 Bb Eb F7 Bb",
}

const once = <T>(make: () => T) => {
  let made: T | undefined
  return () => (made ??= make())
}
function band(style: Style, chords: string) {
  const progression = chords.split(" ")
  const { bpm } = styleInfo[style]
  const join = (song: Song) => playBand(applyStyle({ ...song, bpm, progression }, style))
  return { style, progression, bpm, join, preview: once(() => join(session())) }
}
export type Band = ReturnType<typeof band>

export const bands = Object.fromEntries(
  Object.entries(chords).map(([style, own]) => [style, band(style as Style, own)]),
) as Partial<Record<Style, Band>>

// The eight that everybody sees first.
export const favourites: Style[] = ["House", "Techno", "Lo-fi", "Trap", "Funk", "Rock", "Bossa nova", "Epic"]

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
