import { useRef } from "react"
import { useFrames } from "../frames.ts"
import { useApp } from "../workspace.ts"

// The last moments of the microphone, newest first.
export function MicLevel({ count }: { count: number }) {
  const { studio } = useApp()
  const element = useRef<HTMLSpanElement>(null)
  const state = useRef({ levels: [] as number[], next: 0 })
  useFrames((now) => {
    const own = state.current
    if (now < own.next || !element.current) return
    own.next = now + 38
    own.levels = [studio.recorder.level, ...own.levels.slice(0, count - 1)]
    own.levels.forEach((level, i) => {
      const bar = element.current!.children[i] as HTMLElement
      bar.style.transform = "scaleY(" + Math.max(0.1, level).toFixed(2) + ")"
    })
  }, true)
  return (
    <span ref={element} className="mic-level" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <i key={i} />
      ))}
    </span>
  )
}
