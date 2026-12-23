import { memo, useEffect, useRef, useState, type CSSProperties } from "react"
import {
  AudioLines,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Dices,
  Grid2x2,
  Plus,
  Power,
  RotateCcw,
  Square,
  Trash2,
  Upload,
  Volume2,
} from "lucide-react"
import { entry, hitNames, kitHits, type SynthSound } from "../music/catalog.ts"
import { arrangeTrack } from "../music/score.ts"
import {
  audible,
  instruments,
  isExtra,
  isPitched,
  loopBeats,
  maxTracks,
  roleOf,
  roles,
  trackIds,
  trackName,
  synthesis,
  synthParams,
  type Instrument,
  type Note,
  type TrackId,
} from "../music/session.ts"
import { clamp, noteName } from "../music/theory.ts"
import type { Studio } from "../studio.ts"
import { IconButton, Range, Sheet, SoundOptions, useStudio, type Controls } from "./common.tsx"
import { isFree, soundGroups, trackColor } from "./instruments.ts"
import { InstrumentPicker } from "./Picker.tsx"

type Expand = { expand: (id?: TrackId) => void }
type Strip = { studio: Studio; id: TrackId }
const sends = { reverb: "Reverb", delay: "Delay", tone: "Filter", pan: "Pan" }
const sendNames = Object.keys(sends) as (keyof typeof sends)[]
const voiceNotes: Partial<Record<Instrument, string>> = {
  natural: "Tuned to the chords, leveled and doubled.",
  choir: "Harmonies that follow the chords.",
  bright: "Tuned, one octave up with a lighter timbre.",
  deep: "Tuned, one octave down with a darker timbre.",
  original: "The take as recorded.",
}
const labels = { ...sends, ...synthesis }
const ChannelSettings = memo(function ChannelSettings({
  studio: s,
  id,
  show,
  expand,
}: Strip & Pick<Controls, "show"> & Expand) {
  const [grid, setGrid] = useState(false)
  const [design, setDesign] = useState(false)
  const c = useStudio(s, ({ song, project, playing, engine }) => {
    // The strip above shows the fader. Moving it must not draw the settings.
    const { enabled: _, solo: __, volume, ...sound } = song.tracks[id]
    return {
      ...sound,
      style: song.style,
      muted: !volume || !song.volume,
      leslie: song.leslie,
      phaser: song.phaser,
      playing,
      previewing: engine.auditioning === id,
      hasTake: !!project.take,
    }
  })
  const { previewing } = c
  const name = trackName(id)
  const color = trackColor(id)
  useEffect(() => () => s.engine.stopAudition(), [s, id])
  return (
    <div className="settings">
      <div className="instrument">
        <select
          aria-label={name + " sound"}
          value={c.instrument}
          onChange={(e) => {
            const instrument = e.target.value as Instrument
            s.track(id, { instrument, enabled: id !== "vocal" || !!s.project.take })
          }}
        >
          <SoundOptions groups={soundGroups(roleOf(id), c.style)} />
        </select>
        {id !== "vocal" && !c.playing && (
          <IconButton
            label={(previewing ? "Stop previewing " : "Preview ") + name}
            icon={previewing ? Square : Volume2}
            size={16}
            active={previewing}
            disabled={c.muted || c.notes?.length === 0}
            onClick={() => (previewing ? s.engine.stopAudition() : void s.engine.audition(id))}
          />
        )}
      </div>
      {id === "harmony" && (
        <div className="switches">
          <button aria-pressed={c.leslie} onClick={() => s.edit({ leslie: !c.leslie })}>
            Leslie
          </button>
          <button aria-pressed={c.phaser} onClick={() => s.edit({ phaser: !c.phaser })}>
            Phaser
          </button>
        </div>
      )}
      {id !== "vocal" && (
        <div className="settings-page" role="group" aria-label="Instrument controls">
          <button aria-pressed={!design} onClick={() => setDesign(false)}>
            Mix
          </button>
          <button aria-pressed={design} onClick={() => setDesign(true)}>
            Synthesis
          </button>
        </div>
      )}
      <div className="sends">
        {(design ? synthParams : sendNames).map((param) => {
          const label = labels[param]
          const value = Math.round((c[param] ?? 0.5) * 100)
          const display =
            param === "pan" ? (value === 0 ? "C" : Math.abs(value) + (value < 0 ? " L" : " R")) : value + "%"
          return (
            <label key={param}>
              <span className="lined">
                {label}
                <small>{display}</small>
              </span>
              <Range
                label={name + " " + label.toLowerCase()}
                color={color}
                min={param === "pan" ? -100 : 0}
                value={value}
                display={display}
                change={(v) => s.track(id, { [param]: v / 100 }, id + "-" + param)}
              />
            </label>
          )
        })}
      </div>
      {id !== "vocal" ? (
        <>
          <div className="clip-controls">
            <button className="soft-action" onClick={() => setGrid(!grid)} aria-expanded={grid}>
              <Grid2x2 size={14} /> Notes
            </button>
            {design && (
              <IconButton
                icon={RotateCcw}
                label="Reset sound"
                size={15}
                disabled={synthParams.every((p) => (c[p] ?? 0.5) === 0.5)}
                onClick={() =>
                  s.track(id, { attack: undefined, release: undefined, touch: undefined, motion: undefined })
                }
              />
            )}
            <IconButton
              icon={Dices}
              label="Change pattern"
              onClick={() => s.track(id, { enabled: true, variant: (c.variant + 1) % 12, notes: undefined })}
            />
            {isPitched(id) && (
              <div className="octave">
                <button
                  aria-label="Octave down"
                  disabled={c.octave <= -2}
                  onClick={() => s.track(id, { octave: c.octave - 1 })}
                >
                  −
                </button>
                <span>
                  {c.octave > 0 ? "+" : ""}
                  {c.octave} oct
                </span>
                <button
                  aria-label="Octave up"
                  disabled={c.octave >= 2}
                  onClick={() => s.track(id, { octave: c.octave + 1 })}
                >
                  +
                </button>
              </div>
            )}
            {!design && (c.notes || c.figure || c.pattern) && (
              <IconButton
                icon={RotateCcw}
                label="Reset accompaniment"
                onClick={() => s.track(id, { notes: undefined, variant: 0 })}
              />
            )}
          </div>
          {grid && <NoteEditor studio={s} id={id} />}
          {isExtra(id) && (
            <button
              className="soft-action remove"
              onClick={(e) => {
                // The focus must outlive the button.
                e.currentTarget.closest<HTMLElement>(".sheet")?.focus({ preventScroll: true })
                expand()
                s.removeTrack(id)
              }}
            >
              <Trash2 size={14} /> Remove {name}
            </button>
          )}
        </>
      ) : (
        <>
          <div className="inline">
            <button
              className="soft-action"
              onClick={() => {
                show()
                void s.recorder.begin("vocal")
              }}
            >
              <AudioLines size={15} />
              Record
            </button>
            <label className="soft-action">
              <Upload size={15} />
              Import
              <input
                type="file"
                className="file"
                accept="audio/*"
                aria-label="Import voice"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) {
                    void s.openFile(file, "vocal")
                    show()
                  }
                }}
              />
            </label>
            {c.hasTake && (
              <IconButton label="Delete recording" icon={Trash2} onClick={() => s.removeTake()} />
            )}
          </div>
          <small className="mode-info">{voiceNotes[c.instrument]}</small>
        </>
      )}
    </div>
  )
})

