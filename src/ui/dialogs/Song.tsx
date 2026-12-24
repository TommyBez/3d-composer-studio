import { memo, useEffect, useMemo, useRef, useState } from "react"
import { Pause, Play, Plus, Redo2, Undo2, Users } from "lucide-react"
import { playBand } from "../../music/edits.ts"
import {
  feelOf,
  instruments,
  maxTracks,
  roleOf,
  styleGroups,
  styleInfo,
  swingsOf,
  trackIds,
  tracks,
  type Feel,
  type Song as Music,
  type Style,
} from "../../music/session.ts"
import { Button, Dialog, IconButton, Segmented, Slider } from "../controls.tsx"
import { useApp, useStore } from "../workspace.ts"
import { Harmony } from "./song-chords.tsx"
import { leaveField, Row, Stepper } from "./song-form.tsx"
import { playersChanged, reachOf } from "./song-sheet.ts"
import { StyleList } from "./song-styles.tsx"
import "./song.css"

// A phone shows one part at a time.
const parts = [
  { value: "style", name: "Style" },
  { value: "groove", name: "Groove" },
  { value: "harmony", name: "Harmony" },
] as const
type Part = (typeof parts)[number]["value"]

export default function Song() {
  const { ui } = useApp()
  const [first] = useState<Part>(ui.browsing.part ?? "style")
  const [part, setPart] = useState(first)
  return (
    <Dialog title="Song" close={ui.close} className="song-dialog" footer={<Footer />}>
      <div className="song-page" data-part={part} onKeyDownCapture={leaveField}>
        <Segmented
          label="Part of the song"
          className="song-tabs"
          value={part}
          options={parts}
          change={setPart}
        />
        <StyleList begins={first === "style"} />
        <div className="song-settings">
          <ChosenStyle />
          <Groove />
          <Harmony begins={first === "harmony"} />
        </div>
      </div>
    </Dialog>
  )
}

const groupOf = (style: Style) =>
  Object.entries(styleGroups).find(([, styles]) => (styles as readonly Style[]).includes(style))![0]

const ChosenStyle = memo(function ChosenStyle() {
  const { studio: s } = useApp()
  const { song } = useStore(s, (s) => ({ song: s.song }))
  const { style } = song
  const { band, range } = styleInfo[style]
  const heard = trackIds(song).filter((id) => song.tracks[id].enabled)
  const players = band.map(([role, sound]) => ({
    role,
    sound,
    plays: heard.some((id) => roleOf(id) === role && song.tracks[id].instrument === sound),
  }))
  const complete = players.every(({ plays }) => plays)
  const crowded = heard.some((id) => id !== "vocal")
  // What the button has done, for as long as its players stay as they are.
  const [last, setLast] = useState<{ song: Music; change: string }>()
  const change = last?.song.tracks === song.tracks && last.song.style === style && last.change
  function switchBand() {
    const next = playBand(song)
    s.edit(next)
    setLast({ song: next, change: playersChanged(song, next) })
  }
  // Only in a song that is almost full there may be no room for it.
  const refused = useMemo(() => {
    if (complete || trackIds(song).length + band.length <= maxTracks) return
    try {
      playBand(song)
    } catch (e) {
      return (e as Error).message
    }
  }, [song, band, complete])
  return (
    <section className="song-part song-style" aria-labelledby="style">
      <header>
        <h3 id="style">{style === "Free" ? "No style" : style}</h3>
        <small className="caption">
          {style === "Free" ? "A plain pulse" : `${groupOf(style)} · ${range[0]} to ${range[1]} BPM`}
        </small>
      </header>
      <p>Sets swing, feel and what the players do. Your notes stay as they are.</p>
      <p className="form-hint song-reach">{reachOf(song)}</p>
      <div className="song-band">
        <ul aria-label={"The band of " + style}>
          {players.map(({ role, sound, plays }, i) => (
            <li
              key={i}
              className={plays ? "plays" : undefined}
              style={{ "--accent": tracks[role].color } as object}
            >
              {plays ? <i aria-hidden="true" /> : <Plus size={11} strokeWidth={3} aria-hidden="true" />}
              {instruments[sound]}
              {plays && <span className="unseen">, already plays</span>}
            </li>
          ))}
        </ul>
        <Button
          icon={Users}
          disabled={complete || !!refused}
          tip={
            complete
              ? "All its players are in the song"
              : (refused ?? (crowded ? "Changes the players" : "Joins the song") + ". What you wrote stays")
          }
          onClick={switchBand}
        >
          {complete ? "The band plays" : crowded ? "Switch to its band" : "Add the band"}
        </Button>
      </div>
      <p className="form-hint song-change" role="status">
        {change}
      </p>
      {refused && <p className="form-hint">No room for this band. {refused}</p>}
    </section>
  )
})

