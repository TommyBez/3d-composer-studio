import { entry, synthSounds } from "../music/catalog.ts"
import type { Score } from "../music/score.ts"
import {
  audible,
  isPitched,
  loopBeats,
  secondsPerBeat,
  type LivePart,
  type Note,
  type Project,
  type Role,
  type Take,
} from "../music/session.ts"
import { clamp } from "../music/theory.ts"
import { lanesOf, type Lane } from "./lanes.ts"
import { cameraAt, focusOf, glowing, horizon, past, perBeat, radius, ring, viewed } from "./stage.ts"

// Every note is a slab lying on the wall of the tunnel, or a few in a row when
// its pitch or its level bends. One row for each: where it starts and how long
// it is, in beats; the angle of its two ends; half of their widths, how much it
// rises from the wall, and its corners; when the note it belongs to starts and
// ends, how strong it is, and its colour.
// The last to come are first, so that what is nearer is drawn over the rest.
export const columns = 12
export type Field = {
  rows: Float32Array
  count: number
  // The lane of each row, plus the mark of a kick.
  owner: Uint8Array
  lanes: Lane[]
  loop: number
  // The longest slab, and the longest time between its start and the last sound.
  length: number
  tail: number
}
const kick = 128

// The corners: from 0, square, to just less than 1, round. A whole number is
// added for an end that goes on into the next slab.
const joinedNear = 1
const joinedFar = 2

type Look = { half: number; rise: number; round: number }
const looks: Record<Role, Look> = {
  harmony: { half: 0.23, rise: 0.26, round: 0.3 },
  bass: { half: 0.4, rise: 0.4, round: 0.25 },
  piano: { half: 0.22, rise: 0.28, round: 0.3 },
  arp: { half: 0.19, rise: 0.26, round: 0.8 },
  lead: { half: 0.3, rise: 0.36, round: 0.35 },
  percussion: { half: 0.22, rise: 0.3, round: 0.95 },
  drums: { half: 0.38, rise: 0.26, round: 0.5 },
  vocal: { half: 0.46, rise: 0.22, round: 0.4 },
}

// The pieces of a kit from the bottom to the top of its lane, as in a
// drummer's score.
type Piece = [at: number, half: number, rise: number, length: number]
const kit: Record<number, Piece> = {
  36: [-0.66, 0.5, 0.36, 0.24],
  37: [0, 0.22, 0.2, 0.11],
  38: [0, 0.38, 0.28, 0.18],
  39: [0.05, 0.34, 0.2, 0.15],
  41: [-0.24, 0.36, 0.3, 0.18],
  45: [-0.08, 0.32, 0.28, 0.17],
  48: [0.1, 0.28, 0.26, 0.16],
  56: [0.32, 0.17, 0.24, 0.13],
  44: [0.56, 0.15, 0.13, 0.09],
  42: [0.56, 0.2, 0.15, 0.11],
  46: [0.56, 0.24, 0.15, 0.3],
  53: [0.86, 0.16, 0.18, 0.12],
  51: [0.86, 0.24, 0.13, 0.16],
  49: [0.86, 0.32, 0.14, 0.45],
}
// Those of a percussion are spread over it, the main one below.
const strokes: Record<number, Piece> = {}
for (const sound of synthSounds)
  entry(sound).hits?.forEach((pitch, i, { length }) => {
    const { half, rise } = looks.percussion
    strokes[pitch] = [length > 1 ? (i / (length - 1)) * 1.3 - 0.65 : 0, half, rise, 0.13]
  })

// How loud a take is, six times for each beat.
const contours = new WeakMap<Take, Float32Array>()
function contourOf(take: Take) {
  const cached = contours.get(take)
  if (cached) return cached
  const { samples } = take
  const levels = new Float32Array(take.beats * 6)
  const step = samples.length / levels.length
  for (let i = 0; i < levels.length; i++) {
    const end = Math.floor((i + 1) * step)
    let energy = 0
    for (let s = Math.floor(i * step); s < end; s += 4) energy += samples[s] * samples[s]
    levels[i] = Math.min(1, Math.sqrt((4 * energy) / step) * 3.1)
  }
  contours.set(take, levels)
  return levels
}