// The rows a beginner needs. The other pieces of the kit appear when a part
// uses them or on request.
const mainHits = [49, 46, 42, 41, 38, 36]
function hitRows(id: TrackId, instrument: Instrument, used: Set<number>, all: boolean) {
  const kit = roleOf(id) === "drums"
  const own: readonly number[] = kit ? kitHits : (entry(instrument as SynthSound).hits ?? [])
  const shown = kit && !all ? own.filter((pitch) => mainHits.includes(pitch) || used.has(pitch)) : own
  // Strokes written for another instrument are still part of the music.
  return [...shown, ...[...used].filter((pitch) => !own.includes(pitch))]
}

const NoteEditor = memo(function NoteEditor({ studio: s, id }: Strip) {
  // An unchanged part keeps its identity, see arrangeTrack.
  const { part, progression, instrument } = useStudio(s, ({ song }) => ({
    part: arrangeTrack(song, id),
    progression: song.progression,
    instrument: song.tracks[id].instrument,
  }))
  const [position, setPosition] = useState(0)
  const [duration, setDuration] = useState(1)
  const [velocity, setVelocity] = useState(107)
  const [all, setAll] = useState(false)
  const [low, setLow] = useState(() => clamp(Math.round((part[0]?.pitch ?? 60) / 12) * 12 - 7, 12, 107))
  const bar = Math.min(position, progression.length - 1)
  const start = bar * 16
  // The cell of a note is the nearest sixteenth. A note between two of them
  // keeps its own time, even when it leans over the end of the loop.
  const last = progression.length * 16 - 1
  const cell = (n: Note) => Math.min(last, Math.round(n.at * 4))
  const notes = part.filter((n) => cell(n) >= start && cell(n) < start + 16)
  const pitched = isPitched(id)
  const used = new Set(part.map((n) => n.pitch))
  const pitches = pitched
    ? Array.from({ length: 13 }, (_, i) => low + 12 - i)
    : hitRows(id, instrument, used, all)
  function toggle(pitch: number, step: number) {
    const { song } = s
    const isHere = (n: Note) => n.pitch === pitch && cell(n) === start + step
    // Bars left out of a shorter progression are kept in the written part.
    const next = (song.tracks[id].notes ?? part).filter((n) => n.at >= loopBeats(song) || !isHere(n))
    const at = (start + step) / 4
    const note = {
      pitch,
      at,
      velocity: velocity / 127,
      length: Math.min(pitched ? duration / 4 : 0.24, 4 - step / 4),
    }
    const adding = !notes.some(isHere)
    if (adding) next.push(note)
    s.track(id, { enabled: true, notes: next.sort((a, b) => a.at - b.at || a.pitch - b.pitch) })
    if (adding && !s.playing) void s.engine.audition(id, note)
  }
  return (
    <div className="editor">
      <div className="lined">
        <div className="inline">
          <IconButton
            icon={ChevronLeft}
            size={14}
            label="Previous bar"
            disabled={bar === 0}
            onClick={() => setPosition(bar - 1)}
          />
          <select aria-label="Bar" value={bar} onChange={(e) => setPosition(+e.target.value)}>
            {progression.map((chord, i) => (
              <option key={i} value={i}>
                {i + 1} / {progression.length} · {chord}
              </option>
            ))}
          </select>
          <IconButton
            icon={ChevronRight}
            size={14}
            label="Next bar"
            disabled={bar === progression.length - 1}
            onClick={() => setPosition(bar + 1)}
          />
        </div>
        {pitched && (
          <select
            aria-label="New note length"
            value={duration}
            onChange={(e) => setDuration(+e.target.value)}
          >
            {[1, 2, 4, 8, 16].map((n) => (
              <option key={n} value={n}>
                {n === 16 ? "Whole" : "1/" + 16 / n}
              </option>
            ))}
          </select>
        )}
        {roleOf(id) === "drums" && (
          <button aria-pressed={all} onClick={() => setAll(!all)}>
            {all ? "Fewer pieces" : "All pieces"}
          </button>
        )}
      </div>
      {pitched && (
        <div className="lined">
          <button disabled={low === 12} onClick={() => setLow(Math.max(12, low - 12))}>
            ↓ 12
          </button>
          <small>
            {noteName(low)} – {noteName(low + 12)}
          </small>
          <button disabled={low === 107} onClick={() => setLow(Math.min(107, low + 12))}>
            ↑ 12
          </button>
        </div>
      )}
      <label className="lined dynamics">
        Velocity
        <Range
          label="New note velocity"
          min={1}
          max={127}
          value={velocity}
          change={setVelocity}
          color={trackColor(id)}
        />
        <small>{velocity}</small>
      </label>
      {pitches.map((pitch) => {
        const label = pitched ? noteName(pitch) : (hitNames[pitch] ?? noteName(pitch))
        return (
          <div key={pitch} className={"piano-roll" + (pitched ? "" : " hits")}>
            <small>{label}</small>
            {Array.from({ length: 16 }, (_, i) => {
              const at = (start + i) / 4
              const here = notes.filter((n) => n.pitch === pitch && cell(n) === start + i)
              const [note] = here
              const loose = here.length > 1 || (note && Math.abs(note.at - at) > 0.02)
              const held =
                !note && part.some((n) => n.pitch === pitch && n.at < at && n.at + n.length > at + 0.02)
              return (
                <button
                  aria-label={label + " · " + (i + 1)}
                  key={i}
                  aria-pressed={!!note}
                  className={loose ? "loose" : held ? "held" : ""}
                  title={
                    note
                      ? label +
                        " · " +
                        here.map((n) => Math.round(n.velocity * 127)).join(", ") +
                        (loose ? " · between the sixteenths" : "")
                      : label
                  }
                  style={note ? { opacity: 0.42 + note.velocity * 0.58 } : undefined}
                  onClick={() => toggle(pitch, i)}
                />
              )
            })}
          </div>
        )
      })}
    </div>
  )
})

