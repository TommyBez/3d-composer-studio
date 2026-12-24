import { memo, useRef, type PointerEvent } from "react"
import type { TrackId } from "../../../music/session.ts"
import { noteName } from "../../../music/theory.ts"
import type { Studio } from "../../../studio.ts"
import { drag } from "../../pointer.ts"
import { highest, lowest, pieceName } from "./editing.ts"

// Plays what is under the pointer for as long as it is held, sliding as well.
export function usePlaying(s: Studio, id: TrackId) {
  const held = useRef<{ pitch: number; element: Element }>(undefined)
  function press(target: Element | null) {
    const element = target?.closest("[data-pitch]") ?? undefined
    if (element === held.current?.element) return
    lift()
    if (!element) return
    const pitch = Number((element as HTMLElement).dataset.pitch)
    held.current = { pitch, element }
    element.setAttribute("data-held", "")
    s.engine.press(id, pitch, 0.8)
  }
  function lift() {
    if (!held.current) return
    held.current.element.removeAttribute("data-held")
    s.engine.lift(id, held.current.pitch)
    held.current = undefined
  }
  return (e: PointerEvent<HTMLElement>) => {
    if (e.button || s.locked) return
    const side = e.currentTarget
    press(e.target as Element)
    drag(e, {
      move(_dx, _dy, event) {
        const under = document.elementFromPoint(event.clientX, event.clientY)
        press(side.contains(under) ? under : null)
      },
      end: lift,
    })
  }
}

// The white keys of an octave share its height as they do on a real keyboard:
// three over the first five semitones, four over the other seven.
const whites = [0, 2, 4, 5, 7, 9, 11]
const blacks = [1, 3, 6, 8, 10]
const placeOf = (key: number) => (key < 3 ? [(key * 5) / 3, 5 / 3] : [5 + ((key - 3) * 7) / 4, 7 / 4])

export const Keyboard = memo(function Keyboard({ range }: { range?: readonly [number, number] }) {
  const octaves = Array.from({ length: (highest - lowest + 1) / 12 }, (_, i) => highest - 11 - i * 12)
  const far = (pitch: number) => (range && (pitch < range[0] || pitch > range[1]) ? "" : undefined)
  return octaves.map((c) => (
    <div key={c} className="octave">
      {whites.map((step, i) => {
        const [bottom, height] = placeOf(i)
        return (
          <i
            key={step}
            data-pitch={c + step}
            data-far={far(c + step)}
            style={{ bottom: `calc(var(--row) * ${bottom})`, height: `calc(var(--row) * ${height})` }}
          >
            {step ? "" : noteName(c)}
          </i>
        )
      })}
      {blacks.map((step) => (
        <i
          key={step}
          className="black"
          data-pitch={c + step}
          data-far={far(c + step)}
          style={{ bottom: `calc(var(--row) * ${step})`, height: "var(--row)" }}
        />
      ))}
    </div>
  ))
})

export const Pieces = memo(function Pieces({
  rows,
  press,
}: {
  rows: readonly number[]
  press: (pitch: number) => void
}) {
  return rows.map((pitch) => (
    <button
      key={pitch}
      type="button"
      tabIndex={-1}
      data-pitch={pitch}
      // The pointer has already played it, a click without one comes from a reader.
      onClick={(e) => !e.detail && press(pitch)}
    >
      <span className="cut">{pieceName(pitch)}</span>
    </button>
  ))
})