// The slabs of a song while they are collected, in any order.
let rows = new Float32Array(columns * 1024)
let owner = new Uint8Array(1024)
let keys = new Float64Array(1024)
let count = 0

function add(
  mark: number,
  at: number,
  length: number,
  near: number,
  far: number,
  halfNear: number,
  halfFar: number,
  rise: number,
  corners: number,
  start: number,
  end: number,
  strength: number,
  color: number,
) {
  if (count === keys.length) {
    const wider = <T extends Float32Array | Float64Array | Uint8Array>(from: T, into: T) => {
      into.set(from as never)
      return into
    }
    rows = wider(rows, new Float32Array(rows.length * 2))
    owner = wider(owner, new Uint8Array(owner.length * 2))
    keys = wider(keys, new Float64Array(keys.length * 2))
  }
  const row = count * columns
  rows[row] = at
  rows[row + 1] = length
  rows[row + 2] = near
  rows[row + 3] = far
  rows[row + 4] = halfNear
  rows[row + 5] = halfFar
  rows[row + 6] = rise
  rows[row + 7] = corners
  rows[row + 8] = start
  rows[row + 9] = end
  rows[row + 10] = strength
  rows[row + 11] = color
  owner[count] = mark
  // Time first, then the order in which they came.
  keys[count] = Math.round(at * 4096) * 65536 + count
  count++
}

function finish(lanes: Lane[], loop: number): Field {
  const order = keys.subarray(0, count).sort()
  const field: Field = {
    rows: new Float32Array(count * columns),
    owner: new Uint8Array(count),
    count,
    lanes,
    loop,
    length: 0,
    tail: 0,
  }
  for (let i = 0; i < count; i++) {
    const from = order[count - 1 - i] % 65536
    const row = from * columns
    field.rows.set(rows.subarray(row, row + columns), i * columns)
    field.owner[i] = owner[from]
    field.length = Math.max(field.length, rows[row + 1])
    field.tail = Math.max(field.tail, rows[row + 1], rows[row + 9] - rows[row])
  }
  return field
}

function place(lane: Lane, index: number, notes: Note[]) {
  const { id, role, angle, half, up, color } = lane
  const look = looks[role]
  const pitched = isPitched(id)
  let low = Infinity
  let high = -Infinity
  if (pitched)
    for (const { pitch } of notes) {
      low = Math.min(low, pitch)
      high = Math.max(high, pitch)
    }
  // Notes that are close to each other stay close: a lane is at least an octave.
  const span = Math.max(12, high - low)
  const middle = (low + high) / 2
  // Two notes a tone apart touch each other. The highest and the lowest stay
  // within the lane.
  const width = clamp((half * radius * 2) / (span + 2), 0.075, look.half)
  const room = Math.max(0, half - width / radius)
  const across = (pitch: number) => angle + up * clamp((pitch - middle) / (span / 2), -1, 1) * room
  for (const n of notes) {
    const strength = 0.45 + 0.55 * n.velocity
    const end = n.at + n.length
    if (role === "vocal") {
      const size = look.half * Math.min(1, half / 0.22) * (0.1 + 0.9 * n.velocity)
      add(index, n.at, n.length, angle, angle, size, size, look.rise, look.round, n.at, end, strength, color)
    } else if (!pitched) {
      const [at, size, rise, length] = (role === "drums" ? kit[n.pitch] : strokes[n.pitch]) ?? kit[38]
      const accent = 0.72 + 0.28 * n.velocity
      const wide = size * accent * Math.min(1, half / (role === "drums" ? 0.42 : 0.2))
      const where = angle + up * at * Math.max(0, half - wide / radius)
      const mark = role === "drums" && n.pitch === 36 ? index + kick : index
      add(
        mark,
        n.at,
        length,
        where,
        where,
        wide,
        wide,
        rise * accent,
        look.round,
        n.at,
        n.at,
        strength,
        color,
      )
    } else if (n.expression?.some(([cents]) => Math.abs(cents) > 25)) {
      bend(index, n, across, width, look, strength, color)
    } else {
      // Repeated notes are told apart by the space between them.
      const length = Math.max(0.1, n.length - 0.045)
      const where = across(n.pitch)
      add(index, n.at, length, where, where, width, width, look.rise, look.round, n.at, end, strength, color)
    }
  }
}

