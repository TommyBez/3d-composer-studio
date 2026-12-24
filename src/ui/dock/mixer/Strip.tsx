import { memo, useLayoutEffect, useRef, type CSSProperties } from "react"
import { compOf, driveOf } from "../../../audio/house.ts"
import {
  audible,
  instruments,
  roleOf,
  session,
  trackName,
  type Channel,
  type Song,
  type TrackId,
} from "../../../music/session.ts"
import { openTrackMenu, TrackMenu, useRename } from "../../arranger/TrackRow.tsx"
import { Knob, Lamp } from "../../controls.tsx"
import { trackColor } from "../../instruments.ts"
import { useFrames, write } from "../../frames.ts"
import { showDb, showPan } from "../../levels.ts"
import { shownTrack, useApp, useStore } from "../../workspace.ts"
import { asleep } from "./desk.ts"
import { Fader, LevelField } from "./Fader.tsx"
import { ToneCurve } from "./ToneCurve.tsx"

const usualVolumes = session().tracks

// One track of the console, from its sound at the top to its volume.
export const Strip = memo(function Strip({ id, tall }: { id: TrackId; tall: boolean }) {
  const { studio: s } = useApp()
  const { name, song, selected, heard, instrument, noTake } = useStore(s, (s) => ({
    name: trackName(id, s.song),
    song: s.project.id,
    selected: shownTrack(s.song, s.selected) === id,
    heard: Object.hasOwn(s.song.tracks, id) && audible(s.song, id),
    instrument: s.song.tracks[id]?.instrument,
    noTake: id === "vocal" && !s.project.take,
  }))
  const [field, rename] = useRename(id)
  if (!instrument) return null
  // The number of a player must not be the part that is cut off.
  const [, part, number] = /^(.*) (\d+)$/.exec(name) ?? [name, name]
  return (
    <div
      id={"strip-" + id}
      role="group"
      aria-label={name + " channel"}
      className={"strip" + (selected ? " selected" : "") + (heard ? "" : " asleep")}
      style={{ "--accent": heard ? trackColor(id) : asleep } as CSSProperties}
      // A finger may only want to scroll the console: it chooses when it is lifted.
      onPointerDown={(e) => e.pointerType === "mouse" && s.select(id)}
      onClick={() => s.select(id)}
    >
      <header onContextMenu={openTrackMenu}>
        {field ?? (
          <button
            type="button"
            className="strip-name"
            aria-label={"Select " + name}
            aria-pressed={selected}
            onClick={() => s.select(id)}
            onDoubleClick={() => rename("mouse")}
          >
            <b>
              <span className="cut">{part}</span>
              {number && <span>{number}</span>}
            </b>
            <small className="cut">{noTake ? "No take" : instruments[instrument]}</small>
          </button>
        )}
        <TrackMenu id={id} rename={rename} className="strip-menu" />
      </header>
      {tall && <Tone id={id} />}
      <div className="strip-knobs">
        <Param id={id} param="reverb" size={30} />
        <Param id={id} param="delay" size={30} />
      </div>
      {/* The peaks of one song say nothing about the next. */}
      <Level key={song} id={id} heard={heard} />
    </div>
  )
})

// The three bands go from -12 to +12 dB.
const band = (value: number) => showDb((value - 0.5) * 24)
const params = {
  pan: { name: "Pan", min: -1, usual: () => 0, show: showPan },
  reverb: { name: "Reverb", usual: () => 0 },
  delay: { name: "Delay", usual: () => 0 },
  low: { name: "Low", usual: () => 0.5, show: band },
  mid: { name: "Mid", usual: () => 0.5, show: band },
  high: { name: "High", usual: () => 0.5, show: band },
  comp: { name: "Comp", usual: compOf },
  drive: { name: "Drive", usual: driveOf },
} satisfies Partial<
  Record<
    keyof Channel,
    {
      name: string
      min?: number
      usual: (song: Song, id: TrackId) => number
      show?: (value: number) => string
    }
  >
>
type ParamName = keyof typeof params

