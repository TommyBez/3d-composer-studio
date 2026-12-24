import { roleOf, trackIds, type Role, type Song, type TrackId } from "../music/session.ts"
import { mod } from "../music/theory.ts"

// Where a track runs, seen from the first one of its role. `x` and `y` move it
// along the walls of the tunnel. When the walls are full `out` pushes it to an
// outer ring, always behind the lanes in front of it, and `back` delays it so
// that its notes still cross the edge of the frame on the beat.
export type Lane = {
  id: TrackId
  role: Role
  copy: number
  x: number
  y: number
  turn: number
  // How much of the width of the first lane is left to follow the pitch.
  span: number
  out: number
  back: number
  // Many players would flood the frame with light: those added glow less.
  glow: number
}
type Slot = [x: number, y: number, turn: number, span?: number]
const first: Slot = [0, 0, 0]
const slots: Partial<Record<Role, Slot[]>> = {
  harmony: [first, [0.08, -1.62, 0.6], [-0.5, -4.15, 1.28]],
  piano: [first, [0.25, -3.35, 0.95]],
  bass: [first, [3.3, 0.05, 0.1, 0.42]],
  arp: [first, [0.55, 1.2, -0.3]],
  percussion: [first, [-0.15, 0.72, 0]],
  lead: [first, [3.3, -0.16, 0, 0.4]],
  drums: [first, [0.55, -1.72, 0]],
}
// Distance at which each role leaves the frame.
const edge: Record<Role, number> = {
  harmony: 5.5,
  bass: 5.9,
  piano: 5.1,
  arp: 4.6,
  percussion: 5,
  lead: 6.3,
  drums: 5.1,
  vocal: 6.2,
}
const rings = 12

// The songs are edited by copy: the lanes last as long as the list of tracks.
const lanes = new WeakMap<TrackId[], Lane[]>()
export function lanesOf(song: Song) {
  const ids = trackIds(song)
  let list = lanes.get(ids)
  if (!list) {
    list = ids.map((id) => {
      const role = roleOf(id)
      const copy = copyOf(id)
      const places = slots[role] ?? [first]
      const [x, y, turn, span = 1] = places[copy % places.length]
      const ring = Math.floor(copy / places.length)
      const out = ring ? 1.2 + 0.17 * ((ring - 1) % rings) : 1
      return {
        id,
        role,
        copy,
        x,
        y,
        turn,
        span,
        out,
        back: (out - 1) * edge[role],
        glow: 1 / (1 + 0.5 * copy),
      }
    })
    lanes.set(ids, list)
  }
  return list
}

// 0 for the first track of a role, 1 for lead2, 2 for lead3…
export const copyOf = (id: TrackId) => Math.max(0, Number(/\d*$/.exec(id)![0]) - 1)

// Tracks of the same role share a family of colours. The first keeps the
// original, the others turn its hue a little to one side and to the other.
const tints = new Map<number, number>()
export function tint(color: number, copy: number) {
  if (!copy) return color
  const key = color * 128 + copy
  let result = tints.get(key)
  if (result === undefined) {
    const turn = (copy % 2 ? 1 : -1) * (0.36 + 0.21 * mod(copy - 1, 4))
    const light = 1 - 0.09 * mod(copy, 3)
    const [r, g, b] = [color >> 16, (color >> 8) & 255, color & 255]
    const cos = Math.cos(turn)
    const side = Math.sin(turn) / Math.sqrt(3)
    const grey = ((r + g + b) / 3) * (1 - cos)
    const channel = (own: number, next: number, last: number) =>
      Math.min(255, Math.max(0, Math.round((own * cos + grey + (last - next) * side) * light)))
    result = channel(r, g, b) * 65536 + channel(g, b, r) * 256 + channel(b, r, g)
    tints.set(key, result)
  }
  return result
}