// The portamento and the vibrato of a sung note bend its slab by as much as
// they bend its pitch.
function bend(
  index: number,
  n: Note,
  across: (pitch: number) => number,
  width: number,
  { rise, round }: Look,
  strength: number,
  color: number,
) {
  const points = n.expression!
  const parts = clamp(Math.ceil(n.length * 6), 2, points.length - 1)
  const step = n.length / parts
  const at = (part: number) => {
    const position = (part / parts) * (points.length - 1)
    const point = Math.min(points.length - 2, Math.floor(position))
    const cents = points[point][0]
    return across(n.pitch + (cents + (points[point + 1][0] - cents) * (position - point)) * 0.01)
  }
  for (let i = 0; i < parts; i++) {
    const corners = round + (i ? joinedNear : 0) + (i < parts - 1 ? joinedFar : 0)
    const [start, end] = [n.at, n.at + n.length]
    add(
      index,
      start + i * step,
      step,
      at(i),
      at(i + 1),
      width,
      width,
      rise,
      corners,
      start,
      end,
      strength,
      color,
    )
  }
}

const quiet = 0.016
function sing({ angle, half, color }: Lane, index: number, take: Take, loop: number) {
  const levels = contourOf(take)
  const { rise, round, half: widest } = looks.vocal
  const size = (level: number) => widest * Math.min(1, half / 0.22) * (0.1 + 0.9 * level)
  for (let i = 0; i < loop * 6; i++) {
    const level = levels[i % levels.length]
    if (level < quiet) continue
    const before = levels[(i + levels.length - 1) % levels.length]
    const next = levels[(i + 1) % levels.length]
    const corners = round + (before < quiet ? 0 : joinedNear) + (next < quiet ? 0 : joinedFar)
    const start = i / 6
    const end = start + 1 / 6
    const far = size(next < quiet ? level : next)
    add(
      index,
      start,
      1 / 6,
      angle,
      angle,
      size(level),
      far,
      rise,
      corners,
      start,
      end,
      0.45 + 0.55 * level,
      color,
    )
  }
}

// Keeps the field of a song until one of its notes changes: moving a fader or
// renaming a track is not a reason to build it again.
const none: Note[] = []
export function fieldKeeper() {
  let field: Field | undefined
  const seen: unknown[] = []
  function same(index: number, value: unknown) {
    if (seen[index] === value) return true
    seen[index] = value
    return false
  }
  return ({ song, take }: Project, score: Score, preview?: LivePart): Field => {
    const lanes = lanesOf(song, preview?.target)
    const loop = loopBeats(song)
    const voice = take && preview?.target !== "vocal" && audible(song, "vocal") ? take : undefined
    let kept = same(0, lanes)
    kept = same(1, loop) && kept
    kept = same(2, voice) && kept
    // The notes of a take grow in place while it is sung.
    const sung = preview?.notes.at(-1)
    kept = same(3, preview?.notes.length) && kept
    kept = same(4, sung?.velocity) && kept
    kept = same(5, sung?.length) && kept
    for (let i = 0; i < lanes.length; i++) {
      const { id } = lanes[i]
      kept = same(6 + i, (id === preview?.target ? preview.notes : score[id]) ?? none) && kept
    }
    if (field && kept) return field
    count = 0
    lanes.forEach((lane, i) => {
      if (lane.id === "vocal" && voice) sing(lane, i, voice, loop)
      else place(lane, i, seen[6 + i] as Note[])
    })
    return (field = finish(lanes, loop))
  }
}

// How many rows, from the first, start after this beat of their lap.
export function startingAfter({ rows, count }: Field, beat: number) {
  let low = 0
  let high = count
  while (low < high) {
    const middle = (low + high) >> 1
    if (rows[middle * columns] > beat) low = middle + 1
    else high = middle
  }
  return low
}

