import { entry, kitAlias, kitHits, standardHit, synthSounds, type SynthSound } from "../music/catalog.ts"
import { inOrder, maxNotes } from "../music/notation.ts"
import {
  addTrack,
  maxBars,
  maxTracks,
  roles,
  session,
  setTrack,
  trackIds,
  tracks,
  type Channel,
  type Note,
  type PlayedRole,
  type Song,
} from "../music/session.ts"
import { clamp, mod, parseChord, pitchNames } from "../music/theory.ts"

// Opens a MIDI file as a song: up to the longest loop of the studio, with every
// part on the sound that the file asks for, and a chord for each bar.
export type Opened = {
  song: Song
  // What the file holds, which may be more than the studio can take.
  bars: number
  parts: number
  left: number
  // When it is not the four quarters of the studio.
  meter?: string
}

type Event = { tick: number; track: number; port: number; status: number; a: number; b: number }
type File = {
  division: number
  events: Event[]
  names: string[]
  instruments: string[]
  marks: { tick: number; text: string }[]
  tempos: { tick: number; bpm: number }[]
  meter?: string
  // Where the file says that the music ends.
  end: number
}

class Reader {
  private at = 0
  private data: Uint8Array
  constructor(data: Uint8Array) {
    this.data = data
  }
  get over() {
    return this.at >= this.data.length
  }
  byte() {
    if (this.over) throw new RangeError("The file ends too early.")
    return this.data[this.at++]
  }
  number(size: number) {
    let value = 0
    while (size--) value = value * 256 + this.byte()
    return value
  }
  // Seven bits at a time.
  variable() {
    let value = 0
    let byte
    do {
      byte = this.byte()
      value = value * 128 + (byte & 127)
    } while (byte & 128)
    return value
  }
  take(size: number) {
    const part = this.data.subarray(this.at, this.at + size)
    this.at += size
    return part
  }
}
function words(data: Uint8Array) {
  let text
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(data)
  } catch {
    text = new TextDecoder("latin1").decode(data)
  }
  return text.replaceAll("\0", "").trim()
}

function readMeta(file: File, track: number, tick: number, type: number, data: Uint8Array) {
  if (type === 0x03) file.names[track] ||= words(data)
  if (type === 0x04) file.instruments[track] ||= words(data)
  if (type === 0x06) file.marks.push({ tick, text: words(data) })
  if (type === 0x51 && data.length === 3)
    file.tempos.push({ tick, bpm: 60e6 / (data[0] * 65536 + data[1] * 256 + data[2] || 5e5) })
  if (type === 0x58 && data.length >= 2) {
    // Bars that fall on those of the studio make no difference.
    const beats = (4 * data[0]) / 2 ** data[1]
    if (4 % beats && beats % 4) file.meter ??= data[0] + "/" + 2 ** data[1]
  }
}
function readTrack(data: Uint8Array, track: number, file: File) {
  const from = new Reader(data)
  let tick = 0
  let port = 0
  let status = 0
  while (!from.over) {
    tick += from.variable()
    file.end = Math.max(file.end, tick)
    let first = from.byte()
    if (first === 0xff) {
      const type = from.byte()
      const content = from.take(from.variable())
      if (type === 0x2f) return
      if (type === 0x21) port = content[0] ?? 0
      readMeta(file, track, tick, type, content)
      continue
    }
    if (first === 0xf0 || first === 0xf7) {
      from.take(from.variable())
      continue
    }
    // Without a new status the last one goes on.
    if (first & 128) {
      status = first
      first = from.byte()
    }
    if (status < 128) throw new Error("Unrecognized MIDI data.")
    const kind = status >> 4
    const b = kind === 12 || kind === 13 ? 0 : from.byte()
    file.events.push({ tick, track, port, status, a: first & 127, b: b & 127 })
  }
}

