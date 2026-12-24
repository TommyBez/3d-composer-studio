import { AudioWaveform, Box, KeyboardMusic, Rows3, SlidersVertical, type LucideIcon } from "lucide-react"
import { useApp, useStore, type DockTab } from "../workspace.ts"

type Pane = "stage" | "tracks" | Exclude<DockTab, "master">
const panes: [Pane, string, LucideIcon][] = [
  ["stage", "Stage", Box],
  ["tracks", "Tracks", Rows3],
  ["notes", "Notes", KeyboardMusic],
  ["sound", "Sound", AudioWaveform],
  ["mixer", "Mixer", SlidersVertical],
]

// The parts of the studio, one at a time, on a small screen.
export function PaneBar() {
  const { ui } = useApp()
  const { shown } = useStore(ui, ({ view, dock }): { shown: Pane } => ({
    shown: view === "stage" ? "stage" : dock === "master" ? "mixer" : (dock ?? "tracks"),
  }))
  return (
    <nav className="panes" aria-label="Studio">
      {panes.map(([pane, name, Icon]) => (
        <button
          key={pane}
          type="button"
          aria-current={pane === shown ? "page" : undefined}
          onClick={() =>
            ui.set(
              pane === "stage"
                ? { view: "stage" }
                : { view: "studio", dock: pane === "tracks" ? undefined : pane },
            )
          }
        >
          <Icon size={19} strokeWidth={1.8} />
          {name}
        </button>
      ))}
    </nav>
  )
}
