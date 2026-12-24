// The stage is a tunnel. The music comes from the far end, one lane for each
// track along the wall, and sounds when it crosses the ring.
// Lengths are in world units, times in beats.
export const radius = 4.4
export const ring = 9
export const perBeat = 2.65
// How far ahead one sees, and how soon a note is gone after the ring.
export const horizon = 22
export const past = 1.6

// The ring keeps the same margin in every frame: a narrow one needs a wider lens.
export const focusOf = (aspect: number) => 1.6 * Math.min(1, aspect * 1.1)

// Where the camera is with respect to the axis. It goes around it while the
// music plays, once in a lap or every eight bars, so that a loop has no seam.
// Around a short loop there is only time for a small circle. It starts from
// where the frame is symmetrical.
const distance = 0.75
const rest = -Math.PI / 2
export function cameraAt(beat: number, loop: number, out: Float32Array) {
  const turns = Math.max(1, Math.round(loop / 32))
  const size = Math.min(1, loop / turns / 24)
  const turn = rest + (beat / loop) * turns * Math.PI * 2
  out[0] = distance * (Math.cos(rest) * (1 - size) + Math.cos(turn) * size)
  out[1] = distance * (Math.sin(rest) * (1 - size) + Math.sin(turn) * size)
}

// The beat that the score is seen from. When it has to stand still it turns a
// page for each bar, and it is the ring that moves.
export const viewed = (beat: number, still = false) => (still ? Math.floor(beat / 4) * 4 : beat)

// How bright a note is, this many seconds after it started. One that is held
// for no time is a stroke, and only decays. The shaders have the same curve.
export function glowing(t: number, held: number) {
  if (t < 0) return 0
  const level = held > 0 ? 0.5 + 0.5 * Math.exp(-t * 4) : Math.exp(-t * 6.5)
  return level * Math.exp(-Math.max(0, t - held) * 9)
}