function parse(data: Uint8Array): File {
  const from = new Reader(data)
  if (words(from.take(4)) !== "MThd") throw new Error("This is not a MIDI file.")
  const header = new Reader(from.take(from.number(4)))
  header.number(4)
  let division = header.number(2)
  // Frames of a film instead of parts of a beat: a beat of half a second.
  if (division & 0x8000) division = ((256 - (division >> 8)) * (division & 255)) / 2
  const lists = { events: [], names: [], instruments: [], marks: [], tempos: [] }
  const file: File = { division: division || 480, end: 0, ...lists }
  // A file that was cut short still holds most of its music.
  try {
    for (let track = 0; !from.over;) {
      const type = words(from.take(4))
      const content = from.take(from.number(4))
      if (type === "MTrk") readTrack(content, track++, file)
    }
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
  }
  // The settings of a channel may be in another track than its notes.
  file.events.sort((a, b) => a.tick - b.tick)
  return file
}

type Key = { pitch: number; from: number; to: number; velocity: number }
type Curve = [tick: number, value: number][]
class Seat {
  program?: number
  volume?: number
  pan?: number
  pedal = false
  // Released, but still ringing under the pedal.
  held: Key[] = []
  // The wheel in cents, and how far it goes. Then the swell pedal.
  bends: Curve = []
  range = 2
  swells: Curve = []
  private parameter = -1
  control(tick: number, a: number, b: number) {
    if (a === 7) this.volume = b / 127
    if (a === 10) this.pan = clamp(b / 63.5 - 1, -1, 1)
    if (a === 11) this.swells.push([tick, b])
    if (a === 100 || a === 101) this.parameter = a === 101 ? b << 7 : (this.parameter & 0x3f80) | b
    if (a === 6 && this.parameter === 0) this.range = b
    if (a !== 64) return
    this.pedal = b >= 64
    if (!this.pedal) for (const key of this.held.splice(0)) key.to = tick
  }
}
type Part = {
  name: string
  instrument: string
  drums: boolean
  keys: Key[]
  // The settings of the first note.
  program?: number
  volume?: number
  pan?: number
  bends: Curve
  swells: Curve
}

function partsOf(file: File) {
  const parts = new Map<string, Part>()
  const seats = new Map<number, Seat>()
  const down = new Map<string, Key>()
  for (const { tick, track, port, status, a, b } of file.events) {
    const channel = port * 16 + (status & 15)
    let seat = seats.get(channel)
    if (!seat) seats.set(channel, (seat = new Seat()))
    const kind = status >> 4
    if (kind === 12) seat.program = a
    if (kind === 11) seat.control(tick, a, b)
    if (kind === 14) seat.bends.push([tick, ((b * 128 + a - 8192) / 8192) * seat.range * 100])
    if (kind !== 8 && kind !== 9) continue
    const id = track + ":" + channel
    const key = id + ":" + a
    const sounding = down.get(key)
    if (sounding) {
      down.delete(key)
      sounding.to = tick
      if (seat.pedal) seat.held.push(sounding)
    }
    if (kind === 8 || !b) continue
    // The same string cannot ring twice.
    for (const old of seat.held) if (old.pitch === a) old.to = tick
    seat.held = seat.held.filter((old) => old.pitch !== a)
    let part = parts.get(id)
    if (!part) {
      const { program, volume, pan, bends, swells } = seat
      const [name = "", instrument = ""] = [file.names[track], file.instruments[track]]
      const drums = (status & 15) === 9
      part = { name, instrument, drums, keys: [], program, volume, pan, bends, swells }
      parts.set(id, part)
    }
    const struck = { pitch: a, from: tick, to: file.end, velocity: b / 127 }
    part.keys.push(struck)
    down.set(key, struck)
  }
  return [...parts.values()]
}

/* What plays a part */

