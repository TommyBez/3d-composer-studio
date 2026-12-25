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

// The line that follows the music. The browser carries it along by itself: each
// step made here would have it go through all the layers of the page again. It
// is only put back in time when it has drifted from the sound.
type Path = { beats: number; bpm: number; from: number; to: number }
export class Runner {
  private readonly element: HTMLElement
  private run?: Animation
  private path = ""
  private late = 0

  constructor(element: HTMLElement) {
    this.element = element
  }

  // Where it is now, and where it goes in a loop.
  move(beat: number, { beats, bpm, from, to }: Path, playing: boolean) {
    const { element } = this
    if (!playing) {
      this.run?.cancel()
      this.run = undefined
      const transform = `translateX(${(from + (beat / beats) * (to - from)).toFixed(1)}px)`
      if (element.style.transform !== transform) element.style.transform = transform
      return
    }
    const lap = (beats * 60_000) / bpm
    const now = (beat * 60_000) / bpm
    const path = [lap, from, to].join()
    if (!this.run || path !== this.path) {
      this.run?.cancel()
      this.run = element.animate(
        { transform: [from, to].map((x) => `translateX(${x}px)`) },
        {
          duration: lap,
          iterations: Infinity,
        },
      )
      this.path = path
    } else {
      // The clock of the sound goes by leaps of some milliseconds: what counts
      // is how late it is on average.
      const shown = +this.run.currentTime! % lap
      const late = now - shown - Math.round((now - shown) / lap) * lap
      this.late += (late - this.late) * 0.1
      if (Math.abs(late) < 50 && Math.abs(this.late) < 6) return
    }
    this.run.currentTime = now
    this.late = 0
  }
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
