import { memo, useState, type FormEvent } from "react"
import { Copy, Plus, Trash2 } from "lucide-react"
import { changeChord, chordIdeas } from "../../music/bars.ts"
import { maxBars } from "../../music/session.ts"
import { parseChord } from "../../music/theory.ts"
import { beginsHere, Button, IconButton, Popover } from "../controls.tsx"
import { useApp, useStore } from "../workspace.ts"
import type { Span } from "./clip.ts"

// One chord for each bar: what the players follow.
export const ChordLane = memo(function ChordLane({ span: { bar } }: { span: Span }) {
  const { studio: s, ui } = useApp()
  const { progression, locked } = useStore(s, (s) => ({ progression: s.song.progression, locked: s.locked }))
  const tight = bar < 60
  const full = progression.length >= maxBars
  // Whether the name of the chord of this bar fits in the bars it lasts.
  function fits(at: number) {
    const chord = progression[at]
    const end = progression.findIndex((other, i) => i > at && other !== chord)
    return ((end < 0 ? progression.length : end) - at) * bar > 8 + 6.3 * chord.length
  }
  return (
    <>
      <div className="chords-head">
        <span className="caption">Chords</span>
        <button className="link" onClick={() => ui.open("song", { part: "harmony" })}>
          Edit all
        </button>
      </div>
      <div className="chords">
        {progression.map((chord, i, { [i - 1]: before, [i + 1]: after }) => (
          <Popover
            key={i}
            label={"Bar " + (i + 1)}
            className="padded chord-editor"
            button={(props) => (
              <button
                className={
                  "chord" +
                  (tight ? " tight" : "") +
                  (before === chord ? " same" : "") +
                  (after === chord ? " lasts" : "")
                }
                aria-label={"Bar " + (i + 1) + ", " + chord}
                data-tip={"Bar " + (i + 1) + " · " + chord}
                disabled={locked}
                {...props}
              >
                {tight ? before !== chord && fits(i) && chord : <span className="cut">{chord}</span>}
              </button>
            )}
          >
            {(close) => <ChordEditor at={i} close={close} />}
          </Popover>
        ))}
        <IconButton
          icon={Plus}
          size={14}
          className="small add-bar"
          label={full ? `A song can have up to ${maxBars} bars` : "Add a bar"}
          disabled={locked || full}
          onClick={() => s.repeatBar(progression.length - 1)}
        />
      </div>
    </>
  )
})

function ChordEditor({ at, close }: { at: number; close: () => void }) {
  const { studio: s } = useApp()
  const { progression } = useStore(s, (s) => ({ progression: s.song.progression }))
  const [text, setText] = useState(progression[at] ?? "")
  const chord = parseChord(text)
  const write = (name: string) =>
    s.edit({ progression: changeChord(s.song, at, name).progression }, "chord-" + at)
  function apply(e: FormEvent) {
    e.preventDefault()
    if (!chord) return
    write(chord.name)
    close()
  }
  if (!progression[at]) return null
  return (
    <form onSubmit={apply}>
      <label className="caption" htmlFor="chord">
        Bar {at + 1}
      </label>
      <input
        id="chord"
        className="field digits"
        ref={beginsHere}
        spellCheck="false"
        autoComplete="off"
        maxLength={18}
        value={text}
        aria-invalid={!chord}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="chord-ideas">
        {chordIdeas(progression[0])
          .flat()
          .map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={name === progression[at]}
              onClick={() => {
                setText(name)
                write(name)
              }}
            >
              {name}
            </button>
          ))}
      </div>
      <footer>
        <Button
          kind="plain"
          icon={Copy}
          disabled={progression.length >= maxBars}
          onClick={() => {
            s.repeatBar(at)
            close()
          }}
        >
          Repeat bar
        </Button>
        <Button
          kind="plain"
          icon={Trash2}
          disabled={progression.length < 2}
          onClick={() => {
            s.removeBar(at)
            close()
          }}
        >
          Delete
        </Button>
        <Button kind="primary" type="submit" disabled={!chord}>
          Apply
        </Button>
      </footer>
    </form>
  )
}