const melodic = synthSounds.filter((sound) => entry(sound).range)
const kits = synthSounds.filter((sound) => entry(sound).family === "Drum kits")
const hands = synthSounds.filter((sound) => entry(sound).hits)
const closest = (sounds: SynthSound[], program: number) =>
  sounds.reduce((best, sound) => {
    const far = (sound: SynthSound) => {
      const { gm } = entry(sound)
      // General MIDI goes by families of eight.
      return Math.abs(gm - program) + (gm >> 3 === program >> 3 ? 0 : 100)
    }
    return far(sound) < far(best) ? sound : best
  })
// Several sounds share a program, but a file may say the name of the one it wants.
function soundNamed({ name, instrument }: Part) {
  const wanted = (instrument || name).toLowerCase()
  return synthSounds.find((sound) => entry(sound).name.toLowerCase() === wanted)
}
function soundOf(part: Part) {
  const { name, program } = part
  const named = soundNamed(part)
  if (named && melodic.includes(named)) return named
  if (program !== undefined) return closest(melodic, program)
  const word = name.toLowerCase()
  return melodic.find((s) => word.length > 3 && entry(s).name.toLowerCase().includes(word)) ?? "piano"
}
const played = roles.filter((role): role is PlayedRole => role !== "vocal")
function roleNamed(name: string) {
  const [, first] = /^(\D+?)(?: \d+)?(?: - .+)?$/.exec(name) ?? []
  return played.find((role) => tracks[role].name === first)
}
function roleFor(sound: SynthSound, notes: Note[]): PlayedRole {
  const { family } = entry(sound)
  const pitches = notes.map((note) => note.pitch).sort((a, b) => a - b)
  if (family === "Basses" || pitches[pitches.length >> 1] < 45) return "bass"
  let sung = 0
  let covered = 0
  let until = 0
  for (const { at, length } of notes) {
    sung += length
    covered += Math.max(0, at + length - Math.max(until, at))
    until = Math.max(until, at + length)
  }
  if (sung / covered > 1.5) return ["Keyboards", "Guitars & plucked"].includes(family) ? "piano" : "harmony"
  // A line that is bent is sung, however fast it is.
  return notes.length / covered > 2.5 && !notes.some((note) => note.expression) ? "arp" : "lead"
}

// The strokes of a kit stay together, every other piece has its own player.
function strokesOf(part: Part) {
  const named = soundNamed(part)
  const kit = named && kits.includes(named) ? named : closest(kits, part.program ?? 0)
  const groups = new Map<SynthSound, Key[]>()
  const give = (sound: SynthSound, key: Key, pitch: number) => {
    const group = groups.get(sound)
    if (group) group.push({ ...key, pitch })
    else groups.set(sound, [{ ...key, pitch }])
  }
  for (const key of part.keys) {
    const own = named && entry(named).hits?.find((hit) => (standardHit[hit] ?? hit) === key.pitch)
    const piece = kitHits.includes(key.pitch) ? key.pitch : kitAlias[key.pitch]
    const hand = hands.find((sound) => entry(sound).hits!.includes(key.pitch))
    if (own) give(named, key, own)
    else if (piece) give(kit, key, piece)
    else if (hand) give(hand, key, key.pitch)
  }
  return groups
}

function valueAt(curve: Curve, tick: number, usual: number) {
  let low = 0
  let high = curve.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (curve[middle][0] <= tick) low = middle + 1
    else high = middle
  }
  return low ? curve[low - 1][1] : usual
}
// How a note moves while it sounds. `full` is the swell that changes nothing.
function gesture({ bends, swells }: Part, { from, to }: Key, seconds: number, full: number) {
  if (!bends.length && !swells.length) return
  const size = clamp(Math.round(seconds * 32), 3, 64)
  const points = Array.from({ length: size }, (_, i): [cents: number, level: number] => {
    const tick = from + ((to - from - 1) * i) / (size - 1)
    const cents = clamp(Math.round(valueAt(bends, tick, 0)), -200, 200)
    return [cents, clamp(Math.round((100 * valueAt(swells, tick, 127)) / full), 0, 140)]
  })
  const [, level] = points[0]
  if (points.some(([cents, other]) => cents || Math.abs(other - level) > 2)) return points
}

