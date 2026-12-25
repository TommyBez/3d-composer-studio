import { memo, useEffect, useRef, type CSSProperties, type PointerEvent, type ReactNode } from "react"
import {
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  Dices,
  KeyboardMusic,
  Mic,
  Minus,
  Play,
  Plus,
  RotateCcw,
  Square,
  Trash2,
  Upload,
} from "lucide-react"
import { plugged } from "../../audio/desk.ts"
import { compOf, driveOf } from "../../audio/house.ts"
import { entry, type SynthSound } from "../../music/catalog.ts"
import {
  instruments,
  isPitched,
  roleOf,
  strip,
  synthesis,
  trackName,
  type Channel,
  type Instrument,
  type TrackId,
} from "../../music/session.ts"
import { isResting } from "../../music/bars.ts"
import { mod } from "../../music/theory.ts"
import { TrackMenu, useRename } from "../arranger/TrackRow.tsx"
import { Button, IconButton, Knob, Toggle, walkRadios } from "../controls.tsx"
import { soundGroups, trackColor } from "../instruments.ts"
import { drag } from "../pointer.ts"
import { showPan } from "../levels.ts"
import { shownTrack, useApp, useStore } from "../workspace.ts"
import "./inspector.css"

// The column at the side of the arrangement.
export const Inspector = memo(function Inspector() {
  return (
    <aside className="tile inspector" aria-label="Sound">
      <SoundPanel />
    </aside>
  )
})

export function SoundPanel() {
  const { studio: s } = useApp()
  const { id } = useStore(s, (s) => ({ id: s.tracks.length ? shownTrack(s.song, s.selected) : undefined }))
  if (!id)
    return (
      <p className="sound-empty">
        The sound of the selected track will be here: its instrument, its tone and its place in the room.
      </p>
    )
  return <Sound key={id} id={id} />
}

const sends = { pan: "Pan", reverb: "Reverb", delay: "Delay" }
const shape = { tone: "Filter", ...synthesis }
type Param = "pan" | "reverb" | "delay" | "tone" | keyof typeof synthesis | keyof typeof strip

const Sound = memo(function Sound({ id }: { id: TrackId }) {
  const { studio: s, ui } = useApp()
  const {
    channel: c,
    song,
    playing,
    previewing,
    locked,
  } = useStore(s, (s) => ({
    channel: s.song.tracks[id],
    song: s.song,
    playing: s.playing,
    previewing: s.engine.auditioning === id,
    locked: s.locked,
  }))
  const [field, rename] = useRename(id)
  useEffect(() => () => s.engine.stopAudition(), [s, id])
  if (!c) return null
  const name = trackName(id, song)
  const voice = id === "vocal"
  const usual: Partial<Record<Param, number>> = {
    tone: 0.8,
    comp: compOf({ ...song, tracks: { ...song.tracks, [id]: { ...c, comp: undefined } } }, id),
    drive: driveOf({ ...song, tracks: { ...song.tracks, [id]: { ...c, drive: undefined } } }, id),
  }
  const knob = (param: Param, label: string) => (
    <Knob
      key={param}
      label={name + " " + label.toLowerCase()}
      name={label}
      value={c[param] ?? usual[param] ?? 0.5}
      min={param === "pan" ? -1 : 0}
      neutral={param === "pan" ? 0 : (usual[param] ?? (param in sends ? 0 : 0.5))}
      show={
        param === "pan"
          ? showPan
          : param === "low" || param === "mid" || param === "high"
            ? decibels
            : undefined
      }
      disabled={locked}
      change={(value) => s.track(id, { [param]: value }, id + "-" + param)}
    />
  )
  // Every knob of a group goes back to what suits the track, if any is elsewhere.
  const reset = (params: Param[]) => {
    const percent = (param: Param, value = usual[param] ?? 0.5) => Math.round(100 * value)
    const moved = params.some((param) => percent(param, c[param]) !== percent(param))
    const { tone } = usual
    const blank = Object.fromEntries(params.map((param) => [param, param === "tone" ? tone : undefined]))
    return moved ? () => s.track(id, blank as Partial<Channel>) : undefined
  }
  const bands = Object.keys(strip) as (keyof typeof strip)[]
  const shared = s.tracks.filter((other) => plugged(song, other)).length > 1
  return (
    <div className="sound" style={{ "--accent": trackColor(id) } as CSSProperties}>
      <div className="sound-column">
        <header>
          <i className="dot" />
          {field ?? <h2 className="cut">{name}</h2>}
          <TrackMenu id={id} rename={rename} />
          {!voice && (
            <IconButton
              icon={previewing ? Square : Play}
              size={14}
              className="small"
              label={(previewing ? "Stop previewing " : "Preview ") + name}
              active={previewing}
              disabled={playing || locked || !c.volume || !song.volume || c.notes?.length === 0}
              onClick={() => (previewing ? s.engine.stopAudition() : void s.engine.audition(id))}
            />
          )}
        </header>
        {voice ? <VoicePicker /> : <InstrumentPicker id={id} />}
        {!voice && (
          <Group title="Shape" reset={reset(Object.keys(shape) as Param[])}>
            {(Object.keys(shape) as (keyof typeof shape)[]).map((param) => knob(param, shape[param]))}
          </Group>
        )}
      </div>
      <div className="sound-column">
        <Group title="Channel" reset={reset(bands)}>
          {bands.map((param) => knob(param, param === "comp" ? "Comp" : strip[param]))}
        </Group>
        <Group title="Place">
          {(Object.keys(sends) as (keyof typeof sends)[]).map((param) => knob(param, sends[param]))}
          {voice && knob("tone", "Filter")}
          {isPitched(id) && (
            <div className="stepper" role="group" aria-label={name + " octave"}>
              <span>
                <IconButton
                  icon={Minus}
                  size={13}
                  className="small"
                  label="Octave down"
                  disabled={locked || c.octave <= -2}
                  onClick={() => s.track(id, { octave: c.octave - 1 })}
                />
                <b className="digits">{(c.octave > 0 ? "+" : "") + c.octave}</b>
                <IconButton
                  icon={Plus}
                  size={13}
                  className="small"
                  label="Octave up"
                  disabled={locked || c.octave >= 2}
                  onClick={() => s.track(id, { octave: c.octave + 1 })}
                />
              </span>
              <small>Octave</small>
            </div>
          )}
        </Group>
        {plugged(song, id) && (
          <div className="effects" role="group" aria-label="Chord effects">
            {(["leslie", "phaser"] as const).map((effect) => (
              <Toggle
                key={effect}
                on={song[effect]}
                data-tip={shared ? "Shared by the chord keyboards" : undefined}
                disabled={locked}
                onClick={() => s.edit({ [effect]: !song[effect] })}
              >
                {effect === "leslie" ? "Rotary speaker" : "Phaser"}
              </Toggle>
            ))}
          </div>
        )}
      </div>
      <div className="sound-column">
        {!voice && <Pattern id={id} />}
        <Bars id={id} />
        {ui.dock !== "notes" && !voice && (
          <Button icon={KeyboardMusic} className="wide" onClick={() => ui.set({ dock: "notes" })}>
            Edit notes
          </Button>
        )}
      </div>
    </div>
  )
})
// The three bands go from -12 to +12 dB.
const decibels = (value: number) => {
  const db = (value - 0.5) * 24
  return (db > 0.04 ? "+" : "") + db.toFixed(1)
}

