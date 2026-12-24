import type { KeyboardEvent } from "react"
import type { Editor } from "./editor.ts"
import type { Page } from "./page.ts"

// The keys of the editor while it has the focus. The others, first of all the
// space bar, reach the transport.
export function keyPressed(editor: Editor, page: Page, e: KeyboardEvent<HTMLElement>) {
  const command = e.metaKey || e.ctrlKey
  const { shiftKey: shift, key } = e
  if (e.altKey) return
  // Held down, the space bar would scroll the page.
  if (key === " " && e.repeat) return e.preventDefault()
  const run = command ? commands[key.toLowerCase()] : (moves[key] ?? tools[key.toLowerCase()])
  if (!run || (command && shift)) return
  if (!free.has(key) && editor.refuse()) return e.preventDefault()
  // An Escape that has nothing to do here belongs to the studio.
  if (run(editor, shift, page) === false) return
  e.preventDefault()
  page.ghost.hidden = true
  // The key and the ruler show where one is, as they do for the pointer.
  const [note] = editor.selected
  page.name(note ?? (editor.typing ? { ...editor.cursor, length: 1 / editor.per } : undefined))
}

type Run = (editor: Editor, shift: boolean, page: Page) => unknown
// What changes nothing in the song.
const free = new Set(["Escape", ",", ".", "a", "b", "c"])
const moves: Record<string, Run> = {
  ArrowLeft: (editor, shift) => (shift ? editor.resize(-1) : editor.nudge(-1, 0)),
  ArrowRight: (editor, shift) => (shift ? editor.resize(1) : editor.nudge(1, 0)),
  ArrowUp: (editor, shift) => editor.nudge(0, shift && editor.pitched ? -12 : -1),
  ArrowDown: (editor, shift) => editor.nudge(0, shift && editor.pitched ? 12 : 1),
  Enter: (editor) => editor.enter(),
  ",": (editor) => editor.walk(-1),
  ".": (editor) => editor.walk(1),
  Delete: (editor) => editor.remove(),
  Backspace: (editor) => editor.remove(),
  Escape(editor, _shift, page) {
    // In the middle of a drag it puts everything back.
    if (page.gesture) return page.gesture.cancel()
    if (!editor.selected.size) return false
    editor.select([])
    editor.say("Nothing selected")
  },
}
const tools: Record<string, Run> = {
  b: (editor) => editor.set({ tool: editor.tool === "draw" ? "select" : "draw" }),
  q: (editor) => editor.quantize(),
}
const commands: Record<string, Run> = {
  a: (editor) => editor.selectAll(),
  c: (editor) => editor.copy(),
  x: (editor) => editor.cut(),
  v: (editor) => editor.paste(),
  d: (editor) => editor.duplicate(),
}
