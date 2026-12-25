import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react"
import { LoaderCircle, Play, RotateCw, Square } from "lucide-react"
import { renderMix } from "../../audio/bounce.ts"
import type { Delivery, Report, Target } from "../../audio/delivery.ts"
import { place } from "../../music/bars.ts"
import { loopBeats, secondsPerBeat, type Project } from "../../music/session.ts"
import { clamp, mod } from "../../music/theory.ts"
import { Button } from "../controls.tsx"
import { useFrames } from "../frames.ts"
import { showDb, toDb } from "../levels.ts"
import { useApp, useStore } from "../workspace.ts"
import { usePreview, type Preview } from "./export-preview.ts"
import { drawOutline, halves, levelsAt, moments, outlineOf, type Outline } from "./export-wave.ts"
import { loopSeconds, showTime, verdict } from "./export-settings.ts"

export type Analysis = {
  // The last file measured. It stays in view while the next one is on its way.
  result?: { audio: AudioBuffer; report: Report; outline: Outline; delivery: Delivery }
  waiting: boolean
  percent: number
  problem?: string
  again: () => void
}

// Renders and measures what would be written, again after every change that is
// heard in it, and never keeps an export waiting.
export function useAnalysis({ song, take }: Project, delivery: Delivery, wanted: boolean): Analysis {
  const [state, setState] = useState<Omit<Analysis, "again">>({ waiting: wanted, percent: 0 })
  const [attempt, setAttempt] = useState(0)
  const { rate, target, repeats, ending } = delivery
  const started = useRef(false)
  useEffect(() => {
    if (!wanted) return
    const controller = new AbortController()
    const { signal } = controller
    setState(({ result }) => ({ result, waiting: true, percent: 0 }))
    async function run() {
      const delivery = { rate, target, repeats, ending }
      const progress = (part: number) => {
        const percent = Math.floor(part * 100)
        if (!signal.aborted) setState((old) => (old.percent === percent ? old : { ...old, percent }))
      }
      try {
        const { audio, report } = await renderMix({ song, take }, delivery, { signal, progress })
        const outline = await outlineOf(audio, signal)
        if (signal.aborted) return
        setState({ result: { audio, report, outline, delivery }, waiting: false, percent: 100 })
      } catch (error) {
        if (signal.aborted) return
        const problem = error instanceof Error ? error.message : "This mix could not be measured."
        setState({ waiting: false, percent: 0, problem })
      }
    }
    // Several changes in a row, as during an undo, are measured once.
    const timer = setTimeout(run, started.current ? 160 : 0)
    started.current = true
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [song, take, rate, target, repeats, ending, wanted, attempt])
  return { ...state, again: () => setAttempt(attempt + 1) }
}

export function AnalysisView({
  analysis: { result, waiting, percent, problem, again },
  target,
  empty,
}: {
  analysis: Analysis
  target: Target
  // Why there is nothing to measure.
  empty?: string
}) {
  const { studio: s } = useApp()
  const { song } = useStore(s, (s) => ({ song: s.song }))
  const loops = result?.delivery.ending === "loop"
  const preview = usePreview(empty ? undefined : result?.audio, loops)
  const { listening } = preview
  const status = empty
    ? ""
    : problem
      ? problem
      : waiting
        ? result
          ? "Updating…"
          : percent
            ? `Listening to the whole mix · ${percent}%`
            : "Listening to the whole mix…"
        : ""
  // The measures of another target say nothing about this one.
  const fits = !!result && !empty && !problem && result.delivery.target === target
  const said = fits ? verdict(result.report, target) : undefined
  return (
    <section
      className={"export-analysis" + (waiting && result ? " stale" : "")}
      aria-label="Analysis"
      aria-busy={waiting && !empty}
    >
      <header>
        <h3>What will be written</h3>
        <span className={"export-status" + (problem ? " problem" : "")} role="status">
          {status && !problem && <LoaderCircle size={13} className="spin" />}
          {status}
        </span>
        {problem && !empty ? (
          <Button icon={RotateCw} onClick={again}>
            Try again
          </Button>
        ) : (
          <Button
            icon={listening ? Square : Play}
            disabled={!result || !!empty}
            tip={listening ? undefined : "Hear the file before you write it"}
            onClick={() => (listening ? preview.stop() : preview.play(0))}
          >
            {listening ? "Stop" : "Listen"}
          </Button>
        )}
      </header>
      <Wave
        outline={empty ? undefined : result?.outline}
        lap={loopSeconds(song)}
        step={secondsPerBeat(song)}
        beats={loopBeats(song)}
        repeats={result?.delivery.repeats ?? 1}
        percent={waiting && !result && !empty ? percent : 0}
        preview={preview}
        empty={empty}
      />
      <Figures report={empty ? undefined : result?.report} />
      <p className={"export-verdict " + (said?.tone ?? "")}>
        {said && (
          <>
            <i aria-hidden="true" />
            {/* A number stays on the line of its unit. */}
            {said.text.replace(/(\d) (?=dB|LUFS)/g, "$1\u00a0")}
          </>
        )}
      </p>
    </section>
  )
}

const figures = [
  { key: "integrated", name: "Loudness", unit: "LUFS", detail: "Over the whole file" },
  { key: "momentary", name: "Loudest moment", unit: "LUFS", detail: "The loudest 0.4 s" },
  { key: "range", name: "Range", unit: "LU", detail: "From soft to loud parts" },
  { key: "truePeak", name: "True peak", unit: "dBTP", detail: "The top of the wave" },
] as const
function Figures({ report }: { report?: Report }) {
  return (
    <dl className={"export-figures" + (report ? "" : " none")}>
      {figures.map(({ key, name, unit, detail }) => (
        <div key={key}>
          <dt>{name}</dt>
          <dd>
            <b className="digits">
              {!report ? "–" : key === "range" ? report.range.toFixed(1) : showDb(report[key])}
            </b>
            <span>{unit}</span>
          </dd>
          <dd className="caption">{detail}</dd>
        </div>
      ))}
    </dl>
  )
}

const waveHeight = 96
function Wave({
  outline,
  lap,
  step,
  beats,
  repeats,
  percent,
  preview,
  empty,
}: {
  outline?: Outline
  // Seconds of a loop and of a beat.
  lap: number
  step: number
  beats: number
  repeats: number
  percent: number
  preview: Preview
  empty?: string
}) {
  const box = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const head = useRef<HTMLElement>(null)
  const [width, setWidth] = useState(0)
  const [at, setAt] = useState<number>()
  useLayoutEffect(() => {
    const element = box.current!
    const watch = new ResizeObserver(() => setWidth(element.clientWidth))
    watch.observe(element)
    setWidth(element.clientWidth)
    return () => watch.disconnect()
  }, [])
  const seconds = outline?.seconds ?? lap * repeats
  useLayoutEffect(() => {
    if (!width || !canvas.current) return
    // Lines too close to each other would be a fence in front of the music.
    const lines = (count: number, every: number) =>
      (every / seconds) * width < 14
        ? []
        : Array.from({ length: count }, (_, i) => ((i + 1) * every * width) / seconds).filter(
            (x) => x < width - 1,
          )
    drawOutline(canvas.current, outline, width, waveHeight, {
      bars: lines((repeats * beats) / 4, step * 4),
      repeats: lines(repeats, lap),
    })
  }, [outline, width, repeats, lap, step, beats, seconds])
  useFrames(() => {
    if (head.current) head.current.style.translate = (preview.position() / seconds) * width + "px"
  }, preview.listening)

  const point = (e: PointerEvent) => {
    const { left } = box.current!.getBoundingClientRect()
    return clamp((e.clientX - left) / width, 0, 1)
  }
  const time = (at ?? 0) * seconds
  const [bar, beat] = place(mod(time / step, beats))
  const [left, right] = outline && at !== undefined ? levelsAt(outline, at) : [0, 0]
  return (
    <div className="wave-frame">
      <div
        ref={box}
        className="export-wave"
        style={{ height: waveHeight }}
        role="img"
        aria-label={
          outline
            ? `Waveform of the file, ${showTime(seconds)} long, highest peak ${showDb(toDb(peakOf(outline)))} dB`
            : "Waveform of the file"
        }
        onPointerMove={(e) => outline && setAt(point(e))}
        onPointerLeave={() => setAt(undefined)}
        onClick={(e) => outline && preview.play(point(e as unknown as PointerEvent) * seconds)}
      >
        <canvas ref={canvas} aria-hidden="true" hidden={!!empty} />
        {!empty && (
          <span className="wave-scale digits" style={{ top: halves(waveHeight)[0] }} aria-hidden="true">
            -6 dB
          </span>
        )}
        {percent > 0 && <i className="wave-part" style={{ width: percent + "%" }} />}
        {preview.listening && <i ref={head} className="wave-head" />}
        {outline && at !== undefined && (
          <>
            <i className="wave-cross" style={{ translate: at * width + "px" }} />
            <span className="wave-reading digits" style={{ left: clamp(at * width, 92, width - 92) }}>
              <b>{showTime(time)}</b> bar {bar}.{beat}
              <span>
                L {showDb(toDb(left))} R {showDb(toDb(right))} dB
              </span>
            </span>
          </>
        )}
        {empty && <p>{empty}</p>}
      </div>
      <div className="wave-times digits" aria-hidden="true">
        {width > 0 &&
          !empty &&
          moments(seconds, width).map((moment) => (
            <span key={moment} style={{ left: (moment / seconds) * 100 + "%" }}>
              {showTime(moment, moment % 1 ? 1 : 0)}
            </span>
          ))}
        {!empty && <span className="wave-end">{showTime(seconds)}</span>}
      </div>
    </div>
  )
}
const peakOf = ({ left, right }: Outline) => Math.max(left.reduce(most, 0), right.reduce(most, 0))
const most = (a: number, b: number) => Math.max(a, b)
