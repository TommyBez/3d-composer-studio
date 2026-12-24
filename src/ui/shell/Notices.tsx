import { memo, useRef } from "react"
import { CircleAlert, CircleStop, LoaderCircle, Mic, X } from "lucide-react"
import { trackName, type TrackId } from "../../music/session.ts"
import type { Download, Notice } from "../../studio.ts"
import { trackColor } from "../instruments.ts"
import { Button, IconButton } from "../controls.tsx"
import { useFrames, write } from "../frames.ts"
import { useApp, useStore } from "../workspace.ts"
import { MicLevel } from "./MicLevel.tsx"

const exported: Partial<Record<Download, string>> = {
  wav: "the mix",
  stems: "the tracks",
  video: "the video",
}

// What asks for nothing is told by the command bar, where there is room for it.
export const passes = ({ error, action }: Notice) => !error && !action

// What is happening, or has just happened, over everything else.
export const Notices = memo(function Notices({ floating }: { floating: boolean }) {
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
  const shown = !target && notice && (notice.error || (!projection && (floating || !passes(notice))))
  return (
    <div className="notices" aria-live="polite">
      {target && <Recording target={target} />}
      {!target && exporting && dialog !== "export" && (
        <div className="notice progress" role="status">
          <LoaderCircle size={15} className="spin" />
          {/* Heard once, and not at every step. */}
          <span>
            Exporting {exported[exporting]}
            <b className="digits" aria-hidden="true">
              {progress}%
            </b>
          </span>
          <IconButton icon={X} size={14} className="small" label="Cancel export" onClick={s.cancelExport} />
        </div>
      )}
      {!target && projection && (listening || working) && (
        <button className="notice" aria-label="Stop listening" onClick={() => void s.listen()}>
          {working ? <LoaderCircle size={15} className="spin" /> : <Mic size={15} />}
          <MicLevel count={8} />
        </button>
      )}
      {shown && (
        <div className={"notice" + (notice.error ? " problem" : "") + (passes(notice) ? " passing" : "")}>
          {notice.error && <CircleAlert size={16} />}
          <span role={notice.error ? "alert" : "status"}>
            {notice.message}
            {notice.detail && <small>{notice.detail}</small>}
          </span>
          {notice.action && (
            <Button
              onClick={() => {
                const { action } = notice
                s.dismiss()
                if (action !== "details") return action?.run()
                if (projection) s.toggleProjection()
                ui.open("activity")
              }}
            >
              <span className="cut">{notice.action === "details" ? "Details" : notice.action.label}</span>
            </Button>
          )}
          {!passes(notice) && (
            <IconButton icon={X} size={14} className="small" label="Dismiss" onClick={s.dismiss} />
          )}
        </div>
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
    if (!state || !line.current) return
    const pitch = r.pitch ? r.pitch + "  " : ""
    write(count.current, state.count ? "In " + state.count : pitch + state.remaining + " s")
    line.current.style.scale = state.progress + " 1"
  }, true)
  return (
    <div className="notice recording" role="status" style={{ "--accent": trackColor(target) } as object}>
      <i className="recording-light" />
      <strong>{trackName(target, studio.song)}</strong>
      <MicLevel count={12} />
      <b ref={count} className="digits" aria-hidden="true" />
      <IconButton icon={CircleStop} size={19} label="Finish recording" onClick={() => r.finish()} />
      <IconButton icon={X} size={16} label="Discard recording" onClick={() => r.cancel(true)} />
      <i ref={line} className="recording-line" />
    </div>
  )
}