/* The harmony of a bar, for the parts that the studio plays by itself */

const common = ["", "m", "7", "m7", "maj7", "sus4", "dim", "m7b5"]
const chords = pitchNames.flatMap((root) => common.map((quality) => parseChord(root + quality)!))
function guess(notes: Note[], bar: number, usual: number[]) {
  const weights = usual.map((weight) => weight * 0.02)
  let lowest = 128
  let bass = 0
  for (const { at, length, pitch, velocity } of notes) {
    const inside = Math.min(at + length, bar * 4 + 4) - Math.max(at, bar * 4)
    if (inside <= 0) continue
    weights[mod(pitch, 12)] += Math.min(inside, 2) * velocity
    if (pitch < lowest) [lowest, bass] = [pitch, mod(pitch, 12)]
  }
  if (lowest === 128) return
  const all = weights.reduce((sum, weight) => sum + weight, 0)
  let best = { name: "C", score: -Infinity }
  for (const { name, root, tones } of chords) {
    const inside = tones.reduce((sum, tone) => sum + weights[mod(root + tone, 12)], 0)
    const missing = tones.filter((tone) => weights[mod(root + tone, 12)] < 0.04 * all).length
    const score = inside - (0.08 * missing + 0.03 * tones.length) * all + (root === bass ? 0.2 * all : 0)
    if (score > best.score) best = { name, score }
  }
  return best.name
}
type Written = { tick: number; chord: string }[]
// Marks may be chords, but also the letters of the sections of a song.
function chordsOf({ marks }: File): Written {
  const written = marks.flatMap(({ tick, text }) => {
    const chord = parseChord(text)
    return chord ? [{ tick, chord: chord.name }] : []
  })
  const names = new Set(written.map(({ chord }) => chord))
  const letters = [...names].every((name, i) => name === "ABCDEFG"[i])
  return written.length < 0.7 * marks.length || (letters && names.size > 1) ? [] : written
}
function progression(written: Written, notes: Note[], bars: number, beatOf: (tick: number) => number) {
  const usual = Array<number>(12).fill(0)
  for (const { pitch, length } of notes) usual[mod(pitch, 12)] += Math.min(length, 2)
  const most = Math.max(...usual, 1e-9)
  const share = usual.map((weight) => weight / most)
  const names = Array.from({ length: bars }, (_, bar) =>
    written.length
      ? written.findLast(({ tick }) => Math.round(beatOf(tick) / 4) <= bar)?.chord
      : guess(notes, bar, share),
  )
  // A silent bar keeps the chord before it, and the first ones that after.
  let last = names.find((name) => name) ?? "C"
  return names.map((name) => (last = name ?? last))
}

/* The song */

// One tempo for the whole song: that of most of what will be heard, at a pace
// that the studio can play.
function tempoOf({ tempos, end }: File, from: number, to: number) {
  const changes = [{ tick: 0, bpm: 120 }, ...tempos.sort((a, b) => a.tick - b.tick)]
  const lasts = new Map<number, number>()
  for (const [i, { tick, bpm }] of changes.entries()) {
    const until = Math.min(changes[i + 1]?.tick ?? Infinity, end, to)
    lasts.set(bpm, (lasts.get(bpm) ?? 0) + Math.max(0, until - Math.max(tick, from)))
  }
  let [bpm] = [...lasts].reduce((a, b) => (b[1] >= a[1] ? b : a))
  let pace = 1
  while (Math.round(bpm) < 55) [bpm, pace] = [bpm * 2, pace * 2]
  while (Math.round(bpm) > 200) [bpm, pace] = [bpm / 2, pace / 2]
  return { bpm: clamp(Math.round(bpm), 55, 200), pace }
}
const within = (pitch: number) => (pitch < 12 ? pitch + 12 : pitch > 119 ? pitch - 12 : pitch)

