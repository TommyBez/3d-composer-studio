import { memo, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { Minimize } from "lucide-react"
import type { Hands } from "../hands/hands.ts"
import type { Studio } from "../studio.ts"
import { Arranger } from "./arranger/Arranger.tsx"
import { Boundary, later, PageFault, PanelFault } from "./Boundary.tsx"
import { IconButton, Tooltips } from "./controls.tsx"
import { Dock } from "./dock/Dock.tsx"
import { Inspector } from "./inspector/Inspector.tsx"
import { KeysBar } from "./keys/KeysBar.tsx"
import { CommandBar } from "./shell/CommandBar.tsx"
import { DropArea } from "./shell/DropArea.tsx"
import { Monitor } from "./shell/Monitor.tsx"
import { Notices } from "./shell/Notices.tsx"
import { PaneBar } from "./shell/PaneBar.tsx"
import { TopBar } from "./shell/TopBar.tsx"
import { Start } from "./start/Start.tsx"
import { AppContext, useApp, useLayout, useStore, type DialogName, type Workspace } from "./workspace.ts"
import "./shell/shell.css"

const dialogs = {
  library: later(() => import("./dialogs/Library.tsx")),
  browser: later(() => import("./browser/Browser.tsx")),
  export: later(() => import("./dialogs/Export.tsx")),
  record: later(() => import("./dialogs/Record.tsx")),
  song: later(() => import("./dialogs/Song.tsx")),
  activity: later(() => import("./dialogs/Activity.tsx")),
  help: later(() => import("./dialogs/Help.tsx")),
} satisfies Record<DialogName, unknown>

export function App({ studio, ui, hands }: { studio: Studio; ui: Workspace; hands: Hands }) {
  const [app] = useState({ studio, ui, hands })
  return (
    <AppContext value={app}>
      <Boundary failed={() => studio.engine.pause()} fallback={() => <PageFault studio={studio} />}>
        <Page />
      </Boundary>
    </AppContext>
  )
}

function Page() {
  const { studio: s, ui } = useApp()
  const { isNew, locked, playing, listening, projection, busy } = useStore(s, (s) => ({
    isNew: s.isNew,
    locked: s.locked,
    playing: s.playing,
    listening: s.recorder.listening,
    projection: s.projection,
    busy: !!s.working || s.exporting,
  }))
  const { view, begun, keys, dialog } = useStore(ui, ({ view, begun, keys, dialog }) => ({
    view,
    begun,
    keys,
    dialog,
  }))
  const layout = useLayout()
  // The first change to an empty song opens the studio, where the start page
  // would otherwise come back after an undo.
  useEffect(() => {
    if (!isNew && !begun) ui.set({ begun: true })
  }, [isNew, begun, ui])
  const starting = isNew && !begun && !locked
  const stage = view === "stage" || starting || projection
  const quiet = useQuiet(stage && !starting && !dialog && !busy && (playing || listening || projection))
  const hidden = stage && !starting && quiet

  useEffect(() => {
    if (projection || locked) ui.close()
  }, [projection, locked, ui])
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing) return
      const command = e.metaKey || e.ctrlKey
      if (command && e.key.toLowerCase() === "k") {
        e.preventDefault()
        document.querySelector<HTMLElement>("#request")?.focus()
        return
      }
      const target = e.target as HTMLElement
      if (command || e.altKey || /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName) || target.isContentEditable)
        return
      if (e.key === "?") ui.open("help")
      else if (e.key.toLowerCase() === "k") ui.set({ keys: !ui.keys })
      else if (e.key === "Escape" && !ui.dialog && ui.view === "stage" && !s.projection && !s.locked)
        ui.set({ view: "studio" })
      else return
      e.preventDefault()
    }
    window.addEventListener("keydown", shortcut)
    return () => window.removeEventListener("keydown", shortcut)
  }, [s, ui])

  const Shown = dialog && dialogs[dialog]
  return (
    <main
      className={[
        "app",
        layout,
        starting ? "starting" : stage ? "stage" : "studio",
        hidden && "clean",
        projection && "projection",
        locked && "armed",
      ]
        .filter(Boolean)
        .join(" ")}
      onClick={(e) => {
        // Pointer clicks should not redirect the next transport shortcut.
        if (e.detail && e.target instanceof Element) e.target.closest("button")?.blur()
      }}
    >
      <Boundary>
        <Monitor />
      </Boundary>
      <div className="shading" aria-hidden="true" />
      <div className="top" inert={hidden}>
        <TopBar />
      </div>
      {starting && <Start />}
      {!stage && <Panes />}
      {!starting && (
        <div className="bottom" inert={hidden}>
          {keys && !locked && <KeysBar />}
          <CommandBar />
          {layout === "narrow" && <PaneBar />}
        </div>
      )}
      <Notices />
      {projection && !quiet && (
        <IconButton
          icon={Minimize}
          label="Leave full screen"
          className="leave"
          onClick={s.toggleProjection}
        />
      )}
      <Boundary
        key={dialog}
        failed={() => {
          ui.close()
          s.error("This window did not open. Check the connection and try again.")
        }}
      >
        <Suspense>{Shown && <Shown />}</Suspense>
      </Boundary>
      <DropArea />
      <Tooltips />
    </main>
  )
}

const Panes = memo(function Panes() {
  const { ui } = useApp()
  const layout = useLayout()
  const { dock } = useStore(ui, ({ dock }) => ({ dock }))
  const arranger = pane("arranger", <Arranger />)
  const editor = pane("dock", <Dock />)
  // A small screen shows one part at a time.
  if (layout === "narrow") return dock ? editor : arranger
  return (
    <>
      {arranger}
      {editor}
      {layout === "wide" && pane("inspector", <Inspector />)}
    </>
  )
})
const pane = (name: string, content: ReactNode) => (
  <Boundary
    key={name}
    fallback={(again) => (
      <section className={"tile " + name}>
        <PanelFault again={again} />
      </section>
    )}
  >
    {content}
  </Boundary>
)

// True once nobody has touched the page for a while.
function useQuiet(watching: boolean) {
  const [quiet, setQuiet] = useState(false)
  const timer = useRef(0)
  const wake = useCallback(() => {
    setQuiet(false)
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setQuiet(true), 3200)
  }, [])
  useEffect(() => {
    if (!watching) return
    wake()
    const names = ["pointermove", "pointerdown", "keydown", "focusin"] as const
    names.forEach((name) => window.addEventListener(name, wake, { passive: true, capture: true }))
    return () => {
      clearTimeout(timer.current)
      names.forEach((name) => window.removeEventListener(name, wake, { capture: true }))
    }
  }, [watching, wake])
  return quiet && watching
}
