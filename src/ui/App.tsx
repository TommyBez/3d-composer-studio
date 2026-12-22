import { memo, useCallback, useEffect, useRef, useState } from "react"
import {
  ChevronDown,
  CircleHelp,
  Download,
  History,
  Maximize,
  Mic,
  Minimize,
  Play,
  Redo2,
  SlidersVertical,
  Undo2,
  Volume2,
  VolumeX,
} from "lucide-react"
import type { Studio } from "../studio.ts"
import { CommandBar, SmallMic, Activity } from "./Command.tsx"
import { Transport } from "./Transport.tsx"
import { Panels } from "./Panels.tsx"
import { IconButton, useStudio, type Panel } from "./common.tsx"

// Fetched together with the interface, which does not wait for it. Compiling the
// shaders takes longer than drawing the controls, so let one frame go first.
const frame = new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve)))
const scene = Promise.all([import("../scene/view.ts"), frame]).then(([view]) => view)

const Scene = memo(function Scene({ studio: s, wake }: { studio: Studio; wake: () => void }) {
  const element = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = element.current!
    let mounted = true
    let stop = () => {}
    void scene.then(({ startScene }) => {
      if (!mounted) return
      stop = startScene(canvas, () => ({
        project: s.project,
        performance: s.engine.performance,
        beat: s.engine.audiblePosition,
        playing: s.playing,
        mic: s.recorder.level,
        preview: s.recorder.preview,
      }))
    })
    return () => {
      mounted = false
      stop()
    }
  }, [s])
  return <canvas ref={element} id="stage" aria-label="Partitura tridimensionale" onClick={wake} />
})

export function App({ studio: s }: { studio: Studio }) {
  const view = useStudio(s, (s) => ({
    playing: s.playing,
    projection: s.projection,
    locked: s.locked,
    listening: s.recorder.listening,
    opening: s.recorder.opening,
    isNew: s.isNew,
    working: !!s.working,
    busy: !!s.working || s.recorder.analysing,
    exporting: s.exporting,
    notice: !!s.notice,
    problem: !!s.notice?.error,
    canUndo: s.previous.length > 0,
    canRedo: s.future.length > 0,
    silent: s.song.volume === 0,
  }))
  const { playing, projection, locked, listening } = view
  const [active, setActive] = useState<Panel>()
  const [still, setStill] = useState(false)
  const [editing, setEditing] = useState(false)
  const timer = useRef<number>(undefined)
  const wake = useCallback(() => {
    setStill(false)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setStill(true), 3300)
  }, [])
  const show = useCallback(
    (panel?: Panel) => {
      wake()
      setActive((old) => (old === panel ? undefined : panel))
    },
    [wake],
  )

  useEffect(() => {
    wake()
    function keys(e: KeyboardEvent) {
      if (e.key === "Escape" && active) {
        e.preventDefault()
        show()
      }
      if (e.key === "Tab" || !s.projection) wake()
    }
    window.addEventListener("keydown", keys, true)
    window.addEventListener("pointermove", wake)
    window.addEventListener("pointerdown", wake)
    return () => {
      window.clearTimeout(timer.current)
      window.removeEventListener("keydown", keys, true)
      window.removeEventListener("pointermove", wake)
      window.removeEventListener("pointerdown", wake)
    }
  }, [active, s, playing, projection, wake, show])
  useEffect(() => {
    if (projection || locked) setActive(undefined)
  }, [projection, locked])
  const controls = { studio: s, active, show }
  const hide = projection || (!active && !editing && still && (playing || listening))
  const empty = !playing && !locked && view.isNew
  const compactMic = hide && listening && !locked
  const showActivity =
    !hide ||
    view.exporting ||
    locked ||
    view.problem ||
    (!compactMic && (view.busy || (!projection && view.notice)))
  return (
    <main
      className={
        "studio" +
        (hide ? " clean" : "") +
        (projection ? " projection" : "") +
        (locked ? " armed" : "") +
        (empty ? " empty" : "")
      }
      onFocus={(e) => {
        if (e.target instanceof HTMLInputElement) setEditing(true)
      }}
      onBlur={() => setEditing(false)}
      onPointerDown={(e) => {
        const target = e.target as Element
        if (active && !target.closest(".sheet, .hud, .activity")) show()
      }}
      onClick={(e) => {
        // Pointer clicks should not redirect the next transport shortcut.
        if (e.detail && e.target instanceof Element) e.target.closest("button")?.blur()
      }}
    >
      <Scene studio={s} wake={wake} />
      <div className="shading" aria-hidden="true" />
      <header className="top hud" inert={hide}>
        <button
          className="brand"
          onClick={() => show("project")}
          aria-expanded={active === "project" || active === "examples"}
          aria-label="Menu progetto"
        >
          <img src="/mark.svg" alt="" width="34" height="34" />
          <span>
            3D Composer <b>Studio</b>
          </span>
          <ChevronDown size={15} />
        </button>
        <Transport {...controls} />
        <div className="tools glass group">
          <IconButton
            icon={SlidersVertical}
            label="Mixer"
            active={active === "mixer"}
            aria-expanded={active === "mixer"}
            onClick={() => show("mixer")}
          >
            <span>Mixer</span>
          </IconButton>
          <span className="divider" />
          <IconButton
            icon={Download}
            label="Esporta"
            onClick={() => show("download")}
            active={active === "download"}
          />
          <IconButton icon={Maximize} label="Proiezione · F" onClick={s.toggleProjection} />
        </div>
      </header>
      {empty && !hide && !active && !view.working && !listening && !view.opening && (
        <div className="start">
          <button className="start-mic" aria-label="Inizia con la voce" onClick={() => void s.listen()}>
            <Mic size={31} strokeWidth={1.7} />
            <span>Parla per iniziare</span>
          </button>
          <button className="demo-link" onClick={() => s.example()}>
            <Play size={12} fill="currentColor" /> Ascolta la demo
          </button>
        </div>
      )}
      <footer className="bottom hud" inert={hide}>
        <div className="undo glass group">
          <IconButton
            icon={Undo2}
            label="Annulla modifica"
            disabled={!view.canUndo || locked}
            onClick={() => s.undo()}
          />
          <IconButton
            icon={Redo2}
            label="Ripristina modifica"
            disabled={!view.canRedo || locked}
            onClick={() => s.undo(true)}
          />
          <span className="divider" />
          <IconButton
            icon={History}
            label="Attività"
            active={active === "history"}
            onClick={() => show("history")}
          />
        </div>
        {!locked && <CommandBar {...controls} />}
        <div className="utility glass group">
          <IconButton
            icon={view.silent ? VolumeX : Volume2}
            label="Volume"
            active={active === "volume"}
            onClick={() => show("volume")}
          />
          <IconButton
            icon={CircleHelp}
            label="Guida"
            active={active === "help"}
            onClick={() => show("help")}
          />
        </div>
      </footer>
      <div className="activity" aria-live="polite">
        {showActivity && <Activity studio={s} show={show} />}
        {compactMic && <SmallMic studio={s} />}
      </div>
      {projection && !still && (
        <div className="exit glass group">
          {!locked && !listening && (
            <IconButton label="Attiva comandi vocali" icon={Mic} onClick={() => void s.listen()} />
          )}
          <IconButton icon={Minimize} label="Esci dalla proiezione" onClick={s.toggleProjection} />
        </div>
      )}
      {!hide && <Panels {...controls} />}
    </main>
  )
}
