export const mod = (value: number, size: number) => ((value % size) + size) % size
export const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n))
export const pitchNames = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"]
export const noteName = (midi: number) => pitchNames[mod(midi, 12)] + (Math.floor(midi / 12) - 1)
export const frequency = (midi: number) => 440 * 2 ** ((midi - 69) / 12)
export const midiPitch = (hz: number) => 69 + 12 * Math.log2(hz / 440)

const intervals = {
  "": [0, 4, 7],
  m: [0, 3, 7],
  "7": [0, 4, 7, 10],
  maj7: [0, 4, 7, 11],
  m7: [0, 3, 7, 10],
  "6": [0, 4, 7, 9],
  m6: [0, 3, 7, 9],
  add9: [0, 4, 7, 14],
  madd9: [0, 3, 7, 14],
  "9": [0, 4, 7, 10, 14],
  maj9: [0, 4, 7, 11, 14],
  m9: [0, 3, 7, 10, 14],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  dim: [0, 3, 6],
  dim7: [0, 3, 6, 9],
  aug: [0, 4, 8],
  m7b5: [0, 3, 6, 10],
  "7sus4": [0, 5, 7, 10],
  "9sus4": [0, 5, 7, 10, 14],
  "13sus4": [0, 5, 7, 10, 14, 21],
  "69": [0, 4, 7, 9, 14],
  m69: [0, 3, 7, 9, 14],
  mmaj7: [0, 3, 7, 11],
  mmaj9: [0, 3, 7, 11, 14],
  "11": [0, 5, 7, 10, 14],
  m11: [0, 3, 7, 10, 14, 17],
  "13": [0, 4, 7, 10, 14, 21],
  maj13: [0, 4, 7, 11, 14, 21],
  m13: [0, 3, 7, 10, 14, 21],
  "maj7#11": [0, 4, 7, 11, 18],
  "maj9#11": [0, 4, 7, 11, 14, 18],
  "7#11": [0, 4, 7, 10, 18],
  "9#11": [0, 4, 7, 10, 14, 18],
  "7b5": [0, 4, 6, 10],
  "7#5": [0, 4, 8, 10],
  "7b9": [0, 4, 7, 10, 13],
  "7#9": [0, 4, 7, 10, 15],
  "7b13": [0, 4, 7, 10, 20],
  "13b9": [0, 4, 7, 10, 13, 21],
  "7b9b13": [0, 4, 8, 10, 13],
  "7#9b13": [0, 4, 8, 10, 15],
  // An altered dominant leaves its voicing to the performer. We use a
  // raised ninth and lowered thirteenth, never the natural fifth or ninth.
  "7alt": [0, 4, 8, 10, 15],
}
export const qualities = Object.keys(intervals)
type Quality = keyof typeof intervals
export type Chord = { name: string; root: number; bass: number; quality: Quality; tones: number[] }

const natural: Record<string, number> = {
  c: 0,
  d: 2,
  e: 4,
  f: 5,
  g: 7,
  a: 9,
  b: 11,
  do: 0,
  re: 2,
  mi: 4,
  fa: 5,
  sol: 7,
  la: 9,
  si: 11,
}
function pitch(name: string) {
  const match = /^(do|re|mi|fa(?!dd|ug)|sol|la|si|[a-g])([#b]?)$/i.exec(name)
  if (!match) return -1
  const accidental = match[2] === "#" ? 1 : match[2] ? -1 : 0
  return mod(natural[match[1].toLowerCase()] + accidental, 12)
}

export function parseChord(input: string): Chord | null {
  const match = /^(do|re|mi|fa(?!dd|ug)|sol|la|si|[a-g])([#b]?)([^/]*)(?:\/(.+))?$/i.exec(
    input
      .trim()
      .replaceAll("♭", "b")
      .replaceAll("♯", "#")
      .replaceAll("Δ", "maj")
      .replace("6/9", "69")
      .replace(/ø7?/, "m7b5")
      .replace("°", "dim")
      .replace(/\(([#b]\d{1,2}|alt)\)/gi, "$1"),
  )
  if (!match) return null
  const root = pitch(match[1] + match[2])
  const bass = match[4] ? pitch(match[4]) : root
  const quality = match[3]
    .replace(/^M(?=\d|$)/, "maj")
    .toLowerCase()
    .replace(/^(minor|min|-)/, "m")
    .replace(/^major/, "maj")
    .replace(/^maj$/, "")
    .replace(/sus$/, "sus4")
    .replace(/^alt$/, "7alt") as Quality
  if (root < 0 || bass < 0 || !Object.hasOwn(intervals, quality)) return null
  const spelling = (value: string, pc: number) =>
    /^[a-g][b#]$/i.test(value) ? value[0].toUpperCase() + value[1].toLowerCase() : pitchNames[pc]
  const name =
    spelling(match[1] + match[2], root) + quality + (root === bass ? "" : "/" + spelling(match[4], bass))
  return { name, root, bass, quality, tones: intervals[quality] }
}

export function chordAt(name: string) {
  const chord = parseChord(name)
  if (!chord) throw new Error("Unrecognized chord · " + name)
  return chord
}
export function transposed(name: string, delta: number) {
  const { root, bass, quality } = chordAt(name)
  return (
    pitchNames[mod(root + delta, 12)] +
    quality +
    (root === bass ? "" : "/" + pitchNames[mod(bass + delta, 12)])
  )
}
export function keyName(first: string) {
  const { root, tones } = chordAt(first)
  return pitchNames[root] + (tones.includes(3) ? "m" : "")
}
export function inRegister(midi: number, low: number) {
  return low + mod(midi - low, 12)
}
export function voiceChord(chord: Chord, low = 53) {
  return chord.tones.map((interval) => inRegister(chord.root + interval, low)).sort((a, b) => a - b)
}
export const plural = (count: number, noun: string) => count + " " + noun + (count === 1 ? "" : "s")
