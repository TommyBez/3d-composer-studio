import type { MouseEvent } from "react"

// Some people press everything twice. When the first press has already led
// somewhere else, the second one would land on whatever has come in its place.
const events = ["pointerdown", "mousedown", "click", "dblclick"] as const
export function singlePress({ detail, clientX, clientY }: MouseEvent) {
  // With the keyboard nothing is pressed by accident.
  if (!detail) return
  function drop(e: globalThis.MouseEvent) {
    if (Math.hypot(e.clientX - clientX, e.clientY - clientY) > 8) return
    e.preventDefault()
    e.stopImmediatePropagation()
  }
  for (const name of events) window.addEventListener(name, drop, true)
  setTimeout(() => {
    for (const name of events) window.removeEventListener(name, drop, true)
  }, 500)
}