// How much each lane is sounding, and in the last place the kick.
export const kickLevel = 32
export function levelsAt(field: Field, beat: number, seconds: number, laps: number, out: Float32Array) {
  out.fill(0)
  const { rows, owner, loop, tail } = field
  // After a second there is nothing left of a note.
  const from = beat - tail - 1 / seconds
  for (let lap = Math.floor(from / loop); lap * loop <= beat; lap++) {
    if (lap < 0 && laps < Infinity) continue
    if (lap >= laps) break
    const end = startingAfter(field, from - lap * loop)
    for (let i = startingAfter(field, beat - lap * loop); i < end; i++) {
      const row = i * columns
      const start = rows[row + 8]
      const level = glowing((beat - lap * loop - start) * seconds, (rows[row + 9] - start) * seconds)
      const lane = owner[i] & 127
      out[lane] = Math.max(out[lane], level * rows[row + 10])
      if (owner[i] >= kick) out[kickLevel] = Math.max(out[kickLevel], level * rows[row + 10])
    }
  }
}

// One slab as it appears in a frame of this shape. The corners go around the
// front, then around the top: x and y, from the middle, in half heights. The
// spot is where its light comes from while it sounds.
export type Slab = {
  front: Float32Array
  top: Float32Array
  spot: Float32Array
  color: number
  heat: number
  light: number
}
const slab: Slab = {
  front: new Float32Array(8),
  top: new Float32Array(8),
  spot: new Float32Array(2),
  color: 0,
  heat: 0,
  light: 0,
}
const camera = new Float32Array(2)
export const fieldOf = fieldKeeper()

// Visits what can be seen at an instant, from the farthest to the nearest. It
// does for those without WebGL what the shaders do.
export function drawField(
  project: Project,
  score: Score,
  beat: number,
  aspect: number,
  visit: (slab: Slab, role: Role) => void,
  preview?: LivePart,
  laps = Infinity,
  still = false,
) {
  const field = fieldOf(project, score, preview)
  const { rows, owner, lanes, loop, length } = field
  const seconds = secondsPerBeat(project.song)
  const focus = focusOf(aspect)
  const view = viewed(beat, still)
  cameraAt(still ? 0 : beat, loop, camera)
  const corner = (
    out: Float32Array,
    at: number,
    angle: number,
    height: number,
    across: number,
    z: number,
  ) => {
    const [x, y] = [Math.cos(angle), Math.sin(angle)]
    const shift = 1 / ring - 1 / z
    out[at] = ((x * height - y * across) / z + camera[0] * shift) * focus
    out[at + 1] = ((y * height + x * across) / z + camera[1] * shift) * focus
  }
  for (
    let lap = Math.floor((view + horizon) / loop);
    lap >= Math.floor((view - past - length) / loop);
    lap--
  ) {
    if (laps < Infinity && (lap < 0 || lap >= laps)) continue
    const end = startingAfter(field, view - past - length - lap * loop)
    for (let i = startingAfter(field, view + horizon - lap * loop); i < end; i++) {
      const row = i * columns
      const start = rows[row] + lap * loop - view
      const near = ring + Math.max(-past, start) * perBeat
      const far = ring + Math.min(horizon, start + rows[row + 1]) * perBeat
      if (far <= near) continue
      const [a, b] = [rows[row + 2], rows[row + 3]]
      const [w, v] = [rows[row + 4], rows[row + 5]]
      const height = radius - rows[row + 6]
      corner(slab.front, 0, a, radius, -w, near)
      corner(slab.front, 2, a, radius, w, near)
      corner(slab.front, 4, a, height, w, near)
      corner(slab.front, 6, a, height, -w, near)
      corner(slab.top, 0, a, height, -w, near)
      corner(slab.top, 2, a, height, w, near)
      corner(slab.top, 4, b, height, v, far)
      corner(slab.top, 6, b, height, -v, far)
      const along = clamp((ring + (beat - view) * perBeat - near) / (far - near), 0, 1)
      corner(slab.spot, 0, a + (b - a) * along, height, 0, near + (far - near) * along)
      const since = beat - lap * loop - rows[row + 8]
      slab.color = rows[row + 11]
      slab.heat = glowing(since * seconds, (rows[row + 9] - rows[row + 8]) * seconds) * rows[row + 10]
      // As much as where it is nearest to the ring.
      const ahead = Math.max(near - ring, Math.min(0, far - ring))
      slab.light = ahead < 0 ? (1 + ahead / (past * perBeat)) ** 2 : Math.exp(-ahead * 0.05)
      visit(slab, lanes[owner[i] & 127].role)
    }
  }
}
