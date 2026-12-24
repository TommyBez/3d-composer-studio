import type { Instrument } from "./session.ts"
import { isSustained, rangeOf } from "./technique.ts"
import { clamp, inRegister, mod, type Chord } from "./theory.ts"

type Hand = { pitches: number[]; cost: number }

// Voice a ninth or a thirteenth around the third and seventh. When the bass
// takes the root, leave room for the extension in the pianist's right hand.
function candidates(chord: Chord, center: number, open: boolean, bass: boolean): Hand[] {
  const dense = chord.tones.length > 4
  const rootless = dense && bass && chord.bass === chord.root
  const tones = chord.tones.filter(
    (n) => !(rootless && n === 0) && !(dense && (!rootless || chord.tones.length > 5) && n === 7),
  )
  const pcs = tones.map((n) => mod(chord.root + n, 12))
  const result: Hand[] = []
  const register = Math.floor(center - 12)
  const add = (pitches: number[], spread: boolean) => {
    if (pitches[0] < register || pitches.at(-1)! > center + 12) return
    let gapCost = 0
    for (let i = 1; i < pitches.length; i++) {
      const gap = pitches[i] - pitches[i - 1]
      if (gap === 1) gapCost += pitches[i] < 61 ? 11 : 3.3
      if (gap === 2 && pitches[i] < 56) gapCost += 2.1
      if (gap > 8) gapCost += 2
    }
    const position = pitches.reduce((x, y) => x + y, 0) / pitches.length
    const base = mod(pitches[0], 12)
    const guide =
      base === mod(chord.root + chord.tones[1], 12) || base === mod(chord.root + chord.tones[3], 12)
    const inversion = rootless ? (guide ? 0 : 8) : base === chord.bass ? 0 : base === chord.root ? 0.24 : 0.56
    const shape = spread === open ? 0 : 1.55
    const cost = (position - center) ** 2 * 0.38 + gapCost + inversion + shape
    result.push({ pitches, cost })
  }
  for (const pc of pcs) {
    for (let base = inRegister(pc, register); base < center + 4; base += 12) {
      const pitches = pcs.map((x) => inRegister(x, base)).sort((a, b) => a - b)
      add(pitches, false)
      if (pitches.length >= 4) {
        const wide = pitches.slice()
        wide.unshift(wide.splice(-2, 1)[0] - 12)
        add(wide, true)
      }
    }
  }
  return result
}

function travel(from: Hand, to: Hand) {
  function nearest(a: number[], b: number[]) {
    let motion = 0
    for (const pitch of a) {
      const step = Math.min(...b.map((note) => Math.abs(pitch - note)))
      motion += step ** 1.4
    }
    return motion
  }
  const a = from.pitches,
    b = to.pitches
  const top = Math.abs(a.at(-1)! - b.at(-1)!)
  const bass = Math.abs(a[0] - b[0])
  return 0.137 * (nearest(a, b) + nearest(b, a)) + 0.45 * top + 0.22 * bass + Math.max(0, top - 5) ** 2
}

// The search below is by far the slowest step of an arrangement, while a
// session returns to the same few chords. A chord's name spells it completely.
const known = new Map<string, number[][]>()
export function keyboardVoicings(
  chords: Chord[],
  part: "piano" | "harmony",
  instrument: Instrument,
  bass = false,
  // Another player of the same role leaves the register of the first.
  shift = 0,
) {
  const high = instrument === "synth" && part === "harmony"
  const usual = high
    ? 74
    : instrument === "house"
      ? 66.8
      : part === "piano"
        ? 64.5
        : instrument === "organ"
          ? 60.2
          : 61
  const [lowest, highest] = rangeOf(instrument)
  const center = clamp(usual + shift, lowest + 12, highest - 12)
  const open = instrument === "rhodes" || isSustained(instrument)
  const key = [center, open, bass, ...chords.map((c) => c.name)].join()
  let voicing = known.get(key)
  if (!voicing) {
    if (known.size >= 64) known.clear()
    const hands = new Map<string, Hand[]>()
    for (const c of chords) if (!hands.has(c.name)) hands.set(c.name, candidates(c, center, open, bass))
    known.set(key, (voicing = search(chords.map((c) => hands.get(c.name)!))))
  }
  return voicing
}

// Open strings from the lowest, in standard tuning.
const guitar = [40, 45, 50, 55, 59, 64]
const tunings: Partial<Record<Instrument, number[]>> = {
  nylon: guitar,
  steel: guitar,
  twelve: guitar,
  clean: guitar,
  // Funk chops stay on the thin strings.
  muted: guitar.slice(2),
  banjo: [50, 55, 59, 62],
  mandolin: [55, 62, 69, 76],
  ukulele: [60, 64, 67, 69],
}

