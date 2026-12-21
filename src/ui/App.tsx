import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react"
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
import { startScene } from "../scene/view.ts"
import type { Studio } from "../studio.ts"
import { CommandBar, SmallMic, Activity } from "./Command.tsx"
import { Transport } from "./Transport.tsx"
import { Panels } from "./Panels.tsx"
import { IconButton, type Panel } from "./common.tsx"

function Scene({ studio: s, wake }: { studio: Studio; wake: () => void }) {
  const element = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = element.current!
    return startScene(canvas, () => ({
      project: s.project,
      performance: s.engine.performance,
      beat: s.engine.audiblePosition,
      playing: s.playing,
      mic: s.recorder.level,
      preview: s.recorder.preview,
    }))
  }, [s])
  return <canvas ref={element} id="stage" aria-label="Partitura tridimensionale" onClick={wake} />
}

export function App({ studio: s }: { studio: Studio }) {
  useSyncExternalStore(s.subscribe, s.getSnapshot)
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
  }, [active, s, s.playing, s.projection, wake, show])
  useEffect(() => {
    if (s.projection || s.locked) setActive(undefined)
  }, [s.projection, s.locked])
  const controls = { studio: s, active, show }
  const hide = s.projection || (!active && !editing && still && (s.playing || s.recorder.listening))
  const { recorder } = s
  const empty = !s.playing && !s.locked && s.isNew
  const compactMic = hide && recorder.listening && !s.locked
  const showActivity =
    !hide ||
    s.exporting ||
    s.locked ||
    s.notice?.error ||
    (!compactMic && (s.working || recorder.analysing || (!s.projection && s.notice)))
  return (
    <main
      className={
        "studio" +
        (hide ? " clean" : "") +
        (s.projection ? " projection" : "") +
        (s.locked ? " armed" : "") +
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
      {empty && !hide && !active && !s.working && !recorder.listening && !recorder.opening && (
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
            disabled={!s.previous.length || s.locked}
            onClick={() => s.undo()}
          />
          <IconButton
            icon={Redo2}
            label="Ripristina modifica"
            disabled={!s.future.length || s.locked}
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
        {!s.locked && <CommandBar {...controls} />}
        <div className="utility glass group">
          <IconButton
            icon={s.song.volume === 0 ? VolumeX : Volume2}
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
        {showActivity && <Activity {...controls} />}
        {compactMic && <SmallMic studio={s} />}
      </div>
      {s.projection && !still && (
        <div className="exit glass group">
          {!s.locked && !recorder.listening && (
            <IconButton label="Attiva comandi vocali" icon={Mic} onClick={() => void s.listen()} />
          )}
          <IconButton icon={Minimize} label="Esci dalla proiezione" onClick={s.toggleProjection} />
        </div>
      )}
      {!hide && <Panels {...controls} />}
    </main>
  )
}
