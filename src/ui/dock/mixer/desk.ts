import { useLayoutEffect, useState, type KeyboardEvent } from "react"
import type { Meters } from "../../../audio/meters.ts"
import type { Studio } from "../../../studio.ts"
import { useMeters } from "../../shell/meters.ts"
import { useApp, useStore } from "../../workspace.ts"

// The colour of a track that cannot be heard.
export const asleep = "#5d5c68"

// Rewriting the same text would lay the page out again on every frame.
export function write(element: HTMLElement | null, text: string) {
  if (element && element.textContent !== text) element.textContent = text
}

// The native inputs under knobs and faders keep every key for themselves, but
// a hand on a fader still wants to play, pause and take back.
export const deskKeys = (s: Studio) => (e: KeyboardEvent) => {
  if (!(e.target instanceof HTMLInputElement) || e.target.type !== "range" || e.repeat) return
  if (e.key === " ") s.toggle()
  else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") s.undo(e.shiftKey)
  else return
  e.preventDefault()
}

// The song each set of meters has listened to last.
const measured = new WeakMap<Meters, string | undefined>()

// Measures while the music plays, and tells whether the figures are about the
// song that is open: they stay as they are when another one takes its place.
export function useMeasured() {
  const { studio: s } = useApp()
  const { meters } = s.engine
  const { playing, song } = useStore(s, (s) => ({ playing: s.playing, song: s.project.id }))
  useMeters(playing)
  useLayoutEffect(() => {
    if (playing) measured.set(meters, song)
  }, [meters, playing, song])
  return playing || (measured.has(meters) && measured.get(meters) === song)
}

// What has just been downloaded is rendered in slices of a few milliseconds
// between the frames. With the song playing on a busy machine this takes
// seconds: a panel that opens empty and fills itself does it in one go.
export function useAtOnce() {
  const [ready, setReady] = useState(false)
  useLayoutEffect(() => setReady(true), [])
  return ready
}
