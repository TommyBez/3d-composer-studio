import { useState, type KeyboardEvent, type PointerEvent } from "react"
import type { Section } from "../../music/section.ts"
import { clamp, plural } from "../../music/theory.ts"
import { drag } from "../pointer.ts"
import { useApp, useStore } from "../workspace.ts"

const inBeats = (first: number, end: number): Section => ({ from: first * 4, to: end * 4 })

// The bars that are repeated, along the top edge of the ruler: dragging draws
// them, by the middle they move and by the ends they stretch. A click on them
// turns them on and off. What is dragged is heard once it is let go.
export function Cycle({ bars, bar, seek }: { bars: number; bar: number; seek: (beat: number) => void }) {
  const { studio: s } = useApp()
  const { section, cycling, locked } = useStore(s, (s) => ({
    section: s.engine.section,
    cycling: s.engine.cycling,
    locked: s.locked,
  }))
  const [draft, setDraft] = useState<Section>()
  const shown = draft ?? section
  const on = !!draft || cycling

  function stretched({ from, to }: Section, part: string | undefined, by: number) {
    const [first, end] = [from / 4, to / 4]
    if (part === "from") return inBeats(clamp(first + by, 0, end - 1), end)
    if (part === "to") return inBeats(first, clamp(end + by, first + 1, bars))
    const shift = clamp(by, -first, bars - end)
    return inBeats(first + shift, end + shift)
  }
  function press(e: PointerEvent<HTMLElement>) {
    if (e.button || locked) return
    const part = (e.target as HTMLElement).dataset.part
    const at = (e.clientX - e.currentTarget.getBoundingClientRect().left) / bar
    const barAt = (dx: number) => clamp(Math.floor(at + dx / bar), 0, bars - 1)
    function drawn(dx: number) {
      if (part && section) return stretched(section, part, Math.round(dx / bar))
      const [one, two] = [barAt(0), barAt(dx)]
      return inBeats(Math.min(one, two), Math.max(one, two) + 1)
    }
    let moved = false
    drag(e, {
      move(dx) {
        moved ||= Math.abs(dx) > 3
        if (moved) setDraft(drawn(dx))
      },
      end(last, cancelled) {
        setDraft(undefined)
        if (cancelled) return
        if (moved) s.engine.repeat(drawn(last.clientX - e.clientX))
        else if (part) s.engine.repeat(section, !cycling)
        else seek(at * 4)
      },
    })
  }
  function step(e: KeyboardEvent, part: string) {
    const by = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key]
    if (!by || !section || locked) return
    e.preventDefault()
    s.engine.repeat(stretched(section, part, by), cycling)
  }
  return (
    <div className="cycle" onPointerDown={press} data-tip={section ? undefined : "Drag to repeat some bars"}>
      {shown && (
        <div
          className={"cycle-band" + (on ? " on" : "")}
          style={{ left: (shown.from / 4) * bar, width: ((shown.to - shown.from) / 4) * bar }}
          data-part="all"
          data-tip={`Bars ${shown.from / 4 + 1}–${shown.to / 4} · ${plural((shown.to - shown.from) / 4, "bar")}`}
        >
          {(["from", "to"] as const).map((part) => (
            <span
              key={part}
              data-part={part}
              role="slider"
              tabIndex={0}
              aria-label={part === "from" ? "First repeated bar" : "Last repeated bar"}
              aria-valuemin={1}
              aria-valuemax={bars}
              aria-valuenow={shown[part] / 4 + (part === "from" ? 1 : 0)}
              aria-disabled={locked}
              onKeyDown={(e) => step(e, part)}
            />
          ))}
        </div>
      )}
    </div>
  )
}

// The same bars, over all the tracks.
export function CycleArea({ bar }: { bar: number }) {
  const { studio: s } = useApp()
  const { section } = useStore(s, (s) => ({ section: s.engine.cycling ? s.engine.section : undefined }))
  if (!section) return null
  const { from, to } = section
  return (
    <div
      className="cycle-area"
      style={{ width: ((to - from) / 4) * bar, transform: `translateX(${(from / 4) * bar}px)` }}
    />
  )
}
