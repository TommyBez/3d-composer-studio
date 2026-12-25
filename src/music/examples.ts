import { applyEdits } from "./edits.ts"
import { session } from "./session.ts"

const scores = {
  Vespers: [
    [
      "bpm 116",
      "style Disco",
      "chords Am9 Dm9 G13 Cmaj9",
      "sound harmony rhodes",
      "figure harmony ..x...x...x...x. ..x...x...x..x.. ..x...x...x...x. ..x...x..x..x...",
    ],
    [
      "sound bass electric",
      "volume bass 78",
      "tone bass 68",
      "touch bass 75",
      "figure bass 1-.5..3-.4..5.1. 1-.4..3-.2..4-1.",
    ],
    [
      "sound drums live",
      "rhythm kick 0@118 4@112 8@118 12@112 | 0@118 4@112 8@118 12@110 15@60",
      "rhythm snare 4@115 7@42 12@118 | 4@115 9@40 12@118 15@52",
      "rhythm hat 0@92 2@58 4@88 6@60 8@92 10@58 12@88 14@62 | 0@92 2@58 4@88 6@60 8@92 10@58 12@88 14@68",
      "rhythm open 2@80 10@76 | 2@80 10@84",
      "rhythm crash 1| 0@42",
    ],
    [
      "sound lead synth",
      "volume lead 72",
      "tone lead 58",
      "attack lead 18",
      "release lead 58",
      "touch lead 42",
      "motion lead 64",
      "delay lead 28",
      "reverb lead 26",
      "notes lead 0:72:2@96 2:74:2@90 4:76:4@108 10:74:2@84 12:72:3@92 " +
        "16:69:2@88 18:72:2@94 20:77:4@104 26:76:2@86 28:74:3@90 " +
        "32:72:2@96 34:74:2@90 36:76:4@108 42:79:2@96 44:76:3@92 " +
        "48:74:2@92 50:72:2@96 52:74:2@88 54:72:2@90 56:71:4@100 60:72:4@106",
    ],
  ],
  Nocturne: [
    [
      "bpm 92",
      "style Disco",
      "chords Fm9 Dbmaj9 Bbm9 C7b9 Fm9 Abmaj7 Gm7b5 C7alt",
      "sound piano piano",
      "touch piano 30",
      "reverb piano 45",
      "rhythm piano 0:3@70 6:2@55 11:4@78 | 2:3@65 8:2@50 13:2@72 | " +
        "0:4@74 7:2@58 12:3@70 | 2:2@62 6:3@68 11:2@55 | " +
        "0:3@72 6:2@56 10:4@75 | 2:3@64 9:2@52 14:2@68 | " +
        "0:2@68 4:3@74 8:2@60 12:2@72 | 0:4@78 6:2@65 11:3@70 14:2@58",
    ],
    [
      "sound bass electric",
      "volume bass 62",
      "tone bass 55",
      "figure bass 1-.5..3..2.4.-.. 1-..3..5.2-.1-..",
    ],
    [
      "sound drums live",
      "volume drums 50",
      "tone drums 45",
      "reverb drums 30",
      "rhythm kick 0@78 8@65 10@55 | 0@75 6@50 11@68",
      "rhythm snare 4@75 7@28 12@72 15@25 | 4@74 9@30 12@76 14@28",
      "rhythm hat 0@60 2@38 4@58 6@35 8@62 10@38 12@56 14@40 | 0@58 2@35 4@60 6@38 8@55 10@40 12@62 14@36",
      "rhythm crash 3| 0@42",
      "rest drums 1-2",
    ],
    [
      "sound lead flute",
      "volume lead 72",
      "attack lead 65",
      "motion lead 30",
      "delay lead 18",
      "reverb lead 40",
      "notes lead 0:68:6@82 6:67:2@68 8:70:8@88 18:68:4@74 22:65:6@80 28:63:4@65 " +
        "34:65:6@78 40:68:4@84 44:70:4@76 48:73:6@86 56:72:8@72 " +
        "64:68:6@84 70:70:2@70 72:72:8@90 82:75:6@88 88:72:4@74 92:70:4@68 " +
        "98:68:4@76 102:67:2@66 104:65:6@82 112:67:8@78 120:68:8@86",
    ],
  ],
}

export type ExampleName = "Disco" | keyof typeof scores

export function exampleSong(name: ExampleName) {
  if (name === "Disco") return session(true)
  let song = session()
  for (const part of scores[name]) {
    const change = applyEdits(song, part)
    if (change.rejected.length) throw new Error(name + " · " + change.rejected.join(", "))
    song = change.song
  }
  return song
}