const ChannelStrip = memo(function ChannelStrip({
  studio: s,
  id,
  open,
  expand,
  show,
}: Strip & { open: boolean } & Expand & Pick<Controls, "show">) {
  const { channel, heard, hasTake } = useStudio(s, ({ song, project }) => ({
    channel: song.tracks[id],
    heard: audible(song, id),
    hasTake: !!project.take,
  }))
  const name = trackName(id)
  const color = trackColor(id)
  const volume = Math.round(channel.volume * 100)
  return (
    <section
      className={"channel" + (open ? " expanded" : "") + (heard ? " audible" : "")}
      id={"track-" + id}
      tabIndex={-1}
      aria-label={name}
      style={{ "--accent": color } as CSSProperties}
    >
      <div className="channel-strip">
        <IconButton
          label={(channel.enabled ? "Turn off " : "Turn on ") + name}
          aria-pressed={channel.enabled}
          size={14}
          className="power"
          icon={Power}
          onClick={() => s.track(id, { enabled: !channel.enabled })}
        />
        <button
          type="button"
          className="channel-title"
          onClick={() => expand(open ? undefined : id)}
          aria-expanded={open}
        >
          <b>{name}</b>
          <small>{id === "vocal" && !hasTake ? "No take" : instruments[channel.instrument]}</small>
        </button>
        <Range
          label={name + " volume"}
          value={volume}
          color={color}
          change={(n) => s.track(id, { volume: n / 100 }, "volume-" + id)}
        />
        <span className="percent">{volume}</span>
        <button
          className="solo"
          aria-label={"Solo " + name}
          aria-pressed={channel.solo}
          onClick={() => s.track(id, { enabled: true, solo: !channel.solo })}
        >
          S
        </button>
        <IconButton
          icon={ChevronDown}
          label={"Edit " + name}
          aria-expanded={open}
          size={15}
          onClick={() => expand(open ? undefined : id)}
        />
      </div>
      {open && <ChannelSettings studio={s} id={id} show={show} expand={expand} />}
    </section>
  )
})

