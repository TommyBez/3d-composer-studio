import { useEffect, useRef } from "react"

// The keys of a dialog, wherever the focus is. A button gives it up when it is
// clicked, and a letter that nobody takes is a shortcut of the song behind:
// this comes after the controls of the dialog and before those shortcuts.
export function useKeys(press: (e: KeyboardEvent) => void) {
  const latest = useRef(press)
  useEffect(() => {
    latest.current = press
  })
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (!e.defaultPrevented && !e.isComposing) latest.current(e)
    }
    document.addEventListener("keydown", keys)
    return () => document.removeEventListener("keydown", keys)
  }, [])
}