function Group({ title, reset, children }: { title: string; reset?: () => void; children: ReactNode }) {
  return (
    <section className="group" aria-label={title}>
      <h3 className="caption">
        {title}
        {reset && (
          <button className="link" onClick={reset} aria-label={"Reset " + title.toLowerCase()}>
            Reset
          </button>
        )}
      </h3>
      <div className="knobs">{children}</div>
    </section>
  )
}

function InstrumentPicker({ id }: { id: TrackId }) {
  const { studio: s, ui } = useApp()
  const { name, instrument, style, locked } = useStore(s, ({ song, locked }) => ({
    name: trackName(id, song),
    instrument: song.tracks[id].instrument,
    style: song.style,
    locked,
  }))
  // The arrows walk the sounds in the order of the browser.
  function step(by: number) {
    const sounds = soundGroups(roleOf(id), style).flatMap(([, sounds]) => sounds)
    const next = sounds[mod(sounds.indexOf(instrument) + by, sounds.length)]
    s.track(id, { instrument: next, enabled: true }, "sound-" + id)
    if (!s.playing) void s.engine.audition(id)
  }
  const { family } = entry(instrument as SynthSound)
  return (
    <div className="instrument">
      <IconButton icon={ChevronLeft} label="Previous instrument" disabled={locked} onClick={() => step(-1)} />
      <button
        type="button"
        className="instrument-name"
        aria-label={name + " instrument, " + instruments[instrument]}
        data-tip="Choose another instrument"
        disabled={locked}
        onClick={() => ui.open("browser", { replace: id })}
      >
        <span>
          <b className="cut">{instruments[instrument]}</b>
          <small>{family}</small>
        </span>
        <ChevronsUpDown size={14} />
      </button>
      <IconButton icon={ChevronRight} label="Next instrument" disabled={locked} onClick={() => step(1)} />
    </div>
  )
}

function Pattern({ id }: { id: TrackId }) {
  const { studio: s } = useApp()
  const { variant, written, locked } = useStore(s, ({ song, locked }) => {
    const { variant, notes, figure, pattern } = song.tracks[id]
    return { variant, written: !!(notes || figure || pattern), locked }
  })
  const change = (by: number) =>
    s.track(id, { enabled: true, variant: mod(variant + by, 12), notes: undefined })
  return (
    <section className="group" aria-label="Part">
      <h3 className="caption">Part</h3>
      <div className="part">
        <span>
          {written ? "Written by hand" : "Pattern " + ((variant % 12) + 1) + " of 12"}
          <small>{written ? "It stays as it is with any style" : "Follows chords and style"}</small>
        </span>
        {written ? (
          <IconButton
            icon={RotateCcw}
            size={15}
            label="Back to an automatic part"
            disabled={locked}
            onClick={() => s.track(id, { notes: undefined })}
          />
        ) : (
          <IconButton
            icon={ChevronLeft}
            size={15}
            label="Previous pattern"
            disabled={locked}
            onClick={() => change(-1)}
          />
        )}
        {!written && (
          <IconButton
            icon={ChevronRight}
            size={15}
            label="Next pattern"
            disabled={locked}
            onClick={() => change(1)}
          />
        )}
        <IconButton
          icon={Dices}
          size={15}
          label="Another pattern"
          disabled={locked}
          onClick={() => change(5)}
        />
      </div>
    </section>
  )
}

