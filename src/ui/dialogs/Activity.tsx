import { memo, useState } from "react"
import {
  AudioLines,
  ChevronRight,
  CircleAlert,
  LoaderCircle,
  Mic,
  RotateCw,
  TextCursorInput,
} from "lucide-react"
import { plural } from "../../music/theory.ts"
import type { LogEntry } from "../../studio.ts"
import { Button, Dialog } from "../controls.tsx"
import { useApp, useStore } from "../workspace.ts"
import "./activity.css"

const sources = {
  text: { icon: TextCursorInput, name: "Written" },
  voice: { icon: Mic, name: "Spoken" },
  record: { icon: AudioLines, name: "Recorded" },
}

export default function Activity() {
  const { studio: s, ui } = useApp()
  const { history } = useStore(s, (s) => ({ history: s.history }))
  return (
    <Dialog
      title="Activity"
      close={ui.close}
      className={"activity-dialog" + (history.length ? " filled" : "")}
      footer={
        !!history.length && (
          <>
            <p className="activity-kept">Kept until this page is closed.</p>
            <Button
              onClick={() => {
                s.history = []
                s.changed()
              }}
            >
              Clear activity
            </Button>
          </>
        )
      }
    >
      <div className="activity-page" tabIndex={-1} ref={(element) => element?.setAttribute("autofocus", "")}>
        <Working />
        {history.length ? (
          <ol>
            {history.map((entry) => (
              <Entry key={entry.at + entry.source + entry.text} entry={entry} />
            ))}
          </ol>
        ) : (
          <Nothing />
        )}
      </div>
    </Dialog>
  )
}

// The notice at the bottom of the studio is behind this window.
function Working() {
  const { studio: s } = useApp()
  const { working, analysing } = useStore(s, (s) => ({
    working: s.working,
    analysing: s.recorder.analysing,
  }))
  if (!working && !analysing) return null
  return (
    <div className="activity-now" role="status">
      <LoaderCircle size={16} className="spin" />
      <span>{working || "Finding the notes…"}</span>
      {working && <Button onClick={() => s.abortCommands()}>Cancel</Button>}
    </div>
  )
}

function Nothing() {
  const { ui } = useApp()
  return (
    <div className="activity-empty">
      <p>
        Here you will find what you asked, what changed in the song, and what you recorded. The latest comes
        first.
      </p>
      <Button
        onClick={() => {
          ui.close()
          // The window gives the focus back to the button that opened it first.
          requestAnimationFrame(() => document.querySelector<HTMLElement>("#request")?.focus())
        }}
      >
        Write a request
      </Button>
    </div>
  )
}

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" })
const isNote = (text: string) => /^[A-G][#b♯♭]?-?\d$/.test(text)
// What a request asked of the studio is noted with the name of the command.
const commands: Record<string, string> = {
  undo: "Last change undone",
  redo: "Last change brought back",
  play: "Playing",
  pause: "Paused",
  rewind: "Back to the start",
  stopListening: "Microphone off",
}

const Entry = memo(function Entry({ entry }: { entry: LogEntry }) {
  const { studio: s } = useApp()
  const { text, changes, at, source, error, rejected } = entry
  const { icon: Icon, name } = sources[source]
  const left = rejected?.length ?? 0
  return (
    <li className={"activity-entry" + (error ? " failed" : "")}>
      {error ? <CircleAlert size={16} aria-hidden="true" /> : <Icon size={16} aria-hidden="true" />}
      <div>
        <h3>
          <span>{text}</span>
          <small>
            <span className="unseen">{name} at </span>
            <time dateTime={new Date(at).toISOString()}>{clock.format(at)}</time>
          </small>
        </h3>
        {error ? (
          <p className="wrong">
            {error}
            {source === "text" && (
              <Button icon={RotateCw} kind="plain" onClick={() => s.submit(text)}>
                Try again
              </Button>
            )}
          </p>
        ) : changes.length ? (
          <Changes changes={changes} />
        ) : (
          <p>The song did not change.</p>
        )}
        {!!left && !error && <p>{plural(left, "instruction")} could not be followed.</p>}
        <Details entry={entry} />
      </div>
    </li>
  )
})

function Changes({ changes }: { changes: string[] }) {
  const [all, setAll] = useState(false)
  const notes = changes.every(isNote)
  const few = notes ? 32 : 8
  // Never hide a single one: the button would take its place.
  const shown = all || changes.length <= few + 1 ? changes : changes.slice(0, few)
  return (
    <ul
      className={"activity-changes" + (notes ? " activity-notes digits" : "")}
      aria-label={notes ? "Notes" : "What changed"}
    >
      {shown.map((change, i) => (
        <li key={i}>{commands[change] ?? change}</li>
      ))}
      {shown.length < changes.length && (
        <li>
          <button type="button" className="activity-more" onClick={() => setAll(true)}>
            {changes.length - shown.length} more
          </button>
        </li>
      )}
    </ul>
  )
}

const seconds = (ms: number) => (ms / 1000).toFixed(1) + " s"

function Details({ entry }: { entry: LogEntry }) {
  const { inference, transcript, audioSeconds, rejected, state } = entry
  if (!inference && !transcript && !state) return null
  const usage = inference?.usage
  const facts: [string, string | undefined][] = [
    ["Model", inference?.model],
    ["Answer after", inference && seconds(inference.elapsedMs)],
    ["Read and written", usage && `${count(usage.input)} and ${count(usage.output)} tokens`],
    ["Cost", typeof usage?.cost === "number" ? usage.cost.toFixed(5) + " USD" : undefined],
    ["Spoken for", audioSeconds ? audioSeconds.toFixed(1) + " s" : undefined],
    [
      "Words understood by",
      transcript && transcript.model + (transcript.elapsedMs ? " in " + seconds(transcript.elapsedMs) : ""),
    ],
  ]
  return (
    <details>
      <summary>
        <ChevronRight size={13} aria-hidden="true" />
        Details of the model
      </summary>
      <dl>
        {facts.map(
          ([name, value]) =>
            value && (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{value}</dd>
              </div>
            ),
        )}
      </dl>
      <Lines title="Its answer" text={inference?.edits.join("\n")} />
      <Lines title="Not followed" text={rejected?.join("\n")} />
      <Lines title="What it knew of the song" text={state} />
    </details>
  )
}
const count = (n: number) => n.toLocaleString("en-US")

function Lines({ title, text }: { title: string; text?: string }) {
  if (!text) return null
  return (
    <figure>
      <figcaption className="caption">{title}</figcaption>
      <pre tabIndex={0}>{text}</pre>
    </figure>
  )
}
