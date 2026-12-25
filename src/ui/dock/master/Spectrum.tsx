import { memo, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react"
import { masterOf } from "../../../audio/house.ts"
import { mastering } from "../../../music/session.ts"
import { clamp } from "../../../music/theory.ts"
import { surface } from "../../arranger/clip.ts"
import { useFrames, write } from "../../frames.ts"
import { drag } from "../../pointer.ts"
import { useApp, useStore } from "../../workspace.ts"
import { curve, frequencyAt, masterBands, placeOf } from "../mixer/tone.ts"
import { showDb } from "../../levels.ts"
import { energies, useTap } from "./listen.ts"
import { MasterKnob, toneDb } from "./MasterKnob.tsx"

const steps = 121
const bands = ["low", "mid", "high"] as const
type Band = (typeof bands)[number]
// What is heard where, for the hand that points at it.
const regions: [number, string][] = [
  [60, "Sub, felt more than heard"],
  [250, "Kick and bass"],
  [500, "Warmth, or mud"],
  [2000, "Body of voices and chords"],
  [5000, "Presence"],
  [10000, "Cymbals and consonants"],
  [Infinity, "Air"],
]
const showHz = (hz: number) => (hz < 1000 ? Math.round(hz) + " Hz" : (hz / 1000).toFixed(1) + " kHz")

// The loudest and the softest that are drawn, in dB for one point.
const [ceiling, floor] = [-11, -71]
const still = matchMedia("(prefers-reduced-motion: reduce)")

// What plays, from the lows to the highs, and what the three tone knobs do to
// it. The curve can be taken by its points.
export const Spectrum = memo(function Spectrum() {
  const { studio: s } = useApp()
  const { low, mid, high, playing, locked } = useStore(s, ({ song, playing, locked }) => {
    const { low, mid, high } = masterOf(song)
    return { low, mid, high, playing, locked }
  })
  const values = { low, mid, high }
  const view = useRef<HTMLDivElement>(null)
  const hertz = useRef<HTMLSpanElement>(null)
  const region = useRef<HTMLSpanElement>(null)
  // A point of the curve under the pointer or held, or else a knob that has the focus.
  const [over, setOver] = useState<Band | "graph">()
  const [focused, setFocused] = useState<Band>()
  const named = over === "graph" ? undefined : (over ?? focused)
  const [{ width, height, seen }, setView] = useState({ width: 0, height: 0, seen: false })
  useLayoutEffect(() => {
    const element = view.current!
    const measure = new ResizeObserver(() => {
      const { clientWidth: width, clientHeight: height } = element
      setView((last) => ({ ...last, width, height }))
    })
    const watch = new IntersectionObserver(([{ isIntersecting: seen }]) =>
      setView((last) => ({ ...last, seen })),
    )
    measure.observe(element)
    watch.observe(element)
    return () => {
      measure.disconnect()
      watch.disconnect()
    }
  }, [])
  // One dB of tone in pixels: the points never touch the edges.
  const unit = Math.max(0, height / 2 - 16) / 6
  const y = (db: number) => height / 2 - db * unit
  const gains = bands.map((band) => toneDb(values[band]))
  const line = curve(masterBands, gains, steps)
    .map((db, i) => ((i / (steps - 1)) * width).toFixed(1) + " " + y(db).toFixed(1))
    .join("L")

  function set(band: Band, value: number) {
    const clean = +value.toFixed(3)
    if (clean === masterOf(s.song)[band]) return
    s.master({ [band]: clean }, "master-" + band)
  }
  function take(band: Band, e: PointerEvent) {
    if (locked || e.button) return
    e.preventDefault()
    // Beyond the ends it goes on counting: the point waits for the pointer there.
    let at = values[band]
    let last = 0
    drag(e, {
      move(_, dy, { shiftKey }) {
        at += (((last - dy) / unit) * (shiftKey ? 0.2 : 1)) / 12
        last = dy
        set(band, clamp(at, 0, 1))
      },
    })
  }
  function point(e: PointerEvent) {
    const band = bands.find((band) => band === (e.target as HTMLElement).dataset.band)
    setOver(band ?? "graph")
    if (band) return
    const hz = frequencyAt(clamp(e.nativeEvent.offsetX / width, 0, 1))
    write(hertz.current, showHz(hz))
    write(region.current, " · " + regions.find(([to]) => hz < to)![1])
  }
  return (
    <section className="master-part spectrum" aria-label="Tone of the song">
      <header>
        <h3 className="caption">Tone</h3>
        <span className="caption cut" aria-hidden="true">
          {named && (
            <>
              {mastering[named]} ·{" "}
              <span className="digits">{showHz(masterBands[bands.indexOf(named)].hz)}</span> ·{" "}
              <span className="digits">{showDb(toneDb(values[named]))} dB</span>
            </>
          )}
          <span hidden={!!named}>
            <span ref={hertz} className="digits" />
            <span ref={region} />
          </span>
        </span>
      </header>
      <div
        ref={view}
        className="spectrum-view"
        onPointerDown={point}
        onPointerMove={point}
        onPointerLeave={() => {
          setOver(undefined)
          write(hertz.current, "")
          write(region.current, "")
        }}
      >
        <Sound width={width} height={height} active={playing && seen} />
        <svg width={width} height={height} aria-hidden="true">
          {[100, 1000, 10000].map((hz) => (
            <path key={hz} className="grid" d={`M${Math.round(placeOf(hz) * width) + 0.5} 0V${height}`} />
          ))}
          {[6, 0, -6].map((db) => (
            <path key={db} className="grid" d={`M0 ${Math.round(y(db)) + 0.5}H${width}`} />
          ))}
          {width > 0 && <path className="tone" d={"M" + line} />}
        </svg>
        {[100, 1000, 10000].map((hz) => (
          <i
            key={hz}
            className={"hz digits" + (hz > 1000 ? " last" : "")}
            style={{ left: placeOf(hz) * 100 + "%" }}
            aria-hidden="true"
          >
            {hz < 1000 ? hz + " Hz" : hz / 1000 + "k"}
          </i>
        ))}
        {[6, -6].map((db) => (
          <i key={db} className="db digits" style={{ top: y(db) }} aria-hidden="true">
            {showDb(db, 0) + (db > 0 ? " dB" : "")}
          </i>
        ))}
        {bands.map((band, i) => (
          <span
            key={band}
            data-band={band}
            className={"tone-point" + (locked ? " disabled" : "")}
            style={{ left: placeOf(masterBands[i].hz) * width, top: y(curveAt(gains, i)) }}
            onPointerDown={(e) => take(band, e)}
            onDoubleClick={() => !locked && set(band, 0.5)}
          />
        ))}
      </div>
      <div className="tone-knobs">
        {bands.map((band, i) => (
          <span
            key={band}
            style={{ "--at": placeOf(masterBands[i].hz) } as CSSProperties}
            onFocus={() => setFocused(band)}
            onBlur={() => setFocused(undefined)}
          >
            <MasterKnob param={band} />
          </span>
        ))}
      </div>
    </section>
  )
})
// The height of the curve where a band is at work.
const curveAt = (gains: number[], band: number) => {
  const at = placeOf(masterBands[band].hz)
  return curve(masterBands, gains, steps)[Math.round(at * (steps - 1))]
}

const Sound = memo(function Sound({
  width,
  height,
  active,
}: {
  width: number
  height: number
  active: boolean
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const listen = useTap(active)
  const own = useRef({ fresh: new Float32Array(steps), shown: new Float32Array(steps).fill(floor), next: 0 })
  useFrames((now, elapsed) => {
    // The loop may come round once more after the canvas has gone.
    if (!canvas.current) return false
    const { fresh, shown } = own.current
    const node = active ? listen() : undefined
    if (node) energies(node, fresh)
    // Quick to rise and slow to fall, so that the eye can follow.
    const rise = 1 - Math.exp(-elapsed / 35)
    const fall = (elapsed / 1000) * 30
    let moving = false
    for (let i = 0; i < steps; i++) {
      const db = node && fresh[i] > floor ? fresh[i] : floor
      shown[i] = db > shown[i] ? shown[i] + (db - shown[i]) * rise : Math.max(db, shown[i] - fall)
      if (shown[i] > floor) moving = true
    }
    if (!width || !height || (still.matches && moving && now < own.current.next)) return moving
    own.current.next = now + 250
    const context = surface(canvas.current, width, height)
    if (!moving) return false
    const y = (i: number) =>
      height * (1 - clamp((shown[clamp(i, 0, steps - 1)] - floor) / (ceiling - floor), 0, 1))
    const x = (i: number) => (i / (steps - 1)) * width
    context.beginPath()
    context.moveTo(0, y(0))
    for (let i = 0; i < steps - 1; i++)
      context.quadraticCurveTo(x(i), y(i), x(i + 0.5), (y(i) + y(i + 1)) / 2)
    context.lineTo(width, y(steps - 1))
    context.strokeStyle = "rgb(233 232 228 / 0.45)"
    context.lineWidth = 1.5
    context.stroke()
    context.lineTo(width, height)
    context.lineTo(0, height)
    context.fillStyle = "rgb(233 232 228 / 0.13)"
    context.fill()
    return true
  }, active)
  return (
    <canvas
      ref={canvas}
      style={{ width, height }}
      role="img"
      aria-label="Spectrum of what is playing, from the lows to the highs"
    />
  )
})