const feelNames: { value: Feel; name: string }[] = [
  { value: "grid", name: "On the grid" },
  { value: "live", name: "Live" },
  { value: "laid-back", name: "Laid back" },
]
const feelHints: Record<Feel, string> = {
  grid: "On the beat, like a machine",
  live: "Players breathe around the beat",
  "laid-back": "A little behind the beat",
}

const Groove = memo(function Groove() {
  const { studio: s } = useApp()
  const { style, bpm, swing, swings, feel } = useStore(s, ({ song }) => ({
    style: song.style,
    bpm: song.bpm,
    swing: song.swing,
    swings: swingsOf(song),
    feel: feelOf(song),
  }))
  const usual = styleInfo[style]
  const setTempo = (bpm: number) => s.edit({ bpm }, "tempo")
  const tap = useTap(setTempo)
  return (
    <section className="song-part song-groove" aria-labelledby="groove">
      <header>
        <h3 id="groove">Groove</h3>
      </header>
      <Row name="Tempo">
        <Stepper
          label="Tempo"
          less="Slower"
          more="Faster"
          unit="BPM"
          value={bpm}
          min={55}
          max={200}
          change={setTempo}
        />
        <Button
          keys="T"
          tip="Tap in time with the music"
          onPointerDown={tap}
          onClick={(e) => {
            if (!e.detail) tap()
          }}
        >
          Tap
        </Button>
        {style !== "Free" && bpm !== usual.bpm && (
          <Button onClick={() => setTempo(usual.bpm)}>Use its {usual.bpm} BPM</Button>
        )}
      </Row>
      <Row name="Swing">
        <Slider
          label="Swing"
          value={swing}
          neutral={usual.swing}
          change={(swing) => s.edit({ swing }, "swing")}
        />
        <output className="digits">{Math.round(swing * 100)}%</output>
        <Segmented
          label="Swing on"
          value={String(swings)}
          options={[
            { value: "8", name: "1/8" },
            { value: "16", name: "1/16" },
          ]}
          change={(value) => s.edit({ swings: value === "8" ? 8 : 16 })}
        />
        <small className="form-hint">
          {swing === 0 ? "Straight, all even" : "Long and short " + (swings === 8 ? "eighths" : "sixteenths")}
        </small>
      </Row>
      <Row name="Feel">
        <Segmented label="Feel" value={feel} options={feelNames} change={(feel) => s.edit({ feel })} />
        <small className="form-hint">{feelHints[feel]}</small>
      </Row>
    </section>
  )
})

// The tempo of the last taps, from the button or from T. A pause starts over.
function useTap(change: (bpm: number) => void) {
  const taps = useRef<number[]>([])
  function tap() {
    const now = performance.now()
    const recent = taps.current.filter((time) => now - time < 3600).slice(-5)
    if (recent.length && now - recent.at(-1)! > 1250) recent.length = 0
    if (recent.length) {
      const bpm = Math.round((60000 * recent.length) / (now - recent[0]))
      change(Math.min(200, Math.max(55, bpm)))
    }
    taps.current = [...recent, now]
  }
  const latest = useRef(tap)
  useEffect(() => {
    latest.current = tap
  })
  useEffect(() => {
    function keys(e: globalThis.KeyboardEvent) {
      if (e.defaultPrevented || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key.toLowerCase() === "t" && !/^(INPUT|SELECT)$/.test((e.target as HTMLElement).tagName))
        latest.current()
    }
    window.addEventListener("keydown", keys)
    return () => window.removeEventListener("keydown", keys)
  }, [])
  return tap
}

function Footer() {
  const { studio: s, ui } = useApp()
  const { playing, sound, undo, redo } = useStore(s, (s) => ({
    playing: s.playing,
    sound: !!s.hasSound,
    undo: s.previous.length > 0,
    redo: s.future.length > 0,
  }))
  return (
    <div className="song-footer">
      <Button
        icon={playing ? Pause : Play}
        keys="Space"
        disabled={!sound && !playing}
        tip={sound || playing ? undefined : "Nothing to hear yet. Add the band"}
        onClick={s.toggle}
      >
        {playing ? "Pause" : "Play"}
      </Button>
      <IconButton icon={Undo2} label="Undo" keys="Mod+Z" disabled={!undo} onClick={() => s.undo()} />
      <IconButton
        icon={Redo2}
        label="Redo"
        keys="Shift+Mod+Z"
        disabled={!redo}
        onClick={() => s.undo(true)}
      />
      <small className="form-hint">Every change is heard at once.</small>
      <Button kind="primary" onClick={ui.close}>
        Done
      </Button>
    </div>
  )
}
