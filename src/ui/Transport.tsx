import { memo, useEffect, useRef, useState, type FormEvent } from "react"
import {
  Check,
  ChevronDown,
  Minus,
  Pause,
  Play,
  Plus,
  SkipBack,
  Square,
  TimerReset,
  Users,
} from "lucide-react"
import {
  changeKey,
  feelOf,
  loopBeats,
  maxBars,
  styleGroups,
  styleInfo,
  swingsOf,
  type Feel,
  type Style,
} from "../music/session.ts"
import { playBand } from "../music/edits.ts"
import { clamp, keyName, mod, parseChord, pitchNames } from "../music/theory.ts"
import { IconButton, Range, Sheet, useFrame, useStudio, type Controls } from "./common.tsx"
import { bandNames } from "./instruments.ts"

const feels: Record<Feel, string> = { grid: "On the grid", live: "Live", "laid-back": "Laid back" }
// Four bars on a line, as on a lead sheet.
const sheet = (progression: string[]) =>
  Array.from({ length: Math.ceil(progression.length / 4) }, (_, i) =>
    progression.slice(i * 4, i * 4 + 4).join(" "),
  ).join("\n")

export const Transport = memo(function Transport({ studio: s, active, show }: Controls) {
  const {
    locked,
    playing,
    bpm,
    chord: first,
  } = useStudio(s, (s) => ({
    locked: s.locked,
    playing: s.playing,
    bpm: s.song.bpm,
    chord: s.hasSound ? s.song.progression[0] : "4/4",
  }))
  const beat = useRef<HTMLSpanElement>(null)
  const chord = useRef<HTMLElement>(null)
  useFrame(() => {
    const { song } = s
    const at = mod(s.engine.audiblePosition, loopBeats(song))
    // Compare with the page itself, which React writes as well. Rewriting the
    // same text would lay the bar out again on every frame.
    const name = s.hasSound ? song.progression[Math.floor(at / 4)] : "4/4"
    if (chord.current && chord.current.textContent !== name) chord.current.textContent = name
    const lights = beat.current?.children ?? []
    const current = s.playing ? Math.floor(at % 4) : -1
    for (let i = 0; i < lights.length; i++)
      if (lights[i].classList.contains("lit") !== (i === current)) lights[i].classList.toggle("lit")
  }, 30)
  return (
    <div className="transport glass group">
      <IconButton
        icon={SkipBack}
        label="Back to start · Home"
        disabled={locked}
        onClick={() => s.engine.seek()}
        size={16}
      />
      <IconButton
        className="primary play"
        icon={locked ? Square : playing ? Pause : Play}
        size={17}
        label={locked ? "Finish recording" : playing ? "Pause · Space" : "Play · Space"}
        onClick={s.toggle}
      />
      <button
        className={"tempo-toggle" + (active === "transport" ? " selected" : "")}
        onClick={() => show("transport")}
        aria-label="Tempo, chords and style"
        aria-expanded={active === "transport"}
      >
        <span className="bpm">
          {bpm}
          <small>BPM</small>
        </span>
        <i className="divider" />
        <span className="current-chord">
          <b ref={chord}>{first}</b>
          <span className="beats" ref={beat}>
            <i />
            <i />
            <i />
            <i />
          </span>
        </span>
        <ChevronDown size={14} />
      </button>
    </div>
  )
})