export function readMidi(data: Uint8Array): Opened {
  const file = parse(data)
  const parts = partsOf(file)
  if (!parts.length) throw new Error("This MIDI file has no notes.")
  const own = file.names[0] === "3D Composer Studio"
  const written = chordsOf(file)
  let [first, last, silent] = [Infinity, 0, 0]
  for (const { keys } of parts)
    for (const { from, to } of keys)
      [first, last, silent] = [Math.min(first, from), Math.max(last, from), Math.max(silent, to)]
  if (written.length) first = Math.min(first, written[0].tick)
  const { bpm, pace } = tempoOf(file, first, first + 4 * maxBars * file.division)
  // Files often begin with an empty bar or with a count-in.
  const bar = (4 * file.division) / pace
  const origin = own ? 0 : Math.floor(first / bar) * bar
  const beatOf = (tick: number) => ((tick - origin) / file.division) * pace
  // A last chord may ring for a beat over the end without asking for a bar.
  const total = own ? beatOf(file.end) / 4 : Math.max(beatOf(last) / 4 + 0.001, (beatOf(silent) - 1) / 4)
  const whole = Math.max(1, own ? Math.round(total) : Math.ceil(total))
  const bars = Math.min(whole, maxBars)

  const notesOf = (part: Part, keys: Key[]) =>
    inOrder(
      keys.flatMap((key): Note[] => {
        const at = beatOf(key.from)
        if (at < 0 || at >= bars * 4) return []
        const length = clamp(beatOf(key.to) - at, 1 / 64, bars * 4 - at)
        const expression = part.drums ? undefined : gesture(part, key, (length * 60) / bpm, own ? 104 : 127)
        return [
          { at, length, pitch: within(key.pitch), velocity: key.velocity, ...(expression && { expression }) },
        ]
      }),
    ).slice(0, maxNotes)
  const wanted = parts.flatMap((part) => {
    const { name, volume, pan } = part
    if (part.drums)
      return [...strokesOf(part)].map(([sound, keys]) => {
        const role: PlayedRole = kits.includes(sound) ? "drums" : "percussion"
        return { role, sound, notes: notesOf(part, keys), volume, pan }
      })
    const sound = soundOf(part)
    let notes = notesOf(part, part.keys)
    const role = roleNamed(name) ?? roleFor(sound, notes)
    // Only a line of single notes can be bent.
    if (role !== "lead" && role !== "bass") notes = notes.map(({ expression: _, ...note }) => note)
    return [{ role, sound, notes, volume, pan }]
  })
  const heard = wanted.filter(({ notes }) => notes.length)
  if (!heard.length) throw new Error("This MIDI file has no notes.")

  // The faders of a file only make sense against each other: keep the usual
  // balance of the studio, and move from there.
  const faders = heard.flatMap(({ volume }) => volume ?? [])
  const middle = faders.reduce((sum, volume) => sum + volume, 0) / faders.length
  let song = session()
  const taken = new Set<PlayedRole>()
  let left = 0
  for (const { role, sound, notes, volume, pan } of heard) {
    const usual = song.tracks[role].volume
    const level = own ? volume : volume && clamp(usual * (volume / middle), 0.1, 1)
    const patch: Partial<Channel> = {
      enabled: true,
      instrument: sound,
      notes,
      ...(level !== undefined && { volume: level }),
      ...(pan !== undefined && { pan }),
    }
    if (!taken.has(role)) song = setTrack(song, role, patch)
    else if (trackIds(song).length < maxTracks) song = addTrack(song, role, patch).song
    else left++
    taken.add(role)
  }
  const pitched = heard.flatMap(({ role, notes }) => (role === "drums" || role === "percussion" ? [] : notes))
  // The file has its own player already: every note stays where it is.
  song = { ...song, bpm, feel: "grid", progression: progression(written, pitched, bars, beatOf) }
  return { song, bars: whole, parts: heard.length, left, meter: file.meter }
}