// The bars of the song, as lights: a track is silent where they are off.
function Bars({ id }: { id: TrackId }) {
  const { studio: s } = useApp()
  const { song, locked } = useStore(s, ({ song, locked }) => ({ song, locked }))
  const stroke = useRef({ count: 0, mouse: false })
  const count = song.progression.length
  if (count < 2) return null
  const name = trackName(id, song)
  // One stroke of the mouse does the same to all the bars it crosses. A finger
  // may only want to scroll the page: it changes one when it is lifted.
  function press(e: PointerEvent) {
    const strip = e.currentTarget
    const barAt = (x: number, y: number) => {
      const cell = document.elementFromPoint(x, y)
      return strip.contains(cell) ? (cell as HTMLElement).dataset.bar : undefined
    }
    stroke.current.mouse = e.pointerType === "mouse"
    const first = barAt(e.clientX, e.clientY)
    if (!stroke.current.mouse || e.button || locked || !first) return
    const on = !isResting(s.song, id, +first)
    const key = "rests-" + ++stroke.current.count
    s.rest(id, [+first], on, key)
    drag(e, {
      move(_dx, _dy, { clientX, clientY }) {
        const bar = barAt(clientX, clientY)
        if (bar) s.rest(id, [+bar], on, key)
      },
    })
  }
  return (
    <section className="group" aria-label="Bars">
      <h3 className="caption">
        Plays in
        {!!song.tracks[id].rests?.length && (
          <button
            className="link"
            disabled={locked}
            onClick={() => s.rest(id, song.tracks[id].rests!, false)}
          >
            Every bar
          </button>
        )}
      </h3>
      <div className={count > 32 ? "bars-played crowded" : "bars-played"} onPointerDown={press}>
        {song.progression.map((_, bar) => {
          const plays = !isResting(song, id, bar)
          return (
            <button
              key={bar}
              type="button"
              data-bar={bar}
              aria-pressed={plays}
              aria-label={`${name} plays in bar ${bar + 1}`}
              data-tip={`Bar ${bar + 1} · ${plays ? "Plays" : "Rests"}`}
              disabled={locked}
              onClick={(e) => !(e.detail && stroke.current.mouse) && s.rest(id, [bar], plays)}
            />
          )
        })}
      </div>
    </section>
  )
}

const voices: [Instrument, string][] = [
  ["natural", "Tuned to the chords, leveled and doubled."],
  ["choir", "Harmonies that follow the chords."],
  ["bright", "Tuned, one octave up with a lighter timbre."],
  ["deep", "Tuned, one octave down with a darker timbre."],
  ["original", "The take as it was recorded."],
]
function VoicePicker() {
  const { studio: s } = useApp()
  const { instrument, take, locked } = useStore(s, ({ song, project, locked }) => ({
    instrument: song.tracks.vocal.instrument,
    take: !!project.take,
    locked,
  }))
  const file = useRef<HTMLInputElement>(null)
  const choose = (voice: Instrument) => s.track("vocal", { instrument: voice, enabled: take })
  return (
    <div className="voice">
      <div
        className="voices"
        role="radiogroup"
        aria-label="Voice sound"
        onKeyDown={walkRadios(
          voices.map(([voice]) => voice),
          instrument,
          choose,
        )}
      >
        {voices.map(([voice]) => (
          <button
            key={voice}
            type="button"
            role="radio"
            className="toggle"
            aria-checked={voice === instrument}
            tabIndex={voice === instrument ? 0 : -1}
            disabled={locked}
            onClick={() => choose(voice)}
          >
            {instruments[voice]}
          </button>
        ))}
      </div>
      <p>{voices.find(([voice]) => voice === instrument)?.[1]}</p>
      <div className="row">
        <Button icon={Mic} disabled={locked} onClick={() => void s.recorder.begin("vocal")}>
          {take ? "Record again" : "Record"}
        </Button>
        <Button icon={Upload} disabled={locked} onClick={() => file.current?.click()}>
          Import
        </Button>
        {take && (
          <IconButton
            icon={Trash2}
            label="Delete recording"
            disabled={locked}
            onClick={() => s.removeTake()}
          />
        )}
        <input
          ref={file}
          type="file"
          className="unseen"
          tabIndex={-1}
          accept="audio/*"
          aria-label="Import voice"
          onChange={(e) => {
            const chosen = e.target.files?.[0]
            e.target.value = ""
            if (chosen) void s.openFile(chosen, "vocal")
          }}
        />
      </div>
    </div>
  )
}
