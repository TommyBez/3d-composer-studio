import type { Instrument } from "./session.ts"
import { inRegister, mod, type Chord } from "./theory.ts"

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
) {
  const high = instrument === "synth" && part === "harmony"
  const center = high
    ? 74
    : instrument === "house"
      ? 66.8
      : part === "piano"
        ? 64.5
        : instrument === "organ"
          ? 60.2
          : 61
  const open = instrument === "rhodes" || instrument === "strings" || instrument === "pad"
  const key = [center, open, bass, ...chords.map((c) => c.name)].join()
  let voicing = known.get(key)
  if (!voicing) {
    if (known.size >= 64) known.clear()
    known.set(key, (voicing = search(chords.map((c) => candidates(c, center, open, bass)))))
  }
  return voicing
}

// Choose the whole sequence of inversions including the seam of the loop.
// Judging pairs greedily can leave a jarring leap from bar four back to one.
function search(hands: Hand[][]) {
  let best = Infinity,
    answer: number[][] = []
  for (const start of hands[0]) {
    let paths = [{ cost: start.cost, path: [start] }]
    for (const bar of hands.slice(1)) {
      paths = bar.map((hand) => {
        let winner = paths[0],
          lowest = Infinity
        for (const candidate of paths) {
          const cost = candidate.cost + travel(candidate.path.at(-1)!, hand)
          if (cost < lowest) {
            lowest = cost
            winner = candidate
          }
        }
        return { cost: lowest + hand.cost, path: [...winner.path, hand] }
      })
    }
    for (const { path, cost } of paths) {
      const total = cost + travel(path.at(-1)!, start)
      if (total < best) {
        best = total
        answer = path.map((hand) => hand.pitches)
      }
    }
  }
  return answer
}

// Resolve a requested seventh on a plain triad from the surrounding
// progression. An explicit seventh in the chord always wins.
export function figurePitches(chord: Chord, chords: Chord[]) {
  const seventh = chord.tones.find((x) => x === 10 || x === 11 || (x === 9 && chord.quality === "dim7"))
  const hasFlat = chords.some((other) => other.tones.some((p) => mod(p + other.root - chord.root, 12) === 10))
  return [0, chord.tones[1], chord.tones[2], seventh ?? (hasFlat || chord.tones[1] === 3 ? 10 : 11)]
}
