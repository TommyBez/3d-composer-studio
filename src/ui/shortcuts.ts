import { useEffect } from "react"
import { useApp } from "./workspace.ts"

// Where the keys write or choose something.
const fields =
  "textarea, select, input:not([type=range], [type=checkbox], [type=radio], [type=file]), [contenteditable]"
export const takesLetters = (target: EventTarget | null) =>
  target instanceof Element && target.matches(fields)
// What the space bar presses.
const buttons = "button, summary, a, input[type=checkbox], input[type=radio], input[type=file]"

// What is open over the studio, and closes with Escape by itself. A tip is not.
export const openLayer = () => document.querySelector("dialog[open], [popover=auto]:popover-open")

// A keyboard with another alphabet has the shortcuts where Latin letters are
// printed on it too.
const letterOf = ({ key, code }: KeyboardEvent) =>
  (key.length === 1 && key > "\x7f" && /^Key(.)$/.exec(code)?.[1].toLowerCase()) || key.toLowerCase()

// The keys that work anywhere in the studio. A panel that has a use of its own
// for one of them prevents its default action.
export function useShortcuts() {
  const { studio: s, ui } = useApp()
  useEffect(() => {
    const command: Record<string, (e: KeyboardEvent) => void> = {
      k: () => document.querySelector<HTMLElement>("#request")?.focus(),
      z: (e) => s.undo(e.shiftKey),
      y: () => s.undo(true),
    }
    const record = (target: "lead" | "vocal") => () =>
      s.locked ? s.recorder.finish() : void s.recorder.begin(target)
    const plain: Record<string, () => void> = {
      m: () => !s.locked && void s.listen(),
      h: record("lead"),
      v: record("vocal"),
      f: () => s.toggleProjection(),
      c: () => s.setMetronome(!s.engine.metronome),
      l: s.toggleCycle,
      // On the start page there is nothing to play yet.
      k: () => !s.locked && (ui.begun || !s.isNew) && ui.set({ keys: !ui.keys }),
      home: () => !s.locked && s.engine.seek(),
      "?": () => ui.open("help"),
    }
    // One step back at a time. Returns whether there was one.
    function escape() {
      const { recorder } = s
      if (recorder.listening || recorder.opening || s.locked) recorder.cancel()
      else if (s.working || recorder.analysing) s.abortCommands()
      else if (s.projection) s.toggleProjection()
      else if (ui.view === "stage") ui.set({ view: "studio" })
      else return false
      return true
    }
    // Whoever clicks a button leaves the focus there, and with the space bar
    // means to play. It presses the button for those who came with the keyboard.
    let pointing = false
    const pointed = () => (pointing = true)
    const walked = ({ key }: KeyboardEvent) => /^(Tab|Arrow|Enter)/.test(key) && (pointing = false)
    const pressable = (target: Element) => target.closest(pointing ? "[role=menu] :is(button, a)" : buttons)
    function choose(e: KeyboardEvent, target: Element) {
      const key = letterOf(e)
      if (e.metaKey || e.ctrlKey) {
        const run = command[key]
        if (!run || e.altKey) return
        // Text has its own undo, a list has none.
        if (key !== "k" && takesLetters(target) && !target.matches("select")) return
        // Behind a window one would change what cannot be seen.
        if (ui.dialog && !(key !== "k" && ui.dialog === "song")) return
        return () => run(e)
      }
      if (e.altKey || takesLetters(target)) return
      if (key === " ") return pressable(target) ? undefined : s.toggle
      // To those who came with the keyboard it is the least of a slider.
      if (key === "home" && !pointing && target.matches("input[type=range]")) return
      return openLayer() ? undefined : plain[key]
    }
    function pressed(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || !(e.target instanceof Element)) return
      if (e.key === "Escape") {
        if (!e.repeat && !takesLetters(e.target) && !openLayer() && escape()) e.preventDefault()
        return
      }
      const run = choose(e, e.target)
      if (!run) return
      e.preventDefault()
      if (!e.repeat) run()
    }
    window.addEventListener("pointerdown", pointed, true)
    window.addEventListener("keydown", walked, true)
    window.addEventListener("keydown", pressed)
    return () => {
      window.removeEventListener("pointerdown", pointed, true)
      window.removeEventListener("keydown", walked, true)
      window.removeEventListener("keydown", pressed)
    }
  }, [s, ui])
}
