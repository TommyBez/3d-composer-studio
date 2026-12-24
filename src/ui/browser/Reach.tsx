import { memo, useRef, useState, type CSSProperties, type PointerEvent } from "react"
import { entry, type SynthSound } from "../../music/catalog.ts"
import { clamp, mod, noteName } from "../../music/theory.ts"
import { drag } from "../pointer.ts"
import { strokes } from "./sounds.ts"

const [first, last] = [21, 108]
const wide = 7
const height = 36
const sharp = { width: 4, height: 22 }
const isSharp = (pitch: number) => [1, 3, 6, 8, 10].includes(mod(pitch, 12))
const keys = Array.from({ length: last - first + 1 }, (_, i) => first + i)
const left = new Map<number, number>()
keys.reduce((x, pitch) => {
  left.set(pitch, isSharp(pitch) ? x - sharp.width / 2 - 0.5 : x)
  return isSharp(pitch) ? x : x + wide
}, 0)
const width = 52 * wide - 1

const shape = (pitches: number[]) =>
  pitches
    .map((pitch) => {
      const [w, h] = isSharp(pitch) ? [sharp.width, sharp.height] : [wide - 1, height]
      return `M${left.get(pitch)} 0h${w}v${h - 1}q0 1-1 1h${2 - w}q-1 0-1-1z`
    })
    .join("")
const whites = shape(keys.filter((pitch) => !isSharp(pitch)))
const sharps = shape(keys.filter(isSharp))

type Props = { sound: SynthSound; strike: (pitch: number) => void }

// What an instrument can play, and a way to try it: the keys it has on a
// piano, or its pieces. The arrows walk them, and each one is heard.
export const Reach = memo(function Reach({ sound, strike }: Props) {
  const { range } = entry(sound)
  return range ? (
    <Piano key={sound} low={range[0]} high={range[1]} strike={strike} />
  ) : (
    <Pieces key={sound} pieces={strokes(sound)} strike={strike} />
  )
})

function Piano({ low, high, strike }: { low: number; high: number; strike: Props["strike"] }) {
  const [pitch, setPitch] = useState(() => clamp(60, low, high))
  const [down, setDown] = useState(false)
  const svg = useRef<SVGSVGElement>(null)
  const heard = keys.filter((key) => key >= low && key <= high)
  function play(next: number) {
    setPitch(next)
    strike(next)
  }
  function press(e: PointerEvent) {
    if (e.button) return
    const box = svg.current!.getBoundingClientRect()
    const at = ({ clientX, clientY }: { clientX: number; clientY: number }) => {
      const x = ((clientX - box.left) / box.width) * width
      const y = ((clientY - box.top) / box.height) * height
      const under = (key: number, w: number) => x >= left.get(key)! && x < left.get(key)! + w
      return (
        (y < sharp.height && heard.find((key) => isSharp(key) && under(key, sharp.width))) ||
        heard.find((key) => !isSharp(key) && under(key, wide))
      )
    }
    let current = at(e)
    if (!current) return
    setDown(true)
    play(current)
    drag(e, {
      move(_dx, _dy, event) {
        const next = at(event)
        if (next && next !== current) play((current = next))
      },
      end: () => setDown(false),
    })
  }
  return (
    <div
      className={"browser-reach" + (down ? " down" : "")}
      role="slider"
      tabIndex={0}
      aria-label="Try a note"
      aria-valuemin={low}
      aria-valuemax={high}
      aria-valuenow={pitch}
      aria-valuetext={noteName(pitch)}
      onPointerDown={press}
      onKeyDown={(e) => {
        const step = { ArrowRight: 1, ArrowLeft: -1, ArrowUp: 12, ArrowDown: -12, Home: -99, End: 99 }[e.key]
        if (!step) return
        e.preventDefault()
        play(clamp(pitch + step, low, high))
      }}
    >
      <svg ref={svg} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
        <path className="white" d={whites} />
        <path className="white lit" d={shape(heard.filter((key) => !isSharp(key)))} />
        {!isSharp(pitch) && <path className="struck" d={shape([pitch])} />}
        <path className="black" d={sharps} />
        <path className="black lit" d={shape(heard.filter(isSharp))} />
        {isSharp(pitch) && <path className="struck" d={shape([pitch])} />}
      </svg>
    </div>
  )
}

function Pieces({ pieces, strike }: { pieces: [number, string][]; strike: Props["strike"] }) {
  const [at, setAt] = useState(0)
  function play(next: number) {
    setAt(next)
    strike(pieces[next][0])
  }
  return (
    <div
      className={"browser-reach browser-pieces" + (pieces.length > 7 ? " many" : "")}
      role="slider"
      tabIndex={0}
      aria-label="Try a piece"
      aria-valuemin={1}
      aria-valuemax={pieces.length}
      aria-valuenow={at + 1}
      aria-valuetext={pieces[at][1]}
      style={{ "--columns": Math.min(7, pieces.length) } as CSSProperties}
      onKeyDown={(e) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
        if (!step) return
        e.preventDefault()
        play(mod(at + step, pieces.length))
      }}
    >
      {pieces.map(([hit, name], i) => (
        <span key={hit} className={i === at ? "struck" : ""} onPointerDown={(e) => !e.button && play(i)}>
          {name}
        </span>
      ))}
    </div>
  )
}
