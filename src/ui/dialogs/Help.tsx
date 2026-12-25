import { useState } from "react"
import { ArrowUp, FileDown } from "lucide-react"
import { beginsHere, Button, Dialog } from "../controls.tsx"
import { useApp } from "../workspace.ts"
import { caps, noteKeys, spoken, studioKeys, type Shortcuts } from "./help-keys.ts"
import "./help.css"

const steps = [
  "Describe the music you want in your own words, or press the microphone and say it.",
  "Hum a melody or tap a rhythm with Record, and it becomes notes.",
  "Do the rest by hand: instruments, notes, chords, levels. Every step can be undone.",
  "Export the song as audio, separate tracks, video or MIDI.",
]
const requests = [
  "Two cellos in slow counterpoint over a marimba that repeats five notes",
  "Add a second melody: a muted trumpet that answers the first one",
  "Dark and sparse, 84 BPM: an 808 bass, a music box and hand claps",
  "Let the drums drop out in the last two bars while the choir swells",
]

export default function Help() {
  const { studio: s, ui } = useApp()
  const [saved, setSaved] = useState(false)
  return (
    <Dialog title="Help" close={ui.close} className="help-dialog">
      <div className="help-page" tabIndex={-1} ref={beginsHere}>
        <div className="help-words">
          <section>
            <h3>How to begin</h3>
            <ol className="help-steps">
              {steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
          </section>
          <section>
            <h3>Requests to try</h3>
            <ul className="help-requests">
              {requests.map((text) => (
                <li key={text}>
                  <button
                    type="button"
                    onClick={() => {
                      ui.close()
                      s.submit(text)
                    }}
                  >
                    <span>{text}</span>
                    <ArrowUp size={14} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          </section>
          <section>
            <h3>Where songs are kept</h3>
            <p>
              In this browser, saved as you work. For another computer, or to be safe, keep a copy as a file.
              Drop it on the page to open it again. A MIDI file works too.
            </p>
            <div className="help-copy">
              <Button icon={FileDown} onClick={() => void s.export("project").then(() => setSaved(true))}>
                Save a copy to disk
              </Button>
              <small role="status">{saved && "Saved in your downloads"}</small>
            </div>
          </section>
        </div>
        <Column groups={studioKeys} />
        <Column groups={noteKeys} />
      </div>
    </Dialog>
  )
}

const Column = ({ groups }: { groups: Shortcuts[] }) => (
  <div className="help-keys">
    {groups.map(({ title, rows, note }) => (
      <section key={title}>
        <h3>{title}</h3>
        <dl>
          {rows.map(([what, keys]) => (
            <div key={what}>
              <dt>{what}</dt>
              <dd>
                <span className="unseen">{spoken(keys)}</span>
                {caps(keys).map(({ text, key }) =>
                  key ? (
                    <kbd key={text} className="keys" aria-hidden="true">
                      {text}
                    </kbd>
                  ) : (
                    <span key={text} aria-hidden="true">
                      {text}
                    </span>
                  ),
                )}
              </dd>
            </div>
          ))}
        </dl>
        {note && <p>{note}</p>}
      </section>
    ))}
  </div>
)
