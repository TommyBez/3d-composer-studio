import { memo, useRef, useState, type FormEvent } from "react"
import { Check, ChevronDown, Minus, Pause, Play, Plus, SkipBack, Square, TimerReset } from "lucide-react"
import { changeKey, loopBeats, styles } from "../music/session.ts"
import { clamp, keyName, mod, parseChord, pitchNames } from "../music/theory.ts"
import { IconButton, Range, Sheet, useFrame, useStudio, type Controls } from "./common.tsx"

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
        label="Torna all’inizio · Home"
        disabled={locked}
        onClick={() => s.engine.seek()}
        size={16}
      />
      <IconButton
        className="primary play"
        icon={locked ? Square : playing ? Pause : Play}
        size={17}
        label={locked ? "Termina registrazione" : playing ? "Pausa · Spazio" : "Riproduci · Spazio"}
        onClick={s.toggle}
      />
      <button
        className={"tempo-toggle" + (active === "transport" ? " selected" : "")}
        onClick={() => show("transport")}
        aria-label="Tempo, accordi e stile"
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
  const [chords, setChords] = useState(song.progression.join(" "))
  const [bpm, setBpm] = useState(String(song.bpm))
  const [error, setError] = useState("")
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
    if (symbols.length > 8 || !symbols.length || !symbols.every((c) => c !== null)) {
      setError("Usa da 1 a 8 accordi, per esempio Am7 D7 Gmaj7 C.")
      return
    }
    s.edit({ progression: symbols.map((c) => c.name) })
    setChords(symbols.map((c) => c.name).join(" "))
    setError("")
    show()
  }
  const key = keyName(song.progression[0])
  const minor = key.endsWith("m")
  return (
    <Sheet title="Tempo e armonia" show={show} className="timing">
      <fieldset disabled={locked}>
        <div className="tempo-edit">
          <IconButton icon={Minus} label="Rallenta" onClick={() => tempo(song.bpm - 1)} />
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
          <IconButton icon={Plus} label="Accelera" onClick={() => tempo(song.bpm + 1)} />
          <button className="soft-action" onClick={tap}>
            <TimerReset size={15} /> Tap
          </button>
        </div>
        <Range label="Tempo" min={55} max={200} value={song.bpm} change={tempo} />
        <div className="columns">
          <label>
            Stile
            <select
              value={song.style}
              onChange={(e) => s.edit({ style: e.target.value as typeof song.style })}
            >
              {styles.map((style) => (
                <option key={style}>{style}</option>
              ))}
            </select>
          </label>
          <label>
            Tonalità
            <select
              value={key}
              onChange={(e) => {
                const next = changeKey(song, e.target.value)
                setChords(next.progression.join(" "))
                s.edit(next)
              }}
            >
              {pitchNames.map((name) => (
                <option key={name}>{name + (minor ? "m" : "")}</option>
              ))}
            </select>
          </label>
        </div>
        <label className="lined">
          Swing <span>{Math.round(song.swing * 100)}%</span>
        </label>
        <Range
          label="Swing"
          value={Math.round(song.swing * 100)}
          change={(n) => s.edit({ swing: n / 100 }, "swing")}
        />
        <form className="chord-form" onSubmit={apply}>
          <label htmlFor="chords">
            Accordi <small>Uno per battuta</small>
          </label>
          <div>
            <input
              id="chords"
              spellCheck="false"
              maxLength={96}
              value={chords}
              onChange={(e) => setChords(e.currentTarget.value)}
            />
            <IconButton type="submit" className="primary" icon={Check} label="Applica accordi" />
          </div>
          {error && <small role="alert">{error}</small>}
        </form>
      </fieldset>
    </Sheet>
  )
}
