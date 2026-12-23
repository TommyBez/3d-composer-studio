import {
  audible,
  loopBeats,
  type LivePart,
  type Note,
  type Project,
  type Role,
  type Song,
  type Take,
} from "../music/session.ts"
import { entry, synthSounds } from "../music/catalog.ts"
import type { Score } from "../music/score.ts"
import { clamp, mod } from "../music/theory.ts"
import { lanesOf, tint, type Lane } from "./lanes.ts"

export type Shape = "key" | "disc"
export type Place = (
  shape: Shape,
  role: Role,
  x: number,
  y: number,
  distance: number,
  width: number,
  height: number,
  depth: number,
  angle: number,
  color: number,
  shine: number,
  tilt?: number,
) => void

export const zPerBeat = 2.65
export type Trail = (lane: Lane, note: Note, z: number, fit: number, energy: number) => void

// Keep the centreline common to the blocks and the light. The portamento
// and vibrato of a sung note bend the line by the same amount as its pitch.
export function leadPath(n: Note, fraction: number) {
  let pitch = n.pitch
  if (n.expression) {
    const last = n.expression.length - 1
    const pos = clamp(fraction, 0, 1) * last
    const index = Math.min(last - 1, Math.floor(pos))
    const cents = n.expression[index][0]
    pitch += (cents + (n.expression[index + 1][0] - cents) * (pos - index)) * 0.01
  }
  const curve = (n.at + n.length * fraction) * 1.17
  return clamp((pitch - 76) * 0.218, -1.96, 1.96) + 0.48 * Math.sin(curve)
}

const contours = new WeakMap<Take, Float32Array>()
function vocalContour(take: Take) {
  const cached = contours.get(take)
  if (cached) return cached
  const samples = take.samples
  const result = new Float32Array(take.beats * 6)
  const step = samples.length / result.length
  for (let i = 0; i < result.length; i++) {
    const end = Math.floor((i + 1) * step)
    let energy = 0
    for (let s = Math.floor(i * step); s < end; s += 4) energy += samples[s] * samples[s]
    result[i] = Math.min(1, Math.sqrt((4 * energy) / step) * 3.1)
  }
  contours.set(take, result)
  return result
}

// How a piece of the kit looks: place on the wall, size and what a stronger
// stroke adds to it, colour and light.
type Look = [x: number, y: number, back: number, size: number, accent: number, color: number, shine: number]
const snare: Look = [-4.6, -1.64, 0, 0.66, 0, 0xff765e, 0.53]
const hat: Look = [-5.31, -0.13, 0.28, 0.33, 0.48, 0xffb52c, 0.53]
const kit: Record<number, Look> = {
  36: [-4.6, -0.99, 0, 0.89, 0, 0xff8046, 1],
  39: [-5.05, -1.42, 0.12, 0.44, 0.14, 0xff9bb0, 0.7],
  42: hat,
  44: [-5.42, -0.5, 0.34, 0.24, 0.24, 0xd99a3e, 0.4],
  45: [-4.36, -2.42, 0.1, 0.72, 0, 0xff6a78, 0.6],
  46: hat,
  48: [-4.62, -2.06, 0.1, 0.56, 0, 0xff8a6e, 0.6],
  49: hat,
  51: [-5.72, 0.14, 0.62, 0.46, 0.4, 0xffd98a, 0.62],
  53: [-5.6, 0.2, 0.52, 0.26, 0.24, 0xfff0c0, 0.8],
  56: [-5.2, -0.78, 0.2, 0.24, 0.16, 0xffe06a, 0.7],
}

// The strokes of a percussion go up the wall from the main one, each smaller
// than the one before. Skins are round and wide, the rest thin and bright.
type Stroke = { rise: number; size: number; skin: boolean; color: number }
const skins = [
  "congas",
  "bongos",
  "timbales",
  "cuica",
  "surdo",
  "cajon",
  "djembe",
  "darbuka",
  "tabla",
  "taiko",
]
const stroke: Stroke = { rise: 0, size: 1, skin: false, color: 0xffbc75 }
const strokes: Record<number, Stroke> = {}
for (const sound of synthSounds) {
  const skin = skins.includes(sound)
  const color = skin ? 0xff9a6e : sound === "tamb" || sound === "shaker" ? stroke.color : 0xffe08f
  entry(sound).hits?.forEach((pitch, i) => {
    strokes[pitch] = { rise: 0.27 * i, size: 1 - 0.17 * i, skin, color }
  })
}