// The shape a hand can hold within four frets, from the given position up.
function grip(chord: Chord, strings: number[], position: number) {
  const { root, bass, tones } = chord
  const pcs = tones.map((n) => mod(root + n, 12))
  // What names the chord comes first, the fifth is the first to go.
  const wanted = [bass, pcs[1], ...pcs.slice(3), root, pcs[2]]
  let best = Infinity,
    shape: number[] = []
  for (let fret = position; fret < position + 6; fret++)
    for (let skipped = 0; skipped <= strings.length - 3; skipped++) {
      const pitches: number[] = []
      const missing = new Set(wanted)
      for (const string of strings.slice(skipped)) {
        // Only a whole guitar has strings low enough for the bass of the chord.
        const lowest = !pitches.length && strings === guitar
        const reach = [0, 1, 2, 3].map((n) => string + fret + n).filter((n) => n > (pitches.at(-1) ?? 0))
        const usable = reach.filter((n) => (lowest ? n % 12 === bass : pcs.includes(n % 12)))
        const pitch = usable.find((n) => missing.has(n % 12) && n % 12 !== pcs[2]) ?? usable[0]
        if (pitch === undefined) continue
        pitches.push(pitch)
        missing.delete(pitch % 12)
      }
      const rank = [...missing].reduce((sum, pc) => sum + (pc === pcs[2] && pcs.length > 3 ? 1 : 6), 0)
      const cost = rank + (fret - position) * 0.7 + (strings.length - pitches.length) * 0.9
      if (cost < best) {
        best = cost
        shape = pitches
      }
    }
  return shape
}

// The chords of a harmony or piano track under the hands of its player.
export function voicings(
  chords: Chord[],
  part: "piano" | "harmony",
  place: number,
  instrument: Instrument,
  bass: boolean,
) {
  const second = (part === "piano" ? 1 : 0) + place - 1
  // Distortion turns thirds into noise: root, fifth and octave.
  if (instrument === "distortion" || instrument === "crunch")
    return chords.map(({ root, tones }) => {
      const low = inRegister(root, second % 2 ? 45 : 40)
      return [low, low + tones[2], low + 12]
    })
  const strings = tunings[instrument]
  if (strings) return chords.map((chord) => grip(chord, strings, (second * 4) % 7))
  return keyboardVoicings(chords, part, instrument, bass, [0, 7, -6][(place - 1) % 3])
}

// Choose the whole sequence of inversions including the seam of the loop.
// Judging pairs greedily can leave a jarring leap from bar four back to one.
function search(bars: Hand[][]) {
  // A song returns to the same few changes of chord: each is weighed once.
  const weighed = new Map<Hand[], Map<Hand[], number[][]>>()
  function moves(from: Hand[], to: Hand[]) {
    const known = weighed.get(from) ?? new Map<Hand[], number[][]>()
    weighed.set(from, known)
    let costs = known.get(to)
    if (!costs) known.set(to, (costs = to.map((hand) => from.map((last) => travel(last, hand)))))
    return costs
  }
  const [first, last] = [bars[0], bars.at(-1)!]
  let best = Infinity,
    answer: number[][] = []
  for (const [s, start] of first.entries()) {
    let costs = first.map((hand) => (hand === start ? start.cost : Infinity))
    // The best hand before each one, bar by bar.
    const before = bars.slice(1).map((bar, i) => {
      const steps = moves(bars[i], bar)
      const winners: number[] = []
      costs = bar.map((hand, to) => {
        let winner = 0,
          lowest = Infinity
        for (let from = 0; from < costs.length; from++) {
          const cost = costs[from] + steps[to][from]
          if (cost < lowest) {
            lowest = cost
            winner = from
          }
        }
        winners.push(winner)
        return lowest + hand.cost
      })
      return winners
    })
    const home = moves(last, first)[s]
    for (const [end, cost] of costs.entries()) {
      if (cost + home[end] >= best) continue
      best = cost + home[end]
      let at = end
      answer = bars.map(() => [])
      for (let bar = bars.length - 1; bar >= 0; bar--) {
        answer[bar] = bars[bar][at].pitches
        if (bar) at = before[bar - 1][at]
      }
    }
  }
  return answer
}

// Chord tones continue upward across octaves.
export function degree(tones: number[], index: number) {
  return tones[mod(index, tones.length)] + Math.floor(index / tones.length) * 12
}

// Resolve a requested seventh on a plain triad from the surrounding
// progression. An explicit seventh in the chord always wins.
export function figurePitches(chord: Chord, chords: Chord[]) {
  const seventh = chord.tones.find((x) => x === 10 || x === 11 || (x === 9 && chord.quality === "dim7"))
  const hasFlat = chords.some((other) => other.tones.some((p) => mod(p + other.root - chord.root, 12) === 10))
  return [0, chord.tones[1], chord.tones[2], seventh ?? (hasFlat || chord.tones[1] === 3 ? 10 : 11)]
}
