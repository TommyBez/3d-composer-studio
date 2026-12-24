import { memo, type PointerEvent, type Ref } from "react"
import { clamp } from "../../../music/theory.ts"
import type { Studio } from "../../../studio.ts"
import { drag } from "../../pointer.ts"
import { useApp } from "../../workspace.ts"
import { rulerHeight } from "./paint.ts"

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

// A drawing of the bars. The ruler of the arrangement is the one for the keyboard
// and for assistive technology.
export const Ruler = memo(function Ruler({
  beats,
  bar,
  width,
  beatAt,
  sought,
  ruler,
  bars,
  mark,
}: {
  beats: number
  bar: number
  width: number
  beatAt: BeatAt
  sought?: (beat: number) => void
  ruler: Ref<HTMLCanvasElement>
  // What moves with the page, and the stretch under the pointer in it.
  bars?: Ref<HTMLDivElement>
  mark?: Ref<HTMLElement>
}) {
  const { studio: s } = useApp()
  return (
    <div
      className="notes-ruler"
      aria-hidden="true"
      onPointerDown={seeking(s, { bar, beats, beatAt, sought })}
    >
      <canvas ref={ruler} style={{ width, height: rulerHeight }} />
      {mark && (
        <div ref={bars}>
          <i ref={mark} className="mark" hidden />
        </div>
      )}
    </div>
  )
})
