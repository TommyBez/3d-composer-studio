import { memo, useRef, useState, type FormEvent } from "react"
import { ArrowUp, AudioLines, CircleStop, LoaderCircle, Mic, Square, X } from "lucide-react"
import { tracks, type TrackId } from "../music/session.ts"
import { providerName } from "../music/models.ts"
import { IconButton, Meter, useFrame, useStudio, type Controls } from "./common.tsx"
import type { Studio } from "../studio.ts"

export const CommandBar = memo(function CommandBar({ studio: s, show, active }: Controls) {
  const { listening, opening, offline, hasSound, model } = useStudio(s, (s) => ({
    listening: s.recorder.listening,
    opening: s.recorder.opening,
    model: s.provider,
    offline: s.provider === "local" && !s.models.composer,
    hasSound: !!s.hasSound,
  }))
  const [text, setText] = useState("")
  const focus = useRef<HTMLInputElement>(null)
  const provider = providerName(model)
  function submit(e: FormEvent) {
    e.preventDefault()
    if (!text.trim()) return
    s.submit(text)
    setText("")
    focus.current?.blur()
    show()
  }
  return (
    <form className={"command glass" + (listening ? " listening" : "")} onSubmit={submit}>
      <button
        type="button"
        className={"voice-button" + (listening ? " live" : "")}
        title={listening ? "Interrompi ascolto · M" : "Ascolta i comandi vocali · M"}
        aria-label={listening ? "Interrompi ascolto" : "Attiva comandi vocali"}
        onClick={() => {
          show()
          void s.listen()
        }}
      >
        {opening ? (
          <LoaderCircle className="spin" />
        ) : listening ? (
          <Square size={15} fill="currentColor" />
        ) : (
          <Mic size={21} />
        )}
      </button>
      <div className="prompt">
        {listening && !text && (
          <span className="hearing">
            <Meter studio={s} count={12} />
            In ascolto
          </span>
        )}
        <input
          ref={focus}
          type="text"
          aria-label="Richiesta musicale"
          spellCheck="false"
          autoComplete="off"
          maxLength={500}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") e.currentTarget.blur()
          }}
          placeholder={
            listening
              ? ""
              : hasSound
                ? "Come vuoi cambiare il brano?"
                : "Descrivi la musica che hai in mente…"
          }
        />
        <button
          type="button"
          className="model-label"
          aria-label="Scegli modello e lingua"
          onClick={() => show("models")}
        >
          <span className={"status-dot " + (offline ? "offline" : "")} />
          {provider}
        </button>
      </div>
      <IconButton
        label="Registra o importa"
        icon={AudioLines}
        size={21}
        active={active === "record"}
        onClick={() => show("record")}
      />
      <IconButton
        type="submit"
        className="send"
        icon={ArrowUp}
        size={21}
        label="Invia richiesta"
        disabled={!text.trim()}
      />
    </form>
  )
})

export function SmallMic({ studio: s }: { studio: Studio }) {
  const { busy } = useStudio(s, (s) => ({
    busy: s.working || (s.recorder.analysing ? "Riconosco le note…" : ""),
  }))
  return (
    <button
      aria-label="Interrompi ascolto"
      title="Interrompi ascolto · M"
      className="small-mic glass"
      onClick={() => void s.listen()}
    >
      <span className="rec-light" />
      {busy ? <LoaderCircle size={14} className="spin" aria-label={busy} /> : <Mic size={14} />}
      <Meter studio={s} count={6} />
    </button>
  )
}

export const Activity = memo(function Activity({ studio: s, show }: Pick<Controls, "studio" | "show">) {
  const { notice, working, exporting, progress, analysing, target } = useStudio(s, (s) => ({
    notice: s.notice,
    working: s.working,
    exporting: s.exporting,
    progress: s.progress,
    analysing: s.recorder.analysing,
    target: s.recorder.recording?.target,
  }))
  if (target) return <Recording studio={s} target={target} />
  if (working || exporting || analysing)
    return (
      <div className="progress-pill glass" role="status">
        <LoaderCircle size={16} className="spin" />
        {working ||
          (progress !== undefined
            ? "Esporto il video · " + progress + "%"
            : exporting
              ? "Esporto…"
              : "Riconosco le note…")}
        {working && (
          <IconButton icon={X} size={15} label="Annulla richiesta" onClick={() => s.abortCommands()} />
        )}
        {!working && progress !== undefined && (
          <IconButton icon={X} size={15} label="Annulla esportazione" onClick={s.cancelExport} />
        )}
      </div>
    )
  if (!notice) return null
  return (
    <button
      className={"notice glass" + (notice.error ? " problem" : "")}
      onClick={() => {
        if (s.projection) s.toggleProjection()
        show("history")
      }}
      aria-label="Apri attività"
    >
      <span role={notice.error ? "alert" : "status"}>{notice.message}</span>
      {notice.detail && <small>{notice.detail}</small>}
    </button>
  )
})

function Recording({ studio: s, target }: { studio: Studio; target: TrackId }) {
  const { recorder: r } = s
  const value = useRef<HTMLSpanElement>(null),
    line = useRef<HTMLElement>(null)
  useFrame(() => {
    const state = r.status
    if (!state || !value.current || !line.current) return
    const text = state.count
      ? "Inizio fra " + state.count
      : (r.pitch ? r.pitch + "   ·   " : "") + state.remaining + " s"
    if (value.current.textContent !== text) value.current.textContent = text
    line.current.style.transform = "scaleX(" + state.progress + ")"
  }, 24)
  return (
    <div className="recording glass" role="status">
      <span className="rec-light" />
      <strong>{tracks[target].name}</strong>
      <Meter studio={s} count={11} />
      <span ref={value} className="countdown" />
      <IconButton icon={CircleStop} size={23} label="Termina registrazione" onClick={() => r.finish()} />
      <IconButton icon={X} size={18} label="Scarta registrazione" onClick={() => r.cancel(true)} />
      <i ref={line} />
    </div>
  )
}