export function Mixer({ studio: s, show }: Controls) {
  const [expanded, setExpanded] = useState<TrackId>()
  const [picking, setPicking] = useState(false)
  const { locked, volume, list, full } = useStudio(s, (s) => ({
    locked: s.locked,
    volume: Math.round(s.song.volume * 100),
    // Any edit of a track makes a new list, usually with the same names.
    list: trackIds(s.song).join(" "),
    // At the limit, an instrument can still take a first track nobody has used.
    full:
      trackIds(s.song).length >= maxTracks && !roles.some((role) => role !== "vocal" && isFree(s.song, role)),
  }))
  const ids = list.split(" ") as TrackId[]
  // Come back from the picker to the new track, or to where it was opened.
  const landing = useRef("")
  useEffect(() => {
    if (picking || !landing.current) return
    const element = document.getElementById(landing.current)
    element?.focus({ preventScroll: true })
    element?.scrollIntoView({ block: "nearest" })
    landing.current = ""
  }, [picking])
  if (picking && !locked)
    return (
      <InstrumentPicker
        studio={s}
        show={show}
        done={(added) => {
          landing.current = added ? "track-" + added : "add-instrument"
          if (added) setExpanded(added)
          setPicking(false)
        }}
      />
    )
  return (
    <Sheet
      title="Mixer"
      show={show}
      className="mixer"
      footer={
        <>
          <button
            id="add-instrument"
            className="soft-action add-instrument"
            disabled={full || locked}
            aria-describedby={full ? "track-limit" : undefined}
            onClick={() => setPicking(true)}
          >
            <Plus size={15} /> Add instrument
          </button>
          {full && (
            <p id="track-limit">A song can have up to {maxTracks} tracks. Remove one to add another.</p>
          )}
        </>
      }
    >
      <fieldset disabled={locked}>
        {ids.map((id) => (
          <ChannelStrip key={id} studio={s} id={id} open={expanded === id} expand={setExpanded} show={show} />
        ))}
        <div className="master-strip">
          <b>Master</b>
          <Range label="Master volume" value={volume} change={(v) => s.edit({ volume: v / 100 }, "master")} />
          <small>{volume}%</small>
        </div>
      </fieldset>
    </Sheet>
  )
}
