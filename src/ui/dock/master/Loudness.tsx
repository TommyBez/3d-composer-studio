import { memo, useLayoutEffect, useRef, useState, type CSSProperties } from "react"
import { RotateCcw } from "lucide-react"
import { clamp } from "../../../music/theory.ts"
import { surface } from "../../arranger/clip.ts"
import { IconButton } from "../../controls.tsx"
import { useFrames, write } from "../../frames.ts"
import { inks, showDb } from "../../levels.ts"
import { useApp, useStore } from "../../workspace.ts"
import { useMeasured } from "../mixer/desk.ts"

// What streaming services bring every song to, in LUFS.
const streaming = -14
const [top, bottom] = [-4, -34]
const place = (lufs: number) => clamp((top - lufs) / (top - bottom), 0, 1)
// The graph goes back this far, with ten readings a second.
const span = 30000
const still = matchMedia("(prefers-reduced-motion: reduce)")

function verdict(integrated: number, playing: boolean) {
  if (!(integrated > -70)) return playing ? "Nothing to hear yet." : "Press play to measure the song."
  const over = Math.round(integrated - streaming)
  if (over > 0) return `Streaming will turn it down by ${over} dB.`
  if (over < 0) return `${-over} dB below the level of streaming.`
  return "Right at the level of streaming."
}

type Point = { at: number; lufs: number }

// How loud the song is, now and as a whole, and what the finishing does for it.
export const Loudness = memo(function Loudness() {
  const { studio: s } = useApp()
  const { playing } = useStore(s, (s) => ({ playing: s.playing }))
  const known = useMeasured()
  const { meters } = s.engine
  const texts = {
    whole: useRef<HTMLElement>(null),
    verdict: useRef<HTMLParagraphElement>(null),
    short: useRef<HTMLElement>(null),
    peak: useRef<HTMLElement>(null),
    glue: useRef<HTMLElement>(null),
    limiter: useRef<HTMLElement>(null),
    phase: useRef<HTMLElement>(null),
    then: useRef<HTMLSpanElement>(null),
  }
  const graph = useRef<HTMLCanvasElement>(null)
  const gauges = useRef<HTMLCanvasElement>(null)
  const cross = useRef<HTMLElement>(null)
  const own = useRef({
    points: [] as Point[],
    now: 0,
    nextPoint: 0,
    nextText: 0,
    glue: 0,
    limiter: 0,
    phase: 1,
    pointed: undefined as number | undefined,
  })
  const [size, setSize] = useState({ width: 0, height: 0, gauges: 0 })
  useLayoutEffect(() => {
    const [a, b] = [graph.current!, gauges.current!]
    const observer = new ResizeObserver(() =>
      setSize({ width: a.clientWidth, height: a.clientHeight, gauges: b.clientWidth }),
    )
    observer.observe(a)
    observer.observe(b)
    return () => observer.disconnect()
  }, [])
  // Loudness is counted from where the music starts, and so is its history.
  useLayoutEffect(() => {
    if (playing || !known) own.current.points = []
  }, [playing, known])

  function tell() {
    const { points, pointed, now } = own.current
    if (pointed === undefined) return write(texts.then.current, "")
    const at = now - (1 - pointed) * span
    const point = points.findLast((point) => point.at <= at + 60)
    const ago = Math.round((now - at) / 1000)
    write(
      texts.then.current,
      point && point.at > at - 300
        ? showDb(point.lufs) + " LUFS " + (ago ? ago + " s ago" : "now")
        : ago + " s ago",
    )
  }
  useFrames((now, elapsed) => {
    // The loop may come round once more after the canvases have gone.
    if (!graph.current || !gauges.current) return
    const state = own.current
    const slow = still.matches ? 250 : 0
    // The deepest reduction stays long enough to be read.
    const hold = (name: "glue" | "limiter") =>
      (state[name] = playing ? Math.max(Math.abs(meters[name]) || 0, state[name] - elapsed / 250) : 0)
    hold("glue")
    hold("limiter")
    state.phase = playing
      ? state.phase + ((meters.correlation || 0) - state.phase) * (1 - Math.exp(-elapsed / 150))
      : 1

    if (playing && now >= state.nextPoint) {
      state.now = now
      state.nextPoint = now + 100 + slow
      state.points.push({ at: now, lufs: meters.short })
      while (state.points[0].at < now - span - 500) state.points.shift()
      drawHistory(graph.current, size.width, size.height, state.points, now)
      tell()
    } else if (!elapsed) drawHistory(graph.current, size.width, size.height, state.points, state.now)

    if (!playing || now >= state.nextText) {
      state.nextText = now + 200
      // A measure that has just started again knows too little to speak.
      const early = playing && now - s.engine.remeasured < 3000
      const whole = known ? meters[early ? "short" : "integrated"] : -Infinity
      write(texts.whole.current, showDb(whole))
      write(texts.verdict.current, verdict(whole, playing))
      write(texts.short.current, showDb(playing ? meters.short : -Infinity))
      write(texts.peak.current, showDb(known ? meters.truePeak : -Infinity))
      write(texts.glue.current, showDb(-state.glue))
      write(texts.limiter.current, showDb(-state.limiter))
      write(texts.phase.current, playing ? state.phase.toFixed(2) : "0.00")
      drawGauges(gauges.current, size.gauges, playing ? state : undefined)
    }
  }, playing)
  return (
    <section className="master-part loudness" aria-label="Loudness">
      <header>
        <h3 className="caption">Loudness</h3>
        <span ref={texts.then} className="caption digits" aria-hidden="true" />
      </header>
      <div className="loudness-now">
        <div
          className="loudness-whole"
          data-tip="Since the music started or the master last changed, as streaming services measure it"
        >
          <b ref={texts.whole} className="digits" />
          <span>
            <IconButton
              icon={RotateCcw}
              label="Measure again"
              size={13}
              className="small"
              disabled={!playing}
              onClick={() => s.engine.measureAgain()}
            />
            <small>LUFS</small>
          </span>
        </div>
        <dl>
          <div data-tip="Loudness of the last 3 seconds">
            <dt>Last 3 s</dt>
            <dd ref={texts.short} className="digits" />
          </div>
          <div data-tip="The highest point the sound has reached. Above -1 it may crackle once it is compressed">
            <dt>True peak</dt>
            <dd ref={texts.peak} className="digits" />
          </div>
        </dl>
      </div>
      <p ref={texts.verdict} className="verdict" />
      <div
        className="history"
        style={{ "--target": place(streaming) } as CSSProperties}
        onPointerMove={(e) => {
          const at = clamp(e.nativeEvent.offsetX / size.width, 0, 1)
          own.current.pointed = at
          cross.current!.style.left = at * 100 + "%"
          tell()
        }}
        onPointerLeave={() => {
          own.current.pointed = undefined
          tell()
        }}
      >
        <span className="target">
          <span className="digits">{streaming}</span> streaming
        </span>
        <span className="ago">30 s ago</span>
        <canvas ref={graph} role="img" aria-label="Loudness of the last 30 seconds" />
        <i ref={cross} className="cross" />
      </div>
      <div className="reductions">
        <dl>
          <div data-tip="How much the glue holds the band together right now">
            <dt>Glue</dt>
            <dd>
              <span ref={texts.glue} className="digits" /> dB
            </dd>
          </div>
          <div data-tip="How much the limiter holds back the loudest moments. More than 6 dB is heard">
            <dt>Limiter</dt>
            <dd>
              <span ref={texts.limiter} className="digits" /> dB
            </dd>
          </div>
          <div data-tip="How alike left and right are. 1 is mono. Below 0, parts of the song vanish on a single speaker">
            <dt>Phase</dt>
            <dd ref={texts.phase} className="digits" />
          </div>
        </dl>
        <canvas ref={gauges} aria-hidden="true" />
      </div>
    </section>
  )
})