// About how many shapes a beat of the song takes. A crowded song is drawn up
// to a nearer horizon, so that no track is left out for lack of room.
const crowds = new WeakMap<Score, number>()
function crowd(song: Song, score: Score) {
  let shapes = crowds.get(score)
  if (shapes === undefined) {
    shapes = 0
    for (const { id, role } of lanesOf(song))
      for (const { length } of score[id]) shapes += role === "lead" ? Math.max(1, Math.ceil(length * 4)) : 1
    shapes /= loopBeats(song)
    crowds.set(score, shapes)
  }
  return shapes
}
// The most shapes a frame is expected to hold, and what a renderer should be
// ready for: a dense bar in a quiet song exceeds the average.
const budget = 3000
export const room = 4096

// The floor lights up under any bass.
export const hasBass = (frame: { project: Project; performance: Score; preview?: LivePart }) =>
  lanesOf(frame.project.song).some(
    ({ id, role }) => role === "bass" && (frame.preview?.target === id || frame.performance[id]?.length),
  )

// Distances are world units in front of a 64 degree camera. Each lane crosses
// the edge of the frame on the exact beat its notes are played.
export function drawField(
  project: Project,
  score: Score,
  beat: number,
  aspect: number,
  place: Place,
  preview?: LivePart,
  trail?: Trail,
) {
  const song = project.song
  const loop = loopBeats(song)
  const fit = Math.min(1, aspect / 1.53)
  const near = 4.72
  const horizon = clamp(budget / crowd(song, score), 7, 38)
  function vocal(at: number, level: number) {
    if (level < 0.016) return
    const z = near + 2.5 + (at - beat) * zPerBeat
    const glow = Math.max(0, 1 - Math.abs(at - beat) * 3.55)
    const x = -2.41 + Math.sin(mod(at, loop) * 1.8) * 0.18
    place(
      "key",
      "vocal",
      x * fit,
      3.88,
      z,
      (0.15 + 1.25 * level) * fit,
      0.18 + 0.78 * level,
      0.31,
      0.25,
      0xffa4ea,
      glow * (0.36 + 0.44 * level),
    )
  }
  for (const lane of lanesOf(song)) {
    const { id, role, copy, out } = lane
    if (id !== preview?.target && !audible(song, id)) continue
    const list = id === preview?.target ? preview.notes : score[id]
    const put = (
      shape: Shape,
      x: number,
      y: number,
      z: number,
      width: number,
      height: number,
      depth: number,
      angle: number,
      color: number,
      shine: number,
      tilt: number,
    ) =>
      place(
        shape,
        role,
        (x + lane.x) * out * fit,
        (y + lane.y) * out,
        z + lane.back,
        width * fit,
        height,
        depth,
        angle + lane.turn,
        tint(color, copy),
        shine * lane.glow,
        tilt,
      )
    let index = 0
    for (let i = 0; i < list.length; i++) {
      const n = list[i]
      const prev = list[i - 1]
      index = prev && Math.abs(prev.at - n.at) < 0.04 ? index + 1 : 0
      const past = mod(n.at - beat, loop) - loop
      const tail = Math.max(n.length, 1.35)
      for (let d = past; d < horizon; d += loop) {
        const lasting = role === "lead" || role === "harmony"
        if (d < -tail || (d < -3.4 && !lasting)) continue
        const z = near + d * zPerBeat
        const shine = clamp(1 - Math.abs(d) * 1.75, 0, 1)
        const v = n.velocity
        switch (role) {
          case "vocal":
            vocal(beat + d, v)
            break
          case "harmony": {
            const len = clamp(n.length * 1.13, 0.49, 4.35)
            const x = 5.28 + 0.148 * index
            const y = 1.28 + 0.177 * index
            if (z + len > 1.3)
              put(
                "key",
                x,
                y,
                z + len * 0.5,
                0.92,
                0.158,
                len,
                -0.68,
                0xff7846,
                index === 2 ? shine * 0.58 : 0,
                0.025,
              )
            break
          }
          case "piano": {
            const len = clamp(n.length * 1.21, 0.16, 1.13)
            const x = 4.69 + index * 0.134
            const y = 1.76 + index * 0.148 + 0.019 * (n.pitch - 65)
            if (z + len > 1.8)
              put(
                "key",
                x,
                y,
                z + len * 0.5 + 0.52,
                0.86,
                0.144,
                len,
                -0.665,
                0xffdda9,
                index === 1 ? shine * 0.67 : 0,
                0.06,
              )
            break
          }
          case "bass": {
            const side = mod(n.pitch + Math.floor(n.at / 2), 5) < 2 ? -1 : 1
            const x = side * (1.15 + mod(n.pitch, 7) * 0.15) * lane.span
            const width = (0.45 + v * 0.31) * lane.span
            if (z > 2) {
              const length = Math.max(0.45, n.length * 2)
              put("key", x, -3.69, z + 1.97, width, 0.18, length, -0.045 * x, 0x04eafe, shine, 0.04)
              if (index === 0 && Math.abs(n.at - Math.round(n.at)) < 0.043) {
                const pool = (2.27 + v) * lane.span
                put("disc", 0, -3.69, z + 2.12, pool, 0.33, 1.6, 0, 0x169dff, shine * 0.46, 0.08)
                if (shine > 0) trail?.(lane, n, z + 2.12, fit, shine * v)
              }
            }
            break
          }
          case "arp": {
            const lift = 2.16 + 0.056 * (n.pitch - 73)
            if (z > 1.6) put("disc", -4.32, lift, z, 1.07, 0.095, 0.37, 0.26, 0xfffa65, shine * 0.79, -0.08)
            break
          }
          case "lead": {
            const count = Math.max(1, Math.ceil(n.length * 4))
            const unit = (n.length * zPerBeat) / count
            const strength = clamp(1 - d * 4, 0, 1) * clamp((d + n.length + 0.25) * 3, 0, 1)
            if (n.length > 0.43 && strength > 0) trail?.(lane, n, z + 1.61, fit, strength * v)
            for (let k = 0; k < count; k++) {
              const depth = z + 1.61 + k * unit
              if (depth <= 1.3) continue
              const x = leadPath(n, k / count) * lane.span
              put(
                "key",
                x,
                3.92,
                depth,
                0.72,
                0.38,
                Math.max(0.093, unit * 0.84),
                -0.18 * x,
                0x7966fa,
                clamp(1 - Math.abs(d + (k * n.length) / count) * 2, 0, 1) * 0.48,
                0.045,
              )
            }
            break
          }
          case "percussion":
            if (z > 1.7) {
              const { rise, size, skin, color } = strokes[n.pitch] ?? stroke
              const width = (skin ? 0.52 : 0.34) * size
              put("disc", -4.82, 0.48 + rise, z, width, 0.62 * size, 0.49, -0.37, color, 0.66 * shine, 0.2)
            }
            break
          case "drums": {
            const [x, y, back, base, accent, color, light] = kit[n.pitch] ?? snare
            const size = base + v * accent
            const angle = n.pitch === 36 ? -0.37 : 0.18
            if (z > 2)
              put("disc", x, y, z + back, size * 0.35, size, size * 0.74, angle, color, shine * light, 0.08)
            break
          }
        }
      }
    }
  }

  if (audible(song, "vocal") && project.take && preview?.target !== "vocal") {
    const contour = vocalContour(project.take)
    const start = Math.floor(beat * 6) - 6
    for (let i = start; i < start + 165; i++) {
      vocal(i / 6, contour[mod(i, loop * 6) % contour.length])
    }
  }
}
