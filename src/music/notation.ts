import { entry, hitNames, type SynthSound } from "./catalog.ts"
import type { Instrument, Note, PianoPattern } from "./session.ts"

// The notation of the composer, in both directions: what it writes becomes
// notes, and what a track holds is written back in the same words. Positions
// and lengths are sixteenths, with up to three decimals, counted from the bar.
//   |        the next bar       5|       bar 5
//   5=1      bar 5 equals 1     5-8=1-2  bars 5 to 8 repeat bars 1 and 2
// Without bar numbers a phrase repeats up to the end of the loop.

export const maxNotes = 4096
export const maxStrokes = 1024
const round = (n: number) => Math.round(n * 1000) / 1000
const decimal = (text: string) => (/^\d{1,3}(?:\.\d+)?$/.test(text) ? round(Number(text)) : NaN)
const short = (token: string) => token.slice(0, 24)

function withVelocity(token: string, normal: number) {
  const [field, level, ...extra] = token.split("@")
  const velocity = level === undefined ? normal : /^\d{1,3}$/.test(level) ? Number(level) / 127 : NaN
  if (extra.length || !(velocity > 0 && velocity <= 1)) throw new Error("Invalid accent · " + short(token))
  return { fields: field.split(":"), velocity }
}

const naturals: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 }
function pitchNumber(text: string) {
  if (/^\d{1,3}$/.test(text)) return Number(text)
  const name = /^([a-g])([#b♯♭]?)(-?\d)$/i.exec(text)
  if (!name) return NaN
  const accidental = !name[2] ? 0 : /[#♯]/.test(name[2]) ? 1 : -1
  return 12 * (Number(name[3]) + 1) + naturals[name[1].toLowerCase()] + accidental
}

// The lanes of a kit, in the order they are described. An open hi-hat follows
// the closed one, which rewrites both.
export const drumLanes = new Map([
  ["kick", 36],
  ["snare", 38],
  ["rim", 37],
  ["clap", 39],
  ["hat", 42],
  ["pedal", 44],
  ["open", 46],
  ["ride", 51],
  ["bell", 53],
  ["crash", 49],
  ["tom", 41],
  ["mid", 45],
  ["high", 48],
  ["cowbell", 56],
])
// The hits of a hand percussion, by name: the words that tell one from another.
export function lanesOf(instrument: Instrument): Map<string, number> {
  const { hits } = entry(instrument as SynthSound)
  if (!hits) return drumLanes
  const names = hits.map((hit) => hitNames[hit].toLowerCase().split(" "))
  return new Map(
    names.map((words, i) => {
      const own = words.filter((word) => names.length > 1 && !names.every((other) => other.includes(word)))
      return [own.join("-") || "hit", hits[i]]
    }),
  )
}
export function laneHit(instrument: Instrument, name: string) {
  const lanes = lanesOf(instrument)
  // A shaker has a single hit, and that is called shaker.
  if (lanes.size === 1 && name === instrument) return [...lanes.values()][0]
  return lanes.get(name) ?? (lanes === drumLanes ? undefined : [...lanes.values()][Number(name) - 1])
}
const cymbals = [49, 51, 53]
const hitLength = (hit: number) => (hit === 46 ? 0.46 : cymbals.includes(hit) ? 1.5 : hit > 53 ? 0.5 : 0.24)
const hitVelocity = (hit: number) => (hit === 42 ? 0.64 : 0.93)

function readBars<T extends { at: number }>(
  tokens: string[],
  count: number,
  read: (token: string) => T[],
  bars: T[][] = [],
) {
  let current = 0
  let lines = false
  let numbered = false
  function bar(index: number) {
    if (!(index >= 0 && index < count))
      throw new Error(`Bar ${index + 1} does not exist, the last one is ${count}`)
    while (bars.length <= index) bars.push([])
    return bars[index]
  }
  bar(0)
  for (const token of tokens.flatMap((word) => word.match(/^\d{1,3}\||\||[^|]+/g) ?? [])) {
    const copy = /^(\d{1,3})(?:-(\d{1,3}))?=(\d{1,3})(?:-(\d{1,3}))?$/.exec(token)
    if (copy) {
      const [first, last, from, to] = [copy[1], copy[2] ?? copy[1], copy[3], copy[4] ?? copy[3]].map(
        (n) => Number(n) - 1,
      )
      if (last < first || to < from) throw new Error("Invalid bars · " + token)
      for (let i = first; i <= last; i++) {
        const source = bar(from + ((i - first) % (to - from + 1)))
        bar(i)
        bars[i] = [...source]
      }
      if (bars.reduce((sum, { length }) => sum + length, 0) > maxNotes) throw new Error("Too many notes")
      current = last
      numbered = true
    } else if (token === "|") {
      lines = true
      if (++current < count) bar(current)
    } else if (token.endsWith("|")) {
      current = parseInt(token) - 1
      bar(current)
      numbered = true
    } else
      for (const item of read(token)) {
        const skipped = Math.floor(item.at / 4)
        bar(current + skipped).push({ ...item, at: item.at - 4 * skipped })
      }
  }
  return { bars, lines, numbered }
}

// A bar left empty between two lines is more often a slip than a rest.
function complete(bars: unknown[][]) {
  const empty = bars.findIndex((bar) => !bar.length)
  if (empty >= 0) throw new Error(`Bar ${empty + 1} is empty, number the bars to leave a rest`)
}

export const inOrder = (notes: Note[]) => notes.sort((a, b) => a.at - b.at || a.pitch - b.pitch)

// START:PITCH:LENGTH@VELOCITY. Pitches joined by + are a chord. On percussion
// the pitch is a lane and the length may be left out. With `held`, the notes of
// the track, the new ones are added to them and never repeat.
export function readNotes(tokens: string[], count: number, percussion?: Instrument, held?: Note[]): Note[] {
  const beats = count * 4
  function read(token: string): Note[] {
    const { fields, velocity } = withVelocity(token, 0.84)
    const [start, names = "", duration, ...extra] = fields
    const at = decimal(start) / 4
    const pitches = new Set(
      names.split("+").map((name) => {
        if (!percussion) return pitchNumber(name)
        const known = [...lanesOf(percussion).values()]
        return laneHit(percussion, name) ?? known.find((hit) => hit === Number(name)) ?? NaN
      }),
    )
    const lengths = decimal(duration ?? "") / 4
    const notes = [...pitches].map((pitch) => ({
      at,
      pitch,
      length: percussion && duration === undefined ? hitLength(pitch) : lengths,
      velocity,
    }))
    if (extra.length || !(at >= 0) || !notes.every((n) => n.length > 0 && n.pitch >= 12 && n.pitch <= 119))
      throw new Error("Invalid note · " + short(token))
    return notes
  }
  const before = held && Array.from({ length: count }, (): Note[] => [])
  for (const n of held ?? []) {
    const index = Math.floor(n.at / 4)
    before?.[index]?.push({ ...n, at: n.at - index * 4 })
  }
  const { bars, lines, numbered } = readBars(tokens, count, read, before)
  // The last line only closes a bar.
  if (lines && !numbered && !bars.at(-1)!.length) bars.pop()
  const written = bars.flatMap((bar, i) => bar.map((n) => ({ ...n, at: n.at + i * 4 })))
  if (!written.length) throw new Error("There are no notes")
  // A length rounded to three decimals may cross the line by a hair. A hit that
  // rings over the line does not make the phrase longer.
  const end = Math.max(
    ...written.map((n) => (percussion ? Math.floor(n.at / 4) * 4 + 4 : n.at + n.length - 0.002)),
  )
  const size = held || numbered ? beats : lines ? bars.length * 4 : Math.max(4, Math.ceil(end / 4) * 4)
  const notes: Note[] = []
  for (let offset = 0; offset < beats; offset += size)
    for (const n of written) {
      const at = n.at + offset
      if (at < beats) notes.push({ ...n, at, length: Math.min(n.length, percussion ? beats : beats - at) })
    }
  // What lies beyond a shortened loop waits for it to grow again.
  return inOrder(notes.concat(held?.filter((n) => n.at >= beats) ?? []))
}

// The attacks of one bar, START:LENGTH@VELOCITY, where the length may be left out.
function attack(token: string, velocity: number, length: number) {
  const read = withVelocity(token, velocity)
  const [start, duration, ...extra] = read.fields
  const step = decimal(start)
  const steps = duration === undefined ? length : decimal(duration)
  if (extra.length || !(step < 16) || !(steps > 0)) throw new Error("Invalid attack · " + short(token))
  return { at: step / 4, length: steps, velocity: read.velocity }
}
// A pattern of up to eight bars may outlast a short loop.
const longest = (count: number) => Math.max(8, count)

export function readLane(tokens: string[], count: number, hit: number): Note[] {
  const { bars, numbered } = readBars(tokens, longest(count), (token) => {
    const { at, length, velocity } = attack(token, hitVelocity(hit), hitLength(hit) * 4)
    return [{ at, pitch: hit, length: length / 4, velocity }]
  })
  if (!numbered) complete(bars)
  if (bars.some((bar) => new Set(bar.map((n) => n.at)).size < bar.length))
    throw new Error("Two hits on the same step")
  const notes: Note[] = []
  for (let i = 0; i < count; i++)
    for (const n of (numbered ? bars[i] : bars[i % bars.length]) ?? [])
      notes.push({ ...n, at: n.at + i * 4, length: Math.min(n.length, count * 4) })
  return notes
}

// The strokes of a keyboard or a guitar. The duration and velocity belong to a
// gesture, so later key and chord changes revoice it intact.
const strokeLength = 0.24
export function readPattern(tokens: string[], count: number): PianoPattern {
  const { bars, numbered } = readBars(tokens, longest(count), (token) => {
    const { at, length, velocity } = attack(token, 0.8, 2)
    if (length > 16) throw new Error("Invalid attack · " + short(token))
    return [{ at, length: Math.min(length, 16 - at * 4) * strokeLength, velocity }]
  })
  if (!numbered) complete(bars)
  const strokes = bars.flatMap((bar, i) => bar.map((s) => ({ ...s, at: 4 * i + s.at })))
  if (!strokes.length) throw new Error("There are no attacks")
  if (strokes.length > maxStrokes) throw new Error(`A rhythm can hold up to ${maxStrokes} attacks`)
  for (const [i, stroke] of strokes.entries()) {
    const next = strokes[i + 1]
    if (!next) break
    if (next.at <= stroke.at) throw new Error("The attacks of a bar must be in order")
    stroke.length = Math.min(stroke.length, (next.at - stroke.at) * 0.97)
  }
  return { period: 4 * (numbered ? Math.max(count, bars.length) : bars.length), strokes }
}

const text = (n: number) => String(round(n))
const accent = (velocity: number, normal?: number) =>
  velocity === normal ? "" : "@" + Math.max(1, Math.round(velocity * 127))

// One text for each bar, joined in the shortest form that reads back the same.
function writeBars(texts: string[], count: number) {
  const period = texts.findIndex((_, i) => texts.every((bar, k) => bar === texts[k % (i + 1)])) + 1
  const phrase = texts.slice(0, period)
  const plain = phrase.every(Boolean) ? phrase.join(" | ") : ""
  if (plain && period < texts.length) return plain
  const parts: string[] = []
  for (let i = 0; i < count; i++) {
    if (!texts[i]) continue
    let from = 0
    let size = 0
    for (let k = 0; k < i; k++) {
      let same = 0
      while (i + same < count && texts[i + same] === texts[k + same]) same++
      if (same > size) [from, size] = [k, same]
    }
    const range = (first: number, last: number) => first + 1 + (last > first ? "-" + (last + 1) : "")
    const copy = range(i, i + size - 1) + "=" + range(from, Math.min(from + size, i) - 1)
    if (size && copy.length < texts.slice(i, i + size).join("").length) {
      parts.push(copy)
      i += size - 1
    } else parts.push(i + 1 + "| " + texts[i])
  }
  const numbered = parts.join(" ")
  return plain && plain.length <= numbered.length ? plain : numbered
}

function byBar<T extends { at: number }>(items: T[], count: number) {
  const bars = Array.from({ length: count }, (): T[] => [])
  for (const item of items) bars[Math.floor(item.at / 4)]?.push(item)
  return bars
}

export function writeNotes(notes: Note[], count: number) {
  const texts = byBar(inOrder([...notes]), count).map((bar, i) => {
    const chords = new Map<string, number[]>()
    for (const n of bar) {
      const start = text((n.at - i * 4) * 4)
      const rest = ":" + text(Math.max(0.001, n.length * 4)) + accent(n.velocity, 0.84)
      const key = start + " " + rest
      chords.set(key, [...(chords.get(key) ?? []), n.pitch])
    }
    return [...chords].map(([key, pitches]) => key.replace(" ", ":" + pitches.join("+"))).join(" ")
  })
  return writeBars(texts, count)
}

export function writeLane(notes: Note[], count: number, hit: number) {
  const texts = byBar(inOrder(notes.filter((n) => n.pitch === hit)), count).map((bar, i) => {
    const hits = new Map<string, string>()
    for (const n of bar) {
      const length = text(n.length * 4)
      const own = length === text(hitLength(hit) * 4) ? "" : ":" + length
      const start = text(Math.min(15.999, (n.at - i * 4) * 4))
      hits.set(start, start + own + accent(n.velocity, hitVelocity(hit)))
    }
    return [...hits.values()].join(" ")
  })
  return texts.some(Boolean) ? writeBars(texts, count) : ""
}

export function writePattern({ period, strokes }: PianoPattern, count: number) {
  const own = byBar(strokes, period / 4).map((bar, i) =>
    bar
      .map((stroke) => {
        // The written length, before the next attack cut it short.
        const next = strokes[strokes.indexOf(stroke) + 1]
        const whole = Math.max(1, Math.round(stroke.length / strokeLength))
        const cut = Math.min(whole * strokeLength, next ? (next.at - stroke.at) * 0.97 : Infinity)
        const length = Math.abs(cut - stroke.length) < 1e-6 ? whole : stroke.length / strokeLength
        const start = Math.min(15.999, (stroke.at - i * 4) * 4)
        return text(start) + ":" + text(length) + accent(stroke.velocity)
      })
      .join(" "),
  )
  const bars = Math.max(count, own.length)
  return writeBars(
    Array.from({ length: bars }, (_, i) => own[i % own.length]),
    count,
  )
}
