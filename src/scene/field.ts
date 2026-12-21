import {
  audible,
  loopBeats,
  trackIds,
  type LivePart,
  type Note,
  type Project,
  type Take,
  type TrackId,
} from "../music/session.ts"
import type { Score } from "../music/score.ts"
import { clamp, mod } from "../music/theory.ts"

export type Shape = "key" | "disc"
export type Place = (
  shape: Shape,
  id: TrackId,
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
export type Trail = (id: "lead" | "bass", note: Note, z: number, fit: number, energy: number) => void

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
  const horizon = 38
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
  for (const id of trackIds) {
    if (id !== preview?.target && !audible(song, id)) continue
    const list = id === preview?.target ? preview.notes : score[id]
    let index = 0
    for (let i = 0; i < list.length; i++) {
      const n = list[i]
      const prev = list[i - 1]
      index = prev && Math.abs(prev.at - n.at) < 0.04 ? index + 1 : 0
      const past = mod(n.at - beat, loop) - loop
      const tail = Math.max(n.length, 1.35)
      for (let d = past; d < horizon; d += loop) {
        if (d < -tail || (d < -3.4 && id !== "lead" && id !== "harmony")) continue
        const z = near + d * zPerBeat
        const shine = clamp(1 - Math.abs(d) * 1.75, 0, 1)
        const v = n.velocity
        switch (id) {
          case "vocal":
            vocal(beat + d, v)
            break
          case "harmony": {
            const len = clamp(n.length * 1.13, 0.49, 4.35)
            const x = 5.28 + 0.148 * index
            const y = 1.28 + 0.177 * index
            if (z + len > 1.3)
              place(
                "key",
                id,
                x * fit,
                y,
                z + len * 0.5,
                0.92 * fit,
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
              place(
                "key",
                id,
                x * fit,
                y,
                z + len * 0.5 + 0.52,
                0.86 * fit,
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
            const x = side * (1.15 + mod(n.pitch, 7) * 0.15)
            const width = 0.45 + v * 0.31
            if (z > 2) {
              place(
                "key",
                id,
                x * fit,
                -3.69,
                z + 1.97,
                width * fit,
                0.18,
                Math.max(0.45, n.length * 2),
                -0.045 * x,
                0x04eafe,
                shine,
                0.04,
              )
              if (index === 0 && Math.abs(n.at - Math.round(n.at)) < 0.043) {
                place(
                  "disc",
                  id,
                  0,
                  -3.69,
                  z + 2.12,
                  (2.27 + v) * fit,
                  0.33,
                  1.6,
                  0,
                  0x169dff,
                  shine * 0.46,
                  0.08,
                )
                if (shine > 0) trail?.(id, n, z + 2.12, fit, shine * v)
              }
            }
            break
          }
          case "arp": {
            const lift = 2.16 + 0.056 * (n.pitch - 73)
            if (z > 1.6)
              place(
                "disc",
                id,
                -4.32 * fit,
                lift,
                z,
                1.07 * fit,
                0.095,
                0.37,
                0.26,
                0xfffa65,
                shine * 0.79,
                -0.08,
              )
            break
          }
          case "lead": {
            const count = Math.max(1, Math.ceil(n.length * 4))
            const unit = (n.length * zPerBeat) / count
            const strength = clamp(1 - d * 4, 0, 1) * clamp((d + n.length + 0.25) * 3, 0, 1)
            if (n.length > 0.43 && strength > 0) trail?.(id, n, z + 1.61, fit, strength * v)
            for (let k = 0; k < count; k++) {
              const depth = z + 1.61 + k * unit
              if (depth <= 1.3) continue
              const x = leadPath(n, k / count)
              place(
                "key",
                id,
                x * fit,
                3.92,
                depth,
                0.72 * fit,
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
            if (z > 1.7)
              place(
                "disc",
                id,
                -4.82 * fit,
                0.48,
                z,
                0.34 * fit,
                0.62,
                0.49,
                -0.37,
                0xffbc75,
                0.66 * shine,
                0.2,
              )
            break
          case "drums": {
            const cymbal = n.pitch === 42 || n.pitch === 46 || n.pitch === 49
            const kick = n.pitch === 36
            const y = kick ? -0.99 : cymbal ? -0.13 : -1.64
            const size = kick ? 0.89 : cymbal ? 0.33 + v * 0.48 : 0.66
            if (z > 2)
              place(
                "disc",
                id,
                (cymbal ? -5.31 : -4.6) * fit,
                y,
                z + (cymbal ? 0.28 : 0),
                size * fit * 0.35,
                size,
                size * 0.74,
                kick ? -0.37 : 0.18,
                kick ? 0xff8046 : cymbal ? 0xffb52c : 0xff765e,
                shine * (kick ? 1 : 0.53),
                0.08,
              )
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
