import {
  isExtra,
  isFree,
  roleOf,
  trackIds,
  tracks,
  type Role,
  type Song,
  type TrackId,
} from "../music/session.ts"
import { mod } from "../music/theory.ts"

// The strip of the wall where a track runs. Angles are in radians, from the
// right of the frame and counterclockwise.
export type Lane = {
  id: TrackId
  role: Role
  color: number
  angle: number
  half: number
  // 1 or -1, so that a higher note is higher at the sides of the tunnel, and
  // more to the right above and below.
  up: number
}

// Where the first track of each role would like to be, and how much of the
// circle it takes when there is room, in degrees.
const homes: Record<Role, [angle: number, width: number]> = {
  piano: [16, 40],
  lead: [90, 40],
  vocal: [127, 28],
  arp: [156, 34],
  percussion: [186, 24],
  drums: [224, 48],
  bass: [270, 40],
  harmony: [324, 44],
}
const gap = 4

// A track that nobody has used has no lane. One that is only silent keeps it.
const present = (song: Song, id: TrackId) =>
  song.tracks[id].enabled || isExtra(id) || (id !== "vocal" && !isFree(song, id as Role))

// The lanes stay the same until a track comes or goes. A take is recorded in
// the lane of its track, which may have been empty until then.
let last: { tracks?: Song["tracks"]; target?: TrackId; key: string; lanes: Lane[] } = { key: "", lanes: [] }
export function lanesOf(song: Song, target?: TrackId) {
  if (last.tracks === song.tracks && last.target === target) return last.lanes
  const ids = trackIds(song).filter((id) => id === target || present(song, id))
  const key = ids.join()
  last = { tracks: song.tracks, target, key, lanes: key === last.key ? last.lanes : arrange(ids) }
  return last.lanes
}

// Everybody as close to home as the others allow.
function arrange(ids: TrackId[]): Lane[] {
  const places = ids
    .map((id) => {
      const [home, width] = homes[roleOf(id)]
      return { id, width, at: home + copyOf(id) * 0.01 }
    })
    .sort((a, b) => a.at - b.at)
  const total = places.reduce((sum, { width }) => sum + width + gap, 0)
  const scale = Math.min(1, 360 / total)
  for (let pass = 0, moved = 1; pass < 600 && moved > 0 && places.length > 1; pass++) {
    moved = 0
    for (let i = 0; i < places.length; i++) {
      const a = places[i]
      const b = places[(i + 1) % places.length]
      const free = b.at - a.at + (i + 1 === places.length ? 360 : 0)
      const missing = ((a.width + b.width) / 2 + gap) * scale - free
      if (missing <= 0.01) continue
      a.at -= missing / 2
      b.at += missing / 2
      moved = missing
    }
  }
  return places.map(({ id, at, width }) => {
    const angle = (at * Math.PI) / 180
    const [x, y] = [Math.cos(angle), Math.sin(angle)]
    return {
      id,
      role: roleOf(id),
      color: colorOf(id),
      angle,
      half: (width * scale * Math.PI) / 360,
      up: Math.abs(x) >= Math.abs(y) * 0.95 ? Math.sign(x) : -Math.sign(y),
    }
  })
}

// 0 for the first track of a role, 1 for lead2, 2 for lead3…
export const copyOf = (id: TrackId) => Math.max(0, Number(/\d*$/.exec(id)![0]) - 1)

const colorOf = (id: TrackId) => tint(parseInt(tracks[roleOf(id)].color.slice(1), 16), copyOf(id))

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