export function TransportSheet({ studio: s, show }: Controls) {
  const { song, locked } = useStudio(s, (s) => ({ song: s.song, locked: s.locked }))
  const [chords, setChords] = useState(() => sheet(song.progression))
  const [bpm, setBpm] = useState(String(song.bpm))
  const [error, setError] = useState("")
  // Undo, presets and voice commands change the song while the sheet is open.
  useEffect(() => setChords(sheet(song.progression)), [song.progression])
  useEffect(() => setBpm(String(song.bpm)), [song.bpm])
  const taps = useRef<number[]>([])
  function tempo(n: number) {
    const number = clamp(Math.round(n || song.bpm), 55, 200)
    if (song.bpm !== number) s.edit({ bpm: number }, "tempo")
    setBpm(String(number))
  }
  function tap() {
    const t = performance.now()
    const recent = taps.current.filter((n) => t - n < 3600).slice(-5)
    if (recent.length && t - recent.at(-1)! > 1250) recent.length = 0
    if (recent.length) tempo((60000 * recent.length) / (t - recent[0]))
    taps.current = [...recent, t]
  }
  function apply(event: FormEvent) {
    event.preventDefault()
    const symbols = chords
      .trim()
      .split(/[\s,|·]+/)
      .map(parseChord)
    if (symbols.length > maxBars || !symbols.length || !symbols.every((c) => c !== null)) {
      setError(`Use 1 to ${maxBars} chords, for example Am7 D7 Gmaj7 C.`)
      return
    }
    s.edit({ progression: symbols.map((c) => c.name) })
    setError("")
    show()
  }
  function addBand() {
    try {
      s.edit(playBand(song))
    } catch (e) {
      s.error((e as Error).message)
    }
  }
  const usual = styleInfo[song.style].bpm
  const key = keyName(song.progression[0])
  const minor = key.endsWith("m")
  return (
    <Sheet title="Tempo and harmony" show={show} className="timing">
      <fieldset disabled={locked}>
        <div className="tempo-edit">
          <IconButton icon={Minus} label="Slower" onClick={() => tempo(song.bpm - 1)} />
          <label>
            <input
              aria-label="BPM"
              value={bpm}
              type="number"
              min={55}
              max={200}
              onChange={(e) => setBpm(e.target.value)}
              onBlur={() => tempo(+bpm)}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur()
              }}
            />{" "}
            BPM
          </label>
          <IconButton icon={Plus} label="Faster" onClick={() => tempo(song.bpm + 1)} />
          <button className="soft-action" onClick={tap}>
            <TimerReset size={15} /> Tap
          </button>
        </div>
        <Range label="Tempo" min={55} max={200} value={song.bpm} change={tempo} />
        <div className="lined preset">
          <label htmlFor="preset">Style preset</label>
          {song.style !== "Free" && song.bpm !== usual && (
            <button onClick={() => tempo(usual)}>Use its {usual} BPM</button>
          )}
        </div>
        <select
          id="preset"
          aria-describedby="preset-help"
          value={song.style}
          onChange={(e) => s.applyStyle(e.target.value as Style)}
        >
          {Object.entries(styleGroups).map(([group, styles]) => (
            <optgroup key={group} label={group}>
              {styles.map((style) => (
                <option key={style}>{style}</option>
              ))}
            </optgroup>
          ))}
        </select>
        <p id="preset-help">
          A preset only sets the feel and fills in parts not written yet. Your notes stay as they are.
        </p>
        <button className="soft-action band" onClick={addBand}>
          <Users size={15} />
          <span>
            Add the band
            <small>{bandNames(song.style)}</small>
          </span>
        </button>
        <label className="lined">
          Swing <span>{Math.round(song.swing * 100)}%</span>
        </label>
        <Range
          label="Swing"
          value={Math.round(song.swing * 100)}
          change={(n) => s.edit({ swing: n / 100 }, "swing")}
        />
        <div className="columns thirds">
          <label>
            Swing on
            <select
              value={swingsOf(song)}
              onChange={(e) => s.edit({ swings: e.target.value === "8" ? 8 : 16 })}
            >
              <option value={8}>1/8 notes</option>
              <option value={16}>1/16 notes</option>
            </select>
          </label>
          <label>
            Feel
            <select value={feelOf(song)} onChange={(e) => s.edit({ feel: e.target.value as Feel })}>
              {Object.entries(feels).map(([feel, name]) => (
                <option key={feel} value={feel}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Key
            <select value={key} onChange={(e) => s.edit(changeKey(song, e.target.value))}>
              {pitchNames.map((name) => (
                <option key={name}>{name + (minor ? "m" : "")}</option>
              ))}
            </select>
          </label>
        </div>
        <form className="chord-form" onSubmit={apply}>
          <label htmlFor="chords">
            Chords <small>One per bar, up to {maxBars}</small>
          </label>
          <div>
            <textarea
              id="chords"
              spellCheck="false"
              maxLength={600}
              rows={clamp(chords.split("\n").length, 1, 8)}
              value={chords}
              onChange={(e) => setChords(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return
                e.preventDefault()
                e.currentTarget.form?.requestSubmit()
              }}
            />
            <IconButton type="submit" className="primary" icon={Check} label="Apply chords" />
          </div>
          {error && <small role="alert">{error}</small>}
        </form>
      </fieldset>
    </Sheet>
  )
}
