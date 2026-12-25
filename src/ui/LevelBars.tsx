import { memo, useRef } from "react"
import { useFrames } from "./frames.ts"
import { inks, meterHeight } from "./levels.ts"

export type LevelBar = {
  key: string
  // Where the bar begins on the canvas.
  x: number
  y: number
  // Of its first and longest part, unless green will do.
  color?: string
  // In dB.
  read: () => number
}
type State = { level: number; peak: number; held: number }
const thick = 4

// Thin bars that rise at once and fall 24 dB a second, with a line on the
// highest peak of the last second and a half. They share a canvas: moving as
// many elements of the page would have it laid out again on every frame.
export const LevelBars = memo(function LevelBars({
  bars,
  width,
  height,
  long,
  flat = false,
  ground = inks.ground,
  active,
}: {
  bars: readonly LevelBar[]
  width: number
  height: number
  // The length of each bar, upwards or, when flat, to the right.
  long: number
  flat?: boolean
  // The part that is not lit.
  ground?: string
  active: boolean
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const own = useRef({ states: new Map<string, State>(), shown: [] as string[], page: "" })
  useFrames((now, elapsed) => {
    if (!canvas.current) return false
    const { states, shown } = own.current
    const ratio = Math.min(devicePixelRatio, 2)
    const context = canvas.current.getContext("2d")!
    const page = [width, height, ratio].join()
    if (page !== own.current.page) {
      Object.assign(canvas.current, { width: Math.round(width * ratio), height: Math.round(height * ratio) })
      own.current.page = page
      shown.length = 0
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0)
    const fall = (24 * elapsed) / 1000
    let moving = false
    bars.forEach(({ key, x, y, color, read }, i) => {
      let state = states.get(key)
      if (!state) states.set(key, (state = { level: -90, peak: -90, held: 0 }))
      state.level = Math.max(-90, active ? read() : -90, state.level - fall)
      if (state.level >= state.peak) {
        state.peak = state.level
        state.held = now
      } else if (now - state.held > 1500) state.peak = Math.max(state.level, state.peak - fall)
      const at = (db: number) => Math.round(meterHeight(db) * long * 2) / 2
      const [level, peak] = [at(state.level), at(state.peak)]
      if (peak) moving = true
      const looks = [x, y, color, level, peak].join()
      if (looks === shown[i]) return
      shown[i] = looks
      // Along the bar, from where silence is.
      const fill = (from: number, to: number, ink: string) => {
        context.fillStyle = ink
        if (to <= from) return
        if (flat) context.fillRect(x + from, y, to - from, thick)
        else context.fillRect(x, y + long - to, thick, to - from)
      }
      context.save()
      context.beginPath()
      context.roundRect(x, y, flat ? long : thick, flat ? thick : long, 2)
      context.clip()
      fill(0, long, ground)
      const [loud, over] = [long * 0.84, long * 0.98]
      fill(0, Math.min(level, loud), color ?? inks.good)
      fill(loud, Math.min(level, over), inks.warm)
      fill(over, level, inks.hot)
      if (peak) fill(Math.max(0, peak - 1.5), peak, inks.text)
      context.restore()
    })
    return moving
  }, active)
  return <canvas ref={canvas} className="level-bars" style={{ width, height }} aria-hidden="true" />
})
