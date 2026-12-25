import { useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react"
import { clamp } from "../../../music/theory.ts"
import { faderGain, faderPosition, fromDb, showDb, toDb } from "../../levels.ts"
import { drag } from "../../pointer.ts"
import { marks, travel } from "./meter.ts"

const steps = 200
// Under this level the arrows go down to silence, and up from there.
const quiet = -60
// Fine enough for a tenth of a dB, however low.
const rounded = (gain: number) => +clamp(gain, 0, 1).toFixed(6)
const place = (db: number) => ({ "--at": travel(db).toFixed(3) }) as CSSProperties

// A cap on a rail. It moves with the pointer from wherever it is taken, so
// that touching it never changes the mix.
export function Fader({
  label,
  gain,
  usual,
  change,
  disabled,
}: {
  label: string
  gain: number
  // Where a double click returns.
  usual: number
  change: (gain: number) => void
  disabled: boolean
}) {
  const latest = useRef(gain)
  useLayoutEffect(() => {
    latest.current = gain
  })
  const [held, setHeld] = useState(false)
  const position = faderPosition(gain)
  function set(next: number) {
    const clean = rounded(next)
    if (clean === latest.current) return
    latest.current = clean
    change(clean)
  }
  function nudge(by: number) {
    const db = toDb(latest.current) + by
    set(db >= quiet ? fromDb(db) : by > 0 ? fromDb(quiet) : 0)
  }
  function press(e: PointerEvent<HTMLElement>) {
    if (disabled || e.button) return
    const { currentTarget: element } = e
    element.querySelector("input")!.focus({ preventScroll: true })
    const length = element.querySelector(".rail")!.clientHeight
    // Beyond the ends it goes on counting: the cap waits for the pointer there.
    let at = faderPosition(latest.current)
    let last = 0
    // A finger that swipes the console sideways must not touch the mix.
    let sure = e.pointerType === "mouse"
    setHeld(true)
    drag(e, {
      move(dx, dy, { shiftKey }) {
        if (!sure) {
          sure = Math.abs(dy) > Math.max(4, Math.abs(dx))
          last = dy
          return
        }
        at += ((last - dy) / length) * (shiftKey ? 0.2 : 1)
        last = dy
        set(faderGain(at))
      },
      end: () => setHeld(false),
    })
  }
  return (
    <label
      className={"fader" + (held ? " held" : "") + (disabled ? " disabled" : "")}
      style={{ "--at": position } as CSSProperties}
      onPointerDown={press}
      // The press would move the focus from the input to the page.
      onMouseDown={(e) => e.preventDefault()}
      onDoubleClick={() => !disabled && set(usual)}
      onClick={(e) => e.preventDefault()}
    >
      <input
        type="range"
        className="unseen"
        aria-label={label}
        aria-orientation="vertical"
        aria-valuetext={showDb(toDb(gain)) + " dB"}
        min={0}
        max={steps}
        step={1}
        value={Math.round(position * steps)}
        disabled={disabled}
        onChange={(e) => set(faderGain(clamp(e.currentTarget.valueAsNumber / steps, 0, 1)))}
        onKeyDown={(e) => {
          const way = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key]
          if (!way) return
          e.preventDefault()
          nudge(way * (e.shiftKey ? 0.1 : 0.5))
        }}
      />
      <span className="rail">
        {marks.map((db) => (
          <u key={db} style={place(db)} />
        ))}
        <i className="cap" />
      </span>
      <span className="scale digits" aria-hidden="true">
        {marks.map((db) => (
          <i key={db} style={place(db)}>
            {-db}
          </i>
        ))}
      </span>
    </label>
  )
}

// The same level as a figure, for whoever knows which one it has to be.
export function LevelField({
  label,
  gain,
  change,
  disabled,
}: {
  label: string
  gain: number
  change: (gain: number) => void
  disabled: boolean
}) {
  // What is being typed, until it is confirmed.
  const [text, setText] = useState<string>()
  function confirm() {
    if (text === undefined) return
    setText(undefined)
    const db = /inf|∞/i.test(text) ? -Infinity : Number.parseFloat(text.replace(",", "."))
    if (!Number.isNaN(db)) change(rounded(fromDb(db)))
  }
  return (
    <input
      aria-label={label}
      data-tip="Level of the fader. Press to type it"
      className="level-field digits"
      autoComplete="off"
      disabled={disabled}
      value={text ?? showDb(toDb(gain))}
      onClick={(e) => e.currentTarget.select()}
      onChange={(e) => setText(e.target.value)}
      onBlur={confirm}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur()
        else if (e.key === "Escape") {
          e.stopPropagation()
          setText(undefined)
          requestAnimationFrame(() => (document.activeElement as HTMLElement | null)?.blur())
        }
      }}
    />
  )
}
