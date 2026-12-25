import { memo, Suspense, type KeyboardEvent, type PointerEvent } from "react"
import {
  AudioWaveform,
  KeyboardMusic,
  PanelBottomClose,
  PanelBottomOpen,
  SlidersVertical,
  Sparkles,
} from "lucide-react"
import { clamp } from "../../music/theory.ts"
import { Boundary, later, PanelFault } from "../Boundary.tsx"
import { IconButton } from "../controls.tsx"
import { SoundPanel } from "../inspector/Inspector.tsx"
import { drag } from "../pointer.ts"
import { useApp, useLayout, usualDock, useStore, type DockTab } from "../workspace.ts"
import "./dock.css"

const NotesEditor = later(() => import("./notes/NotesEditor.tsx"))
const Mixer = later(() => import("./mixer/Mixer.tsx"))
const Master = later(() => import("./master/Master.tsx"))

const tabs = [
  ["notes", "Notes", KeyboardMusic],
  ["mixer", "Mixer", SlidersVertical],
  ["master", "Master", Sparkles],
  ["sound", "Sound", AudioWaveform],
] as const

// The lower half of the studio: the editor of the selected track or the desk.
export const Dock = memo(function Dock() {
  const { ui } = useApp()
  const layout = useLayout()
  const state = useStore(ui, ({ dock, dockSize }) => ({ dock, dockSize }))
  // A side column already shows the sound.
  const tab = layout === "wide" && state.dock === "sound" ? "notes" : state.dock
  const shown = tabs.filter(([name]) => name !== "sound" || layout !== "wide")
  function walk(e: KeyboardEvent<HTMLElement>) {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    const at = shown.findIndex(([name]) => name === tab)
    const next = (at + step + shown.length) % shown.length
    ui.set({ dock: shown[next][0] })
    ;(e.currentTarget.children[next] as HTMLElement).focus()
  }
  return (
    <section
      className={"tile dock" + (tab ? "" : " closed")}
      aria-label="Editor"
      style={tab && layout !== "narrow" ? { height: state.dockSize } : undefined}
    >
      {tab && layout !== "narrow" && <Resize size={state.dockSize} />}
      {layout !== "narrow" && (
        <header>
          <div role="tablist" aria-label="Editor" onKeyDown={walk}>
            {shown.map(([name, label, Icon]) => (
              <button
                key={name}
                type="button"
                role="tab"
                aria-selected={name === tab}
                tabIndex={name === (tab ?? "notes") ? 0 : -1}
                onClick={() => ui.set({ dock: name })}
              >
                <Icon size={14} />
                {label}
              </button>
            ))}
          </div>
          {/* The open editor puts its own tools here. */}
          <div id="dock-tools" />
          <IconButton
            icon={tab ? PanelBottomClose : PanelBottomOpen}
            size={16}
            className="small"
            label={tab ? "Close the editor" : "Open the editor"}
            onClick={() => ui.set({ dock: tab ? undefined : "notes" })}
          />
        </header>
      )}
      {tab && (
        <div className="dock-page" role="tabpanel" aria-label={tabs.find(([name]) => name === tab)![1]}>
          <Boundary key={tab} fallback={(again) => <PanelFault again={again} />}>
            <Suspense>
              {tab === "notes" && <NotesEditor />}
              {tab === "mixer" && <Mixer />}
              {tab === "master" && <Master />}
              {tab === "sound" && <SoundPanel />}
            </Suspense>
          </Boundary>
        </div>
      )}
    </section>
  )
})
export type { DockTab }

function Resize({ size }: { size: number }) {
  const { ui } = useApp()
  // The arrangement keeps its room, here and in dock.css.
  const set = (dockSize: number) =>
    ui.set({ dockSize: Math.round(clamp(dockSize, 180, clamp(innerHeight - 304, 180, 640))) })
  return (
    <div
      className="dock-resize"
      role="separator"
      aria-orientation="horizontal"
      aria-label="Height of the editor"
      aria-valuenow={size}
      aria-valuemin={180}
      aria-valuemax={640}
      tabIndex={0}
      onDoubleClick={() => set(usualDock())}
      onKeyDown={(e) => {
        const step = { ArrowUp: 24, ArrowDown: -24 }[e.key]
        if (!step) return
        e.preventDefault()
        set(size + step)
      }}
      onPointerDown={(e: PointerEvent) => {
        if (!e.button) drag(e, { move: (_, dy) => set(size - dy) })
      }}
    />
  )
}
