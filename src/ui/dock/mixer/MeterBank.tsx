import { memo, useRef } from "react"
import { surface } from "../../arranger/clip.ts"
import { useFrames } from "../../frames.ts"
import { needle, swing, travel, type Needle } from "./meter.ts"

const wide = 5
const gap = 2
const thin = 3
export const meterWidth = (bars: number) => bars * (wide + gap) + thin

// The colours are read once: they never change while the page is open.
let inks: Record<"warm" | "hot" | "taken", string> | undefined
function colours() {
  if (!inks) {
    const style = getComputedStyle(document.documentElement)
    const token = (name: string) => style.getPropertyValue(name).trim()
    inks = { warm: token("--warm"), hot: token("--hot"), taken: token("--text-2") }
  }
  return inks
}
const still = matchMedia("(prefers-reduced-motion: reduce)")

export type Channel = {
  key: string
  // Where its bars begin.
  x: number
  color: string
  // In dB: the level of each bar, and a reduction that may come with any sign.
  // Without a reading a channel falls silent.
  read?: (bar: number) => number
  taken: () => number
}
// The levels of some channels, one bar for each side, and hanging from the top
// what their compressor takes away, all on the scale of the faders.
//
// They share a canvas because the browser goes through all its canvases again
// whenever something moves: with one for each of 32 tracks this took more time
// than everything else on the page.
export const MeterBank = memo(function MeterBank({
  channels,
  bars,
  width,
  height,
  top,
  active,
}: {
  channels: readonly Channel[]
  bars: 1 | 2
  width: number
  height: number
  top?: number
  active: boolean
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const own = useRef({ needles: new Map<string, Needle[]>(), shown: "", next: 0 })
  useFrames((now, elapsed) => {
    // The loop may come round once more after the canvas has gone.
    if (!canvas.current) return false
    const state = own.current
    let moving = false
    for (const { key, read } of channels) {
      let needles = state.needles.get(key)
      if (!needles) state.needles.set(key, (needles = Array.from({ length: bars }, needle)))
      for (let i = 0; i < bars; i++)
        if (swing(needles[i], active && read ? read(i) : -Infinity, now, elapsed)) moving = true
    }
    // Without animations a few readings a second are enough.
    if (height <= 0 || (still.matches && moving && now < state.next)) return moving
    state.next = now + 250

    const y = (db: number) => Math.round((1 - travel(db)) * height * 2) / 2
    const hanging = channels.map(({ read, taken }) => {
      const reduction = active && read ? Math.abs(taken()) : 0
      return reduction > 0.05 ? Math.max(1, y(-reduction)) : 0
    })
    let shown = width + " " + height
    channels.forEach(({ key, x, color }, c) => {
      shown += "|" + x + color + hanging[c]
      for (const { level, peak } of state.needles.get(key)!) shown += " " + y(level) + " " + y(peak)
    })
    if (shown === state.shown) return moving
    state.shown = shown

    const context = surface(canvas.current, width, height)
    const { warm, hot, taken: grey } = colours()
    const [loud, over] = [y(-6), y(-1)]
    channels.forEach(({ key, x, color }, c) => {
      state.needles.get(key)!.forEach(({ level, peak }, i) => {
        const top = y(level)
        const fill = (from: number, to: number, ink: string) => {
          context.fillStyle = ink
          if (to > from) context.fillRect(x + i * (wide + gap), from, wide, to - from)
        }
        fill(Math.max(top, loud), height, color)
        fill(Math.max(top, over), loud, warm)
        fill(top, over, hot)
        const mark = y(peak)
        if (mark < height - 1) fill(mark, mark + 1.5, mark < over ? hot : mark < loud ? warm : color)
      })
      context.fillStyle = grey
      if (hanging[c]) context.fillRect(x + bars * (wide + gap), 0, thin, hanging[c])
    })
    return moving
  }, active)
  return <canvas ref={canvas} className="meter-bank" style={{ width, height, top }} aria-hidden="true" />
})
