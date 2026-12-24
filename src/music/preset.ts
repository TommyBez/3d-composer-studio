import type { Beat, Groove, Lane } from "./styles.ts"
import { entry, type SynthSound } from "./catalog.ts"
import { scaleFor } from "./phrase.ts"
import { degree, figurePitches } from "./voicing.ts"
import { isSustained, rangeOf, type Player } from "./technique.ts"
import { clamp, inRegister, mod, voiceChord, type Chord } from "./theory.ts"

// The reader of the patterns of a style. The grammar is in styles.ts.
const bars = (pattern: string, i: number) => pattern.slice((i * 16) % pattern.length).slice(0, 16)

// Twelve variations from a few patterns: each one alone, then with the next
// one as an answer in more and more unusual places of four bars.
const answers = ["", "1 3", "2 3", "3", "1", "2"]
function choose<T>(list: T[], variant: number, bar: number): T {
  const round = Math.floor(variant / list.length) % answers.length
  const answer = answers[round].includes(String(bar % 4)) ? 1 : 0
  return list[(variant + answer) % list.length]
}

const sounds = /[^.-]/
interface Stroke {
  // Position and length in sixteenths, from the beginning of the song.
  tick: number
  count: number
  char: string
  // The bar whose chord it plays.
  bar: number
}

// The strokes of a whole song. What rings over a bar line belongs to the next
// chord if it was pushed ahead, or is struck again when the chord changes.
function strokes(patterns: string[], variant: number, chords: Chord[]): Stroke[] {
  let grid = chords.map((_, i) => bars(choose(patterns, variant, i), i)).join("")
  // A loop too short to reach the bar where a pattern begins would be silent.
  if (!sounds.test(grid))
    grid = patterns
      .join("")
      .match(/.{16}/g)!
      .find((bar) => sounds.test(bar))!
  const result: Stroke[] = []
  // A stroke anticipates only if its own pattern rings over the bar line. After
  // it, a variation may continue with the middle of another pattern's long note.
  const rings = (bar: number) => bars(choose(patterns, variant, bar - 1), bar)[0] === "-"
  // A note held through the end of the loop is struck again at its beginning.
  const wraps = grid[0] === "-" && !grid.endsWith(".")
  let char = grid.replace(/-+$/, "").at(-1)!
  for (let tick = 0; tick < grid.length; tick++) {
    const bar = Math.floor(tick / 16)
    const last = result.at(-1)
    if (grid[tick] === ".") continue
    if (grid[tick] !== "-") {
      char = grid[tick]
      result.push({ tick, count: 1, char, bar })
    } else if (last && last.tick + last.count === tick) {
      if (tick % 16 === 0 && last.tick >= tick - 4 && rings(bar)) last.bar = bar
      if (chords[last.bar].name === chords[bar].name) last.count++
      else result.push({ tick, count: 1, char, bar })
    } else if (tick === 0 && wraps) result.push({ tick, count: 1, char, bar })
  }
  const last = result.at(-1)
  if (wraps && last && last.tick >= grid.length - 4 && rings(chords.length)) last.bar = 0
  return result
}

const lanes: Record<Lane, [pitch: number, length: number, level: number]> = {
  kick: [36, 1.8, 1],
  snare: [38, 1.5, 0.97],
  rim: [37, 1, 0.8],
  clap: [39, 1.5, 0.9],
  hat: [42, 0.65, 0.78],
  pedal: [44, 0.65, 0.62],
  open: [46, 1.8, 0.7],
  ride: [51, 2, 0.72],
  bell: [53, 2, 0.74],
  crash: [49, 6, 0.7],
  tom: [41, 2, 0.92],
  mid: [45, 2, 0.88],
  high: [48, 1.8, 0.86],
  cowbell: [56, 1, 0.66],
}
const accents: Record<string, number> = { X: 0.98, x: 0.78, o: 0.34 }
// The hand falls a little lighter between the beats.
const pulse = (tick: number) => (tick % 4 === 0 ? 1 : tick % 2 === 0 ? 0.95 : 0.89)

function drums({ chords, channel, add }: Player, { drums, fill }: Groove) {
  chords.forEach((_, i) => {
    const beat = choose(drums, channel.variant, i)
    // Two bars are too short a loop to be always announcing the next one.
    const written: Beat = fill && chords.length > 2 && i === chords.length - 1 ? { ...beat, ...fill } : beat
    for (const lane of Object.keys(lanes) as Lane[]) {
      const grid = written[lane] && bars(written[lane], i)
      if (!grid) continue
      const [pitch, length, level] = lanes[lane]
      for (const { 0: stroke, index: t } of grid.matchAll(/[Xxo]-*/g))
        add(i * 16 + t, Math.max(length, stroke.length), pitch, accents[stroke[0]] * level * pulse(t))
    }
  })
}

