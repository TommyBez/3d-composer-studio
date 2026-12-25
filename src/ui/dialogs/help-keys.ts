// What the keyboard and the pointer do, in the order one learns it. The keys are
// separated by spaces, what the pointer does is in small letters.
export type Shortcut = [what: string, keys: string]
export type Shortcuts = { title: string; rows: Shortcut[]; note?: string }

const apple = /Mac|iP(hone|ad|od)/.test(navigator.platform)

export const studioKeys: Shortcuts[] = [
  {
    title: "Studio",
    rows: [
      ["Play or pause", "Space"],
      ["Back to the start", "Home"],
      ["Metronome", "C"],
      ["Repeat some bars, or stop", "L"],
      ["Write a request", "⌘ K"],
      ["Speak a request", "M"],
      ["Hum a melody", "H"],
      ["Record your voice", "V"],
      ["Undo", "⌘ Z"],
      ["Redo", "⇧ ⌘ Z"],
      ["Full screen", "F"],
      ["Zoom the arrangement", "⌘ wheel"],
      ["Stop, cancel or close", "Esc"],
      ["This help", "?"],
    ],
  },
  {
    title: "Play by hand",
    rows: [
      ["Open the keys", "K"],
      ["Close the keys", "Esc"],
      ["Play the selected track", "A … L"],
      ["Octave lower, higher", "Z X"],
      ["Softer, louder", "C V"],
    ],
    note: "While the keys are open the letters are notes, not shortcuts.",
  },
  {
    title: "Knobs and faders",
    rows: [
      ["Fine adjustment", "⇧ drag"],
      ["Reset", "double click"],
    ],
  },
]

export const noteKeys: Shortcuts[] = [
  {
    title: "Note editor",
    rows: [
      ["Move in time and pitch", "← → ↑ ↓"],
      ["Move by an octave", "⇧ ↑ ↓"],
      ["Shorter, longer", "⇧ ← →"],
      ["Previous, next note", ", ."],
      ["Add a note at the cursor", "Enter"],
      ["Remove", "Delete"],
      ["Select all", "⌘ A"],
      ["Cut, copy, paste", "⌘ X C V"],
      ["Duplicate", "⌘ D"],
      ["Draw or select", "B"],
      ["Move to the grid", "Q"],
      ["Clear the selection", "Esc"],
    ],
  },
  {
    title: "Notes with the pointer",
    rows: [
      ["Add a note", "click"],
      ["Remove", "double or right click"],
      ["Change the length", "drag an edge"],
      ["Select an area", "⇧ drag"],
      ["Add to the selection", "⇧ click"],
      ["Copy", apple ? "⌥ drag" : "⌘ drag"],
      ["Ignore the grid", apple ? "⌘ drag" : "⌥ drag"],
      ["Velocity in fine steps", "⇧ drag a stem"],
      ["Zoom", "⌘ wheel"],
      ["Taller rows", "⌥ wheel"],
    ],
  },
]

const elsewhere: Record<string, string> = { "⌘": "Ctrl", "⇧": "Shift", "⌥": "Alt" }
const words: Record<string, string> = {
  "⌘": apple ? "Command" : "Control",
  "⇧": "Shift",
  "⌥": apple ? "Option" : "Alt",
  "←": "Left",
  "→": "Right",
  "↑": "Up",
  "↓": "Down",
  ",": "Comma",
  ".": "Full stop",
  "?": "Question mark",
  "…": "to",
}
type Cap = { text: string; key: boolean }
// With the names and the order that are usual on this computer.
export function caps(keys: string): Cap[] {
  const local = apple ? keys : keys.replace("⇧ ⌘", "⌘ ⇧")
  return local
    .split(" ")
    .map((key) => ({ text: (!apple && elsewhere[key]) || key, key: !/^[a-z…]/.test(key) }))
}
export const spoken = (keys: string) =>
  keys
    .split(" ")
    .map((key) => words[key] ?? key)
    .join(" ")
