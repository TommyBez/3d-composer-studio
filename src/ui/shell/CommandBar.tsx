import { memo, useLayoutEffect, useRef, useState, type FormEvent } from "react"
import { ArrowUp, LoaderCircle, Mic, Piano, Square, X } from "lucide-react"
import { limits } from "../../music/edits.ts"
import { noticeTime } from "../../studio.ts"
import { IconButton, Keys, shortcut } from "../controls.tsx"
import { useApp, useLayout, useStore } from "../workspace.ts"
import { MicLevel } from "./MicLevel.tsx"
import { passes } from "./Notices.tsx"

// Where one asks for music, speaking, playing or typing, from anywhere in the
// studio.
export const CommandBar = memo(function CommandBar({ large }: { large?: boolean }) {
  const { studio: s, ui } = useApp()
  const { keys } = useStore(ui, ({ keys }) => ({ keys }))
  const { listening, opening, hasSound, working, locked } = useStore(s, (s) => ({
    listening: s.recorder.listening,
    opening: s.recorder.opening,
    hasSound: !!s.hasSound,
    working: s.working || (s.recorder.analysing ? "Finding the notes…" : ""),
    locked: s.locked,
  }))
  const narrow = useLayout() === "narrow"
  const [text, setText] = useState("")
  const field = useRef<HTMLTextAreaElement>(null)
  function submit(e?: FormEvent) {
    e?.preventDefault()
    if (!text.trim()) return
    s.submit(text)
    setText("")
    field.current?.blur()
  }
  return (
    <form className={"command" + (large ? " large" : "") + (listening ? " listening" : "")} onSubmit={submit}>
      <button
        type="button"
        className="speak"
        aria-label={listening ? "Stop listening" : "Turn on voice commands"}
        data-tip={listening ? "Stop listening" : "Speak your request"}
        {...shortcut("M")}
        disabled={locked}
        onClick={() => void s.listen()}
      >
        {opening ? (
          <LoaderCircle size={17} className="spin" />
        ) : listening ? (
          <Square size={12} fill="currentColor" />
        ) : (
          <Mic size={large ? 21 : 17} />
        )}
      </button>
      {!large && (
        <IconButton
          icon={Piano}
          label="Play by hand"
          keys="K"
          active={keys}
          aria-pressed={keys}
          disabled={locked}
          onClick={() => ui.set({ keys: !keys })}
        />
      )}
      {/* The copy of the text in the attribute gives the field its height. */}
      <div className="grow" data-text={text}>
        {listening && !text && !working && (
          <span className="hearing">
            <MicLevel count={14} />
            Listening. Ask for a change or hum a part.
          </span>
        )}
        <textarea
          ref={field}
          id="request"
          rows={1}
          aria-label="Music request"
          spellCheck="false"
          autoComplete="off"
          enterKeyHint="send"
          maxLength={limits.prompt}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") e.currentTarget.blur()
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return
            e.preventDefault()
            submit()
          }}
          placeholder={
            listening || working
              ? ""
              : hasSound
                ? "Ask for any change" + (narrow ? "" : ", like a muted trumpet that answers the melody")
                : "Describe any music, like two cellos over a slow marimba"
          }
        />
        {working && !text && (
          <span className="hearing" role="status">
            <LoaderCircle size={15} className="spin" />
            {working}
          </span>
        )}
      </div>
      {text.length > limits.prompt - 300 && (
        <small className="count digits">
          {text.length} / {limits.prompt}
        </small>
      )}
      {!large && !narrow && <Happened />}
      {working && !text && (
        <IconButton icon={X} size={15} label="Cancel request" onClick={() => s.abortCommands()} />
      )}
      {!text && !working && !large && <Keys>Mod+K</Keys>}
      <button
        type="submit"
        className="send"
        aria-label="Send request"
        data-tip="Send"
        disabled={!text.trim()}
      >
        <ArrowUp size={large ? 19 : 16} strokeWidth={2.4} />
      </button>
    </form>
  )
})

// What has just happened, in quiet words that go away by themselves.
const Happened = memo(function Happened() {
  const { studio } = useApp()
  const { notice } = useStore(studio, ({ notice }) => ({
    notice: notice && passes(notice) ? notice : undefined,
  }))
  const line = useRef<HTMLParagraphElement>(null)
  useLayoutEffect(() => {
    if (!line.current) return
    const [come, go] = [120, 300]
    const fades = [
      line.current.animate({ opacity: [0, 1] }, come),
      line.current.animate({ opacity: [1, 0] }, { delay: noticeTime - go, duration: go, fill: "forwards" }),
    ]
    return () => fades.forEach((fade) => fade.cancel())
  }, [notice])
  return (
    <div className="happened" role="status">
      {notice && (
        <p ref={line}>
          <b>{notice.message}</b> {notice.detail}
        </p>
      )}
    </div>
  )
})