// The degrees of a bass line over a chord, 0 to 8, inside the scale of the song.
function degrees(chord: Chord, chords: Chord[]) {
  const scale = scaleFor(chords)
  const altered = chord.quality === "7alt" || chord.quality === "7#9b13"
  // The extensions written in the chord come before the scale. A flat fifth is
  // not a raised fourth, and an altered dominant has no natural ninth.
  const named = (n: number) => chord.tones.some((t) => t !== 6 && mod(t, 12) === n) || (altered && n === 1)
  const inside = (first: number, second: number) => {
    if (named(first) !== named(second)) return named(first) ? first : second
    const fits = (n: number) =>
      chord.tones.some((t) => mod(t, 12) === n) || scale.has(mod(chord.root + n, 12))
    return fits(first) || !fits(second) ? first : second
  }
  const [root, third, fifth, seventh] = figurePitches(chord, chords)
  return [fifth - 12, root, inside(2, 1), third, inside(5, 6), fifth, inside(9, 8), seventh, 12]
}

function bass({ chords, channel, add }: Player, groove: Groove) {
  // Lines that go below the root start higher, to stay on the four strings.
  const low = groove.bass.some((line) => line.includes("0")) ? 33 : 28
  const scales = chords.map((chord) => degrees(chord, chords))
  let previous = 0
  for (const { tick, count, char, bar } of strokes(groove.bass, channel.variant, chords)) {
    const chord = chords[bar]
    const base = inRegister(chord.bass, low)
    const target = inRegister(chords[(bar + 1) % chords.length].bass, low)
    const root = char === "1" || char === "8" ? base : inRegister(chord.root, base - 5)
    const pitch =
      char === "x"
        ? previous || base
        : char === "<"
          ? target - 1
          : char === ">"
            ? target + 1
            : root + scales[bar][+char]
    if (char === "x") add(tick, 0.4, pitch, 0.36)
    else add(tick, count - (count > 1 ? 0.12 : 0.18), pitch, 0.96 * pulse(tick) ** 2)
    previous = pitch
  }
}

// Bows and voices do not strike: they change with the harmony, or swell.
const held = ["X" + "-".repeat(63), "X-----------x---", "X-------x-------", "X" + "-".repeat(31)]

function comping({ role, chords, hands, channel, add }: Player, groove: Groove) {
  const second = role === "piano"
  const sustained = isSustained(channel.instrument)
  const patterns = sustained ? held : second ? groove.piano : groove.harmony
  // Two groups of bows do not swell together.
  const variant = channel.variant + (sustained && second ? 1 : 0)
  for (const { tick, count, char, bar } of strokes(patterns, variant, chords)) {
    const voices = hands[bar]
    const length = char === "o" ? count * 0.6 : count - (count > 1 ? 0.1 : 0.2)
    voices.forEach((pitch, k) => {
      const weight = k === voices.length - 1 ? 1 : k === 0 ? 0.92 : 0.87
      add(tick, length, pitch, { X: 0.9, x: 0.74, o: 0.4 }[char]! * pulse(tick) * weight)
    })
  }
}

function arp({ chords, channel, add }: Player, groove: Groove, calm: boolean) {
  // Under the melody, in the best octave of the instrument.
  const [low, high] = rangeOf(channel.instrument)
  const register = clamp(Math.round((low + high) / 2) - 4, 55, 71)
  const line = strokes(groove.arp, channel.variant, chords).map((stroke) => ({
    ...stroke,
    pitch: degree(voiceChord(chords[stroke.bar], register), +stroke.char - 1),
  }))
  // One that climbs past the last note moves down whole, to keep its shape.
  const drop = line.some(({ pitch }) => pitch > high) ? 12 : 0
  for (const { tick, count, pitch } of line) {
    const accent = [0.84, 0.49, 0.61, 0.68, 0.72, 0.54, 0.66, 0.5][tick % 8]
    add(tick, count * (calm ? 0.95 : 0.8), pitch - drop, accent)
  }
}

export function playGroove(player: Player, groove: Groove, calm: boolean) {
  if (player.role === "drums") drums(player, groove)
  else if (player.role === "bass") bass(player, groove)
  else if (player.role === "arp") arp(player, groove, calm)
  else comping(player, groove)
}

// Hand percussion, from the tradition of the instrument or from the style. A
// digit is a hit, a letter the same hit played softly. X, x and o are all on
// the main one.
const strikes: Record<string, [hits: number[], level: number]> = {
  1: [[0], 0.84],
  2: [[1], 0.82],
  3: [[2], 0.86],
  4: [[0, 1], 0.86],
  5: [[0, 2], 0.84],
  a: [[0], 0.4],
  b: [[1], 0.38],
  c: [[2], 0.36],
  X: [[0], 0.95],
  x: [[0], 0.68],
  o: [[0], 0.36],
}
export function playHands({ chords, channel, add }: Player, patterns: string[], calm: boolean) {
  const { hits } = entry(channel.instrument as SynthSound)
  chords.forEach((_, i) => {
    const grid = bars(choose(patterns, channel.variant, i), i)
    for (const { 0: stroke, 1: char, index: t } of grid.matchAll(/([^.-])[.-]*/g)) {
      const [chosen, level] = strikes[char]
      // A quiet song has no room for the strokes between the strokes.
      if (calm && level < 0.5 && t % 4) continue
      for (const hit of chosen)
        add(i * 16 + t, Math.min(stroke.length, 4) * 0.9, hits![hit % hits!.length], level * pulse(t))
    }
  })
}