function drawHistory(canvas: HTMLCanvasElement, width: number, height: number, points: Point[], now: number) {
  if (!width || !height) return
  const context = surface(canvas, width, height)
  const x = (at: number) => width - ((now - at) / span) * width
  const y = (lufs: number) => clamp(place(lufs) * height, 1, height)
  // Where the page was asleep there is nothing to connect.
  const runs: Point[][] = []
  for (const [i, point] of points.entries()) {
    if (!i || point.at - points[i - 1].at > 1000) runs.push([])
    runs.at(-1)!.push(point)
  }
  for (const run of runs) {
    context.beginPath()
    for (const { at, lufs } of run) context.lineTo(x(at), y(lufs))
    context.strokeStyle = "#e9e8e4"
    context.lineWidth = 2
    context.lineJoin = "round"
    context.stroke()
    context.lineTo(x(run.at(-1)!.at), height)
    context.lineTo(x(run[0].at), height)
    context.fillStyle = "rgb(233 232 228 / 0.1)"
    context.fill()
  }
}

function drawGauges(
  canvas: HTMLCanvasElement,
  width: number,
  now: { glue: number; limiter: number; phase: number } | undefined,
) {
  if (!width) return
  const height = 5
  const context = surface(canvas, width, height)
  const wide = (width - 2 * 12) / 3
  const bar = (i: number, from: number, to: number, ink: string) => {
    context.fillStyle = ink
    context.fillRect(i * (wide + 12) + from * wide, 0, (to - from) * wide, height)
  }
  for (let i = 0; i < 3; i++) bar(i, 0, 1, inks.ground)
  // Reductions up to 6 dB: whoever takes more is working too hard.
  const { glue = 0, limiter = 0, phase } = now ?? {}
  bar(0, 0, Math.min(1, glue / 6), inks.taken)
  bar(1, 0, Math.min(1, limiter / 6), limiter > 6 ? inks.warm : inks.taken)
  bar(2, 0.49, 0.51, inks.edge)
  if (phase !== undefined) {
    const at = (clamp(phase, -1, 1) + 1) / 2
    bar(2, Math.min(at, 0.5), Math.max(at, 0.5), phase < 0 ? inks.warm : inks.taken)
  }
}
