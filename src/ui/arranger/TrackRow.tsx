import { memo, useLayoutEffect, useRef, type CSSProperties } from "react"
import { Copy, Dices, Ellipsis, KeyboardMusic, Replace, Trash2 } from "lucide-react"
import { restSpans } from "../../music/bars.ts"
import { arrangeTrack } from "../../music/score.ts"
import { audible, instruments, trackName, type TrackId } from "../../music/session.ts"
import { IconButton, Lamp, LevelMeter, Menu, MenuItem, Popover, Slider } from "../controls.tsx"
import { trackColor } from "../instruments.ts"
import { faderGain, faderPosition, showDb, toDb } from "../levels.ts"
import { shownTrack, useApp, useLayout, useStore } from "../workspace.ts"
import type { RowProps } from "./Arranger.tsx"
import { drawNotes, drawVoice } from "./clip.ts"

const height = 44

export const TrackRow = memo(function TrackRow({ id, ...span }: RowProps) {
  const { studio: s, ui } = useApp()
  const { selected, heard } = useStore(s, (s) => ({
    selected: shownTrack(s.song, s.selected) === id,
    heard: audible(s.song, id),
  }))
  return (
    <section
      id={"track-" + id}
      className={"track" + (selected ? " selected" : "") + (heard ? "" : " silent")}
      aria-label={trackName(id)}
      style={{ "--accent": trackColor(id) } as CSSProperties}
    >
      <TrackHead id={id} />
      {/* The name in the head selects the track for everybody else. */}
      <div
        className="lane"
        // A finger may only want to scroll: it selects when it is lifted.
        onPointerDown={(e) => e.pointerType === "mouse" && s.select(id)}
        onClick={() => s.select(id)}
        onDoubleClick={() => ui.set({ dock: "notes", view: "studio" })}
      >
        <Clip id={id} heard={heard} {...span} />
      </div>
    </section>
  )
})

const TrackHead = memo(function TrackHead({ id }: { id: TrackId }) {
  const { studio: s } = useApp()
  const layout = useLayout()
  const { channel, playing, locked, selected } = useStore(s, (s) => ({
    channel: s.song.tracks[id],
    playing: s.playing,
    locked: s.locked,
    selected: shownTrack(s.song, s.selected) === id,
  }))
  const name = trackName(id)
  const { meters } = s.engine
  return (
    <div className="track-head">
      <button className="track-name" aria-label={name} aria-pressed={selected} onClick={() => s.select(id)}>
        <b className="cut">{name}</b>
        <small className="cut">{instruments[channel.instrument]}</small>
      </button>
      <TrackMenu id={id} />
      <span className="track-lamps">
        <Lamp
          on={!channel.enabled}
          tone="mute"
          label={"Mute " + name}
          disabled={locked}
          onClick={() => s.track(id, { enabled: !channel.enabled })}
        >
          M
        </Lamp>
        <Lamp
          on={channel.solo}
          tone="solo"
          label={"Solo " + name}
          disabled={locked}
          onClick={() => s.track(id, { solo: !channel.solo })}
        >
          S
        </Lamp>
      </span>
      {layout !== "narrow" && (
        <Slider
          label={name + " volume"}
          value={faderPosition(channel.volume)}
          show={(position) => showDb(toDb(faderGain(position))) + " dB"}
          disabled={locked}
          change={(position) => s.track(id, { volume: faderGain(position) }, "volume-" + id)}
        />
      )}
      <LevelMeter read={() => meters.tracks.get(id)?.peak ?? -Infinity} active={playing} />
    </div>
  )
})

export function TrackMenu({ id, className = "" }: { id: TrackId; className?: string }) {
  const { studio: s, ui } = useApp()
  const { locked, variant } = useStore(s, (s) => ({
    locked: s.locked,
    variant: s.song.tracks[id]?.variant ?? 0,
  }))
  const name = trackName(id)
  return (
    <Popover
      menu
      label={name + " options"}
      button={(props) => (
        <IconButton
          icon={Ellipsis}
          size={15}
          label={name + " options"}
          className={"small track-menu " + className}
          disabled={locked}
          {...props}
        />
      )}
    >
      {(close) => {
        const run = (action: () => void) => () => {
          close()
          action()
        }
        return (
          <Menu label={name + " options"}>
            <MenuItem
              icon={KeyboardMusic}
              onClick={run(() => {
                s.select(id)
                ui.set({ dock: "notes", view: "studio" })
              })}
            >
              Edit notes
            </MenuItem>
            {id !== "vocal" && (
              <>
                <MenuItem icon={Replace} onClick={run(() => ui.open("browser", { replace: id }))}>
                  Replace instrument…
                </MenuItem>
                <MenuItem
                  icon={Dices}
                  onClick={run(() =>
                    s.track(id, { enabled: true, variant: (variant + 1) % 12, notes: undefined }),
                  )}
                >
                  New pattern
                </MenuItem>
                <MenuItem icon={Copy} onClick={run(() => s.duplicateTrack(id))}>
                  Duplicate
                </MenuItem>
              </>
            )}
            <hr />
            <MenuItem
              icon={Trash2}
              danger
              onClick={(e) => {
                close()
                const at = s.tracks.indexOf(id)
                s.removeTrack(id)
                // The keyboard goes on from the track that takes its place.
                if (!e.detail) focusTrack(s.tracks[at] ?? s.tracks.at(-1))
              }}
            >
              Remove {name}
            </MenuItem>
          </Menu>
        )
      }}
    </Popover>
  )
}

const focusTrack = (id?: TrackId) =>
  requestAnimationFrame(() => {
    const row = document.getElementById("track-" + id)
    const next = row?.querySelector(".track-name") ?? document.querySelector(".add-instrument")
    ;(next as HTMLElement | null)?.focus()
  })

function Clip({ id, heard, bar, bars, width, left }: RowProps & { heard: boolean }) {
  const { studio: s } = useApp()
  const { notes, take, sound, rests } = useStore(s, ({ song, project }) => ({
    // An unchanged part keeps its identity, see arrangeTrack.
    notes: arrangeTrack(song, id),
    take: id === "vocal" ? project.take : undefined,
    sound: song.tracks[id].instrument,
    rests: song.tracks[id].rests,
  }))
  const canvas = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    if (!width) return
    const look = {
      ...{ bar, bars, width, left, height, heard },
      color: trackColor(id),
      rests: restSpans(s.song, id),
    }
    if (take) drawVoice(canvas.current!, take, look)
    else drawNotes(canvas.current!, s.song, id, notes, look)
  }, [s, id, notes, take, sound, rests, heard, bar, bars, width, left])
  return <canvas ref={canvas} style={{ width, height }} aria-hidden="true" />
}
