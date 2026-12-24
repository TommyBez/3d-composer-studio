import { memo, useRef } from "react"
import { CircleAlert, CircleStop, LoaderCircle, Mic, X } from "lucide-react"
import { trackName, type TrackId } from "../../music/session.ts"
import { trackColor } from "../instruments.ts"
import { IconButton } from "../controls.tsx"
import { useFrames } from "../frames.ts"
import { useApp, useStore } from "../workspace.ts"
import { MicLevel } from "./MicLevel.tsx"

// What is happening, or has just happened, over everything else.
export const Notices = memo(function Notices() {
  const { studio: s, ui } = useApp()
  const { notice, working, exporting, progress, target, projection, listening } = useStore(s, (s) => ({
    notice: s.notice,
    working: s.working,
    exporting: s.exporting,
    progress: s.progress,
    target: s.recorder.recording?.target,
    projection: s.projection,
    listening: s.recorder.listening,
  }))
  const { dialog } = useStore(ui, ({ dialog }) => ({ dialog }))
  return (
    <div className="notices" aria-live="polite">
      {target && <Recording target={target} />}
      {!target && exporting && dialog !== "export" && (
        <div className="notice progress" role="status">
          <LoaderCircle size={15} className="spin" />
          <span>{progress === undefined ? "Exporting…" : "Exporting video · " + progress + "%"}</span>
          <IconButton icon={X} size={14} className="small" label="Cancel export" onClick={s.cancelExport} />
        </div>
      )}
      {!target && projection && (listening || working) && (
        <button className="notice" aria-label="Stop listening" onClick={() => void s.listen()}>
          {working ? <LoaderCircle size={15} className="spin" /> : <Mic size={15} />}
          <MicLevel count={8} />
        </button>
      )}
      {!target && notice && (!projection || notice.error) && (
        <button
          className={"notice" + (notice.error ? " problem" : "")}
          aria-label={notice.message + ". Open activity"}
          onClick={() => {
            if (s.projection) s.toggleProjection()
            ui.open("activity")
          }}
        >
          {notice.error && <CircleAlert size={16} />}
          <span role={notice.error ? "alert" : "status"}>
            {notice.message}
            {notice.detail && <small>{notice.detail}</small>}
          </span>
        </button>
      )}
    </div>
  )
})

function Recording({ target }: { target: TrackId }) {
  const { studio } = useApp()
  const { recorder: r } = studio
  const count = useRef<HTMLElement>(null)
  const line = useRef<HTMLElement>(null)
  useFrames(() => {
    const state = r.status
    if (!state || !count.current || !line.current) return
    const text = state.count ? "In " + state.count : (r.pitch ? r.pitch + "  " : "") + state.remaining + " s"
    if (count.current.textContent !== text) count.current.textContent = text
    line.current.style.scale = state.progress + " 1"
  }, true)
  return (
    <div className="notice recording" role="status" style={{ "--accent": trackColor(target) } as object}>
      <i className="recording-light" />
      <strong>{trackName(target)}</strong>
      <MicLevel count={12} />
      <b ref={count} className="digits" />
      <IconButton icon={CircleStop} size={19} label="Finish recording" onClick={() => r.finish()} />
      <IconButton icon={X} size={16} label="Discard recording" onClick={() => r.cancel(true)} />
      <i ref={line} className="recording-line" />
    </div>
  )
}
