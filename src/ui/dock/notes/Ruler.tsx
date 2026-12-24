import { memo, type PointerEvent } from "react"
import { clamp } from "../../../music/theory.ts"
import type { Studio } from "../../../studio.ts"
import { drag } from "../../pointer.ts"
import { useApp } from "../../workspace.ts"

type Place = { clientX: number }
// Called at every press, so that it can look where the page is.
type BeatAt = (place: Place) => number

// A press moves the music there, and along with the pointer.
export function seeking(
  s: Studio,
  {
    bar,
    beats,
    beatAt,
    sought,
  }: { bar: number; beats: number; beatAt: BeatAt; sought?: (at: number) => void },
) {
  // The closer one looks, the finer the steps.
  const fine = bar > 360 ? 4 : bar > 110 ? 1 : 0.5
  const seek = (place: Place) => {
    const at = clamp(Math.floor(beatAt(place) * fine + 0.25) / fine, 0, beats - 0.25)
    s.engine.seek(at)
    sought?.(at)
  }
  return (e: PointerEvent) => {
    if (e.button || s.locked) return
    const { playing } = s
    seek(e)
    // While it plays, only the last point is worth hearing.
    drag(e, {
      move: (_dx, _dy, event) => {
        if (!playing) seek(event)
      },
      end: (event, cancelled) => {
        if (playing && !cancelled && Math.abs(event.clientX - e.clientX) > 3) seek(event)
      },
    })
  }
}

// Bars and chords. The ruler of the arrangement is the one for the keyboard and
// for assistive technology.
export const Ruler = memo(function Ruler({
  progression,
  bar,
  beatAt,
  sought,
  bars,
  mark,
}: {
  progression: string[]
  bar: number
  beatAt: BeatAt
  sought?: (beat: number) => void
  bars?: (node: HTMLElement | null) => void
  mark?: (node: HTMLElement | null) => void
}) {
  const { studio: s } = useApp()
  const every = [1, 2, 4, 8].find((n) => n * bar >= 30) ?? 8
  return (
    <div
      className="notes-ruler"
      aria-hidden="true"
      onPointerDown={seeking(s, { bar, beats: progression.length * 4, beatAt, sought })}
    >
      <div ref={bars}>
        {mark && <i ref={mark} className="mark" hidden />}
        {progression.map((chord, i) => (
          <span key={i} className={i && progression[i - 1] === chord ? "same" : ""}>
            <b className="digits">{i % every ? "" : i + 1}</b>
            {bar >= 58 && <em className="cut">{chord}</em>}
          </span>
        ))}
      </div>
    </div>
  )
})
