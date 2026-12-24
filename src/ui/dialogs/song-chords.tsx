import {
  Fragment,
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from "react"
import { CopyPlus, Repeat2, Trash2 } from "lucide-react"
import { changeChords, chordIdeas, lengthOf, repeatBar } from "../../music/bars.ts"
import { changeKey, loopBeats, maxBars } from "../../music/session.ts"
import {
  chordAt,
  clamp,
  keyName,
  mod,
  parseChord,
  pitchNames,
  plural,
  voiceChord,
} from "../../music/theory.ts"
import type { Studio } from "../../studio.ts"
import { beginsHere, Button, Select } from "../controls.tsx"
import { useFrames } from "../frames.ts"
import { useApp, useStore } from "../workspace.ts"
import { chordProblem, chordsIn, endsWord, playTwice, writeChords } from "./song-sheet.ts"

// What is typed on the bars and not yet in the song. It holds for the chords it
// was typed on: undo, another key or a request to the AI drop it.
type Draft = { text: string; wrong?: boolean }
type Typed = { on: string[]; drafts: Record<number, Draft> }
const line = 4

export const Harmony = memo(function Harmony({ begins }: { begins: boolean }) {
  const { studio: s } = useApp()
  const { progression, playing, length } = useStore(s, (s) => ({
    progression: s.song.progression,
    playing: s.playing,
    length: lengthOf(s.song),
  }))
  const count = progression.length
  // After the last bar there is an empty one, to go on writing.
  const last = Math.min(count, maxBars - 1)
  const [typed, setTyped] = useState<Typed>({ on: progression, drafts: {} })
  const drafts = typed.on === progression ? typed.drafts : {}
  // What could not be done. It is over when the bars are others.
  const [note, setNote] = useState<{ on: string[]; text: string }>()
  const say = (text: string) => setNote({ on: s.song.progression, text })
  const [chosen, setChosen] = useState(() => Math.floor(mod(s.engine.position, loopBeats(s.song)) / 4))
  const at = Math.min(chosen, count - 1)
  const latest = useRef(typed)
  const cells = useRef<(HTMLInputElement | null)[]>([])
  const wanted = useRef<number>(undefined)
  const hear = useChord(s)
  // Whoever opens the window for the chords finds the bar in the middle of it.
  useEffect(() => {
    if (begins) cells.current[at]?.scrollIntoView({ block: "center" })
  }, [])

  const current = () => (latest.current.on === s.song.progression ? latest.current.drafts : {})
  // Writing on a bar leaves alone what is typed on the others.
  function keep(patch: Record<number, Draft | undefined>, written?: string[], mergeKey?: string) {
    const all = Object.entries({ ...current(), ...patch }).filter(([, draft]) => draft)
    if (written) s.edit(changeChords(s.song, written), mergeKey)
    latest.current = { on: s.song.progression, drafts: Object.fromEntries(all) as Typed["drafts"] }
    setTyped(latest.current)
  }
  const write = (i: number, chord: string) =>
    keep({ [i]: undefined }, s.song.progression.toSpliced(i, 1, chord), "chord-" + i)

  // The bar takes what was typed. A wrong chord stays there, with its reason.
  function leave(i: number) {
    const draft = current()[i]
    if (!draft) return
    const text = draft.text.trim()
    const own: string | undefined = s.song.progression[i]
    // On paper an empty bar repeats the one before.
    const chord = !text || text === "%" ? ((own && s.song.progression[i - 1]) ?? own) : parseChord(text)?.name
    if (chord && chord !== own) write(i, chord)
    else keep({ [i]: chord || !text ? undefined : { text, wrong: true } })
  }
  // A bar that does not exist yet has the focus as soon as it is there.
  function go(to: number) {
    wanted.current = to
    const cell = cells.current[to]
    if (cell) cell.focus()
    else (document.activeElement as HTMLElement | null)?.blur()
  }
  useLayoutEffect(() => {
    if (wanted.current !== undefined) cells.current[wanted.current]?.focus()
  })
  function spread(i: number, words: string[]) {
    const { progression, drafts, left } = writeChords(s.song.progression, i, words)
    const wrong = Object.entries(drafts).map(([bar, text]) => [bar, { text, wrong: true }])
    keep({ [i]: undefined, ...Object.fromEntries(wrong) }, progression)
    if (left) say(`A song can have up to ${maxBars} bars: ${plural(left, "chord")} left out.`)
    go(Math.min(i + words.length - left, maxBars - 1))
  }
  function type(i: number, text: string) {
    const words = chordsIn(text)
    if (words.length > 1) return spread(i, words)
    // A keyboard on the screen says that a word is over only in the text.
    if (endsWord(text)) {
      if (words.length) keep({ [i]: { text: words[0] } })
      return advance(i, 1)
    }
    keep({ [i]: { text, wrong: current()[i]?.wrong && !parseChord(text) } })
  }
  function advance(i: number, step: number) {
    const text = current()[i]?.text.trim()
    if (text && text !== "%" && !parseChord(text)) {
      leave(i)
      cells.current[i]?.select()
      return
    }
    const next = i + step
    const written = i === count && text
    if (next < 0 || next > last + (written ? 1 : 0) || next >= maxBars) return cells.current[i]?.blur()
    go(next)
  }
  function keys(e: KeyboardEvent<HTMLInputElement>, i: number) {
    if ((e.metaKey || e.ctrlKey) && /^[yz]$/i.test(e.key) && !current()[i]) {
      // Nothing is being typed here, so what is undone is the last chord written.
      e.preventDefault()
      s.undo(e.shiftKey || /y/i.test(e.key))
      return requestAnimationFrame(() => {
        // The bar may be gone with it.
        const cell = cells.current[i] ?? cells.current.findLast((cell) => cell)
        cell?.focus()
        cell?.select()
      })
    }
    if (e.metaKey || e.ctrlKey || e.altKey || e.nativeEvent.isComposing) return
    const { selectionStart, selectionEnd, value } = e.currentTarget
    const whole = selectionStart === 0 && selectionEnd === value.length
    if (e.key === "Escape") {
      e.stopPropagation()
      keep({ [i]: undefined })
      return requestAnimationFrame(() => cells.current[i]?.blur())
    }
    let step = 0
    if (e.key === "Enter" || e.key === " ") step = e.shiftKey ? -1 : 1
    else if (e.shiftKey) return
    else if (e.key === "ArrowRight" && (whole || selectionStart === value.length)) step = 1
    else if (e.key === "ArrowLeft" && (whole || selectionEnd === 0)) step = -1
    else if (e.key === "ArrowDown") step = line
    else if (e.key === "ArrowUp") step = -line
    if (!step) return
    e.preventDefault()
    if (Math.abs(step) === line && (i + step < 0 || i + step > last)) return
    advance(i, step)
  }
  function paste(e: ClipboardEvent, i: number) {
    const words = chordsIn(e.clipboardData.getData("text"))
    if (words.length < 2) return
    e.preventDefault()
    spread(i, words)
  }
  function use(chord: string) {
    if (chord === progression[at]) keep({ [at]: undefined })
    else write(at, chord)
    hear(chord)
  }
  // Where there is no room it is said here: a notice would be behind the window.
  function lengthen(change: () => void) {
    try {
      change()
    } catch (e) {
      say((e as Error).message)
    }
  }

  const sounding = useRef(-1)
  useFrames(() => {
    const bar = playing ? Math.floor(mod(s.engine.audiblePosition, loopBeats(s.song)) / 4) : -1
    if (bar === sounding.current) return
    cells.current[sounding.current]?.removeAttribute("data-sounding")
    cells.current[bar]?.setAttribute("data-sounding", "")
    sounding.current = bar
  }, playing)

  const key = keyName(progression[0])
  const minor = key.endsWith("m")
  const lines = Array.from({ length: Math.floor(last / line) + 1 }, (_, i) => i * line)
  return (
    <section className="song-part song-harmony" aria-labelledby="harmony">
      <header>
        <h3 id="harmony">Harmony</h3>
        <small className="caption">
          {plural(count, "bar")} · <span className="digits">{length}</span>
        </small>
        <small className="form-hint">Type on a bar, or paste a whole list</small>
        <Select
          label="Song key"
          value={key}
          onChange={(e) => s.edit(changeKey(s.song, e.target.value))}
          data-tip="Moves the chords and the written notes to another key"
        >
          {pitchNames.map((name) => (
            <option key={name} value={name + (minor ? "m" : "")}>
              {name + (minor ? " minor" : " major")}
            </option>
          ))}
        </Select>
      </header>
      <div
        ref={begins ? beginsHere : undefined}
        className="song-sheet"
        role="group"
        aria-label="Chords, one for each bar"
        tabIndex={-1}
      >
        {lines.map((start) => {
          const bars = Array.from({ length: Math.min(line, last + 1 - start) }, (_, i) => start + i)
          return (
            <Fragment key={start}>
              <span className="digits" aria-hidden="true">
                {start + 1}
              </span>
              {bars.map((i) => {
                const draft = drafts[i] as Draft | undefined
                const same = i > 0 && i < count && progression[i] === progression[i - 1]
                return (
                  <input
                    key={i}
                    ref={(element) => {
                      cells.current[i] = element
                    }}
                    className={[
                      i === at && "chosen",
                      same && !draft && "same",
                      i === count && "next",
                      draft?.wrong && "wrong",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    aria-label={i < count ? "Chord of bar " + (i + 1) : "Add a bar"}
                    aria-invalid={draft?.wrong}
                    aria-describedby={draft?.wrong ? "problem-" + i : undefined}
                    placeholder={i < count ? progression[i - 1] : "+"}
                    autoComplete="off"
                    autoCapitalize="words"
                    spellCheck="false"
                    enterKeyHint="next"
                    value={draft?.text ?? progression[i] ?? ""}
                    onFocus={(e) => {
                      wanted.current = undefined
                      if (i < count) setChosen(i)
                      e.currentTarget.select()
                    }}
                    onBlur={() => leave(i)}
                    onChange={(e) => type(i, e.target.value)}
                    onPaste={(e) => paste(e, i)}
                    onKeyDown={(e) => keys(e, i)}
                  />
                )
              })}
              {bars.map((i) => {
                const draft = drafts[i] as Draft | undefined
                return (
                  draft?.wrong && (
                    <p key={i} id={"problem-" + i} className="song-problem" role="alert">
                      {chordProblem(draft.text)}
                    </p>
                  )
                )
              })}
            </Fragment>
          )
        })}
      </div>
      {note?.on === progression && (
        <p className="song-problem" role="status">
          {note.text}
        </p>
      )}
      <div className="song-bar-tools">
        <span className="form-name">Bar {at + 1}</span>
        <Button
          icon={CopyPlus}
          disabled={count >= maxBars}
          tip={
            count >= maxBars ? `A song can have up to ${maxBars} bars` : "The same bar again, right after it"
          }
          onClick={() =>
            lengthen(() => {
              // Fails here if it does. The studio takes the recorded voice along.
              repeatBar(s.song, at)
              s.repeatBar(at)
            })
          }
        >
          Repeat
        </Button>
        <Button
          icon={Trash2}
          disabled={count < 2}
          tip={count < 2 ? "A song has at least one bar" : "Removes the bar and what is written in it"}
          onClick={() => s.removeBar(at)}
        >
          Delete
        </Button>
        <Button
          icon={Repeat2}
          disabled={count * 2 > maxBars}
          tip={
            count * 2 > maxBars
              ? `A song can have up to ${maxBars} bars`
              : `The whole song twice: ${count * 2} bars to vary`
          }
          className="all"
          onClick={() => lengthen(() => s.commit(playTwice(s.project)))}
        >
          Repeat all<span> {count} bars</span>
        </Button>
      </div>
      <h4 className="caption" id="ideas">
        Go well in {key.replace("m", "")} {minor ? "minor" : "major"}
      </h4>
      <div className="song-ideas" role="group" aria-labelledby="ideas">
        {chordIdeas(progression[0])
          .flat()
          .map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={name === progression[at]}
              onClick={() => use(name)}
            >
              {name}
            </button>
          ))}
      </div>
    </section>
  )
})

// A chord is heard when it is chosen, unless the song is already playing it.
function useChord(s: Studio) {
  const timer = useRef(0)
  const lift = () => {
    clearTimeout(timer.current)
    s.engine.lift("harmony")
  }
  useEffect(() => lift, [])
  return (name: string) => {
    if (s.playing) return
    lift()
    for (const pitch of voiceChord(chordAt(name))) s.engine.press("harmony", clamp(pitch, 21, 108), 0.7)
    timer.current = window.setTimeout(lift, 900)
  }
}