// What a song without this setting would play.
function usualOf(song: Song, id: TrackId, param: ParamName) {
  const channel = { ...song.tracks[id], [param]: undefined }
  return params[param].usual({ ...song, tracks: { ...song.tracks, [id]: channel } }, id)
}

const Param = memo(function Param({ id, param, size }: { id: TrackId; param: ParamName; size: number }) {
  const { studio: s } = useApp()
  const { track, value, usual, locked } = useStore(s, ({ song, locked }) => {
    const usual = Object.hasOwn(song.tracks, id) ? usualOf(song, id, param) : 0
    return { track: trackName(id, song), value: song.tracks[id]?.[param] ?? usual, usual, locked }
  })
  const { name, ...look }: { name: string; min?: number; show?: (value: number) => string } = params[param]
  return (
    <Knob
      label={track + " channel " + name.toLowerCase()}
      name={name}
      size={size}
      value={value}
      neutral={usual}
      min={look.min}
      show={look.show}
      disabled={locked}
      change={(value) => s.track(id, { [param]: value }, id + "-" + param)}
    />
  )
})

const Tone = memo(function Tone({ id }: { id: TrackId }) {
  const { studio: s } = useApp()
  const { low, mid, high } = useStore(s, ({ song }) => {
    const { low = 0.5, mid = 0.5, high = 0.5 } = song.tracks[id] ?? {}
    return { low, mid, high }
  })
  return (
    <div className="strip-tone">
      <ToneCurve low={low} mid={mid} high={high} />
      <div className="strip-knobs">
        <Param id={id} param="low" size={24} />
        <Param id={id} param="mid" size={24} />
        <Param id={id} param="high" size={24} />
      </div>
      <div className="strip-knobs">
        <Param id={id} param="comp" size={30} />
        <Param id={id} param="drive" size={30} />
      </div>
    </div>
  )
})

const Level = memo(function Level({ id, heard }: { id: TrackId; heard: boolean }) {
  const { studio: s } = useApp()
  const { name, volume, enabled, solo, playing, locked } = useStore(s, (s) => {
    const { volume = 0, enabled = false, solo = false } = s.song.tracks[id] ?? {}
    return { name: trackName(id, s.song), volume, enabled, solo, playing: s.playing, locked: s.locked }
  })
  const { meters } = s.engine
  const top = useRef(-Infinity)
  const peak = useRef<HTMLSpanElement>(null)
  function mark(db: number) {
    top.current = db
    write(peak.current, showDb(db))
  }
  // Every start of the music is measured afresh.
  useLayoutEffect(() => {
    if (playing) mark(-Infinity)
  }, [playing])
  const change = (volume: number) => s.track(id, { volume }, "volume-" + id)
  const listening = playing && heard
  useFrames(() => {
    const db = meters.tracks.get(id)?.peak ?? -Infinity
    if (listening && db > top.current) mark(db)
  }, listening)
  return (
    <div className="strip-level">
      <div className="strip-side">
        <Param id={id} param="pan" size={24} />
        <Lamp
          on={!enabled}
          tone="mute"
          label={"Mute " + name + " channel"}
          disabled={locked}
          onClick={() => s.track(id, { enabled: !enabled })}
        >
          M
        </Lamp>
        <Lamp
          on={solo}
          tone="solo"
          label={"Solo " + name + " channel"}
          disabled={locked}
          onClick={() => s.track(id, { solo: !solo })}
        >
          S
        </Lamp>
      </div>
      <Fader
        label={name + " fader"}
        gain={volume}
        usual={usualVolumes[roleOf(id)].volume}
        disabled={locked}
        change={change}
      />
      <i className="strip-groove" />
      <footer>
        <LevelField label={name + " level in dB"} gain={volume} disabled={locked} change={change} />
        <button
          type="button"
          className="digits"
          data-tip="Highest peak. Press to start again"
          onClick={() => mark(-Infinity)}
        >
          <span className="unseen">{name} highest peak </span>
          <span ref={peak}>-∞</span>
          <span className="unseen"> dB, start again</span>
        </button>
      </footer>
    </div>
  )
})
