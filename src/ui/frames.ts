import { useEffect, useLayoutEffect, useRef } from "react"

// One loop for everything that moves on the page, asleep when nothing does.
type Draw = (now: number, elapsed: number) => void
const draws = new Set<Draw>()
let request = 0
let last = 0
function loop(now: number) {
  request = draws.size ? requestAnimationFrame(loop) : 0
  const elapsed = Math.min(100, now - last)
  last = now
  for (const draw of draws) draw(now, elapsed)
}
export function animate(draw: Draw) {
  draws.add(draw)
  if (!request) {
    last = performance.now()
    request = requestAnimationFrame(loop)
  }
  return () => {
    draws.delete(draw)
  }
}

// Text that changes many times a second. It stays in the same node, because a new
// one would lay out again everything around it, and so would the same words.
export function write(element: Element | null, text: string) {
  const node = element?.firstChild as Text | null | undefined
  if (!node) element?.append(text)
  else if (node.data !== text) node.data = text
}

// Draws after every render and, while active, on every frame. Once inactive it
// goes on for as long as `draw` returns true: a needle falls to rest.
export function useFrames(draw: (now: number, elapsed: number) => unknown, active: boolean) {
  const latest = useRef(draw)
  const state = useRef<{ active: boolean; stop?: () => void }>({ active })
  useLayoutEffect(() => {
    latest.current = draw
    draw(performance.now(), 0)
  })
  useEffect(() => {
    const own = state.current
    own.active = active
    if (!active) return
    own.stop ??= animate((now, elapsed) => {
      if (latest.current(now, elapsed) || own.active) return
      own.stop?.()
      own.stop = undefined
    })
  }, [active])
  useEffect(() => {
    const own = state.current
    return () => {
      own.stop?.()
      own.stop = undefined
    }
  }, [])
}
