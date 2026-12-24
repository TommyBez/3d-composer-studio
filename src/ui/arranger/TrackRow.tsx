import { memo, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent } from "react"
import { Copy, Dices, Ellipsis, KeyboardMusic, PenLine, Replace, Trash2 } from "lucide-react"
import { restSpans } from "../../music/bars.ts"
import { arrangeTrack } from "../../music/score.ts"
import {
  audible,
  instruments,
  maxTrackName,
  trackName,
  usualName,
  type TrackId,
} from "../../music/session.ts"
import { IconButton, Lamp, Menu, MenuItem, Popover, Slider } from "../controls.tsx"
import { trackColor } from "../instruments.ts"
import { faderGain, faderPosition, showDb, toDb } from "../levels.ts"
import { takesLetters } from "../shortcuts.ts"
import { shownTrack, useApp, useLayout, useStore } from "../workspace.ts"
import type { RowProps } from "./Arranger.tsx"
import { drawNotes, drawVoice } from "./clip.ts"

const coarse = matchMedia("(pointer: coarse)")

export const TrackRow = memo(function TrackRow({ id, ...span }: RowProps) {
  const { studio: s, ui } = useApp()
  const { name, selected, heard } = useStore(s, (s) => ({
    name: trackName(id, s.song),
    selected: shownTrack(s.song, s.selected) === id,
    heard: audible(s.song, id),
  }))
  return (
    <section
      id={"track-" + id}
      className={"track" + (selected ? " selected" : "") + (heard ? "" : " silent")}
      aria-label={name}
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
  const { name, channel, locked, selected } = useStore(s, (s) => ({
    name: trackName(id, s.song),
    channel: s.song.tracks[id],
    locked: s.locked,
    selected: shownTrack(s.song, s.selected) === id,
  }))
  const [field, rename] = useRename(id)
  return (
    <div className="track-head" onContextMenu={openTrackMenu}>
      {field ?? (
        <button
          className="track-name"
          aria-label={name}
          aria-pressed={selected}
          onClick={() => s.select(id)}
          onDoubleClick={() => rename("mouse")}
        >
          <b className="cut">{name}</b>
          <small className="cut">{instruments[channel.instrument]}</small>
        </button>
      )}
      <TrackMenu id={id} rename={rename} />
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
    </div>
  )
})

// The name of a track becomes a field in its own place. Leaving it writes the
// name, and nothing at all goes back to the usual one.
type By = "mouse" | "keys"
export function useRename(id: TrackId) {
  const { studio: s } = useApp()
  const [by, setBy] = useState<By>()
  const rename = (by: By) => !s.locked && setBy(by)
  const name = trackName(id, s.song)
  const field = by && (
    <input
      className="field track-field"
      aria-label={"Name of " + name}
      placeholder={usualName(id)}
      defaultValue={name}
      maxLength={maxTrackName}
      autoComplete="off"
      spellCheck="false"
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onBlur={(e) => {
        const name = e.currentTarget.value.trim()
        setBy(undefined)
        s.track(id, { name: name && name !== usualName(id) ? name : undefined })
      }}
      onKeyDown={(e) => {
        const field = e.currentTarget
        if (e.nativeEvent.isComposing || (e.key !== "Enter" && e.key !== "Escape")) return
        e.stopPropagation()
        if (e.key === "Escape") field.value = name
        const head = field.parentElement!
        field.blur()
        // Whoever came with the keyboard goes on from the name.
        if (by === "keys") requestAnimationFrame(() => head.querySelector("button")?.focus())
      }}
    />
  )
  return [field, rename] as const
}

// The right button opens the menu of the track that is under it. A finger has
// the button of the menu always in sight.
export function openTrackMenu(e: MouseEvent) {
  const button = e.currentTarget.querySelector<HTMLElement>(".track-menu")!
  const finger = (e.nativeEvent as PointerEvent).pointerType === "touch"
  if (finger || takesLetters(e.target) || !button.checkVisibility()) return
  e.preventDefault()
  const open = () =>
    setTimeout(() => {
      button.click()
      // Opened from here, it is filled too late to take the focus by itself.
      setTimeout(() => button.nextElementSibling!.querySelector<HTMLElement>("[autofocus]")?.focus())
    })
  // Where the press already asks for a menu, its release would close it.
  if (e.buttons) window.addEventListener("pointerup", open, { once: true })
  else open()
}

export function TrackMenu({
  id,
  rename,
  className = "",
}: {
  id: TrackId
  rename: (by: By) => void
  className?: string
}) {
  const { studio: s, ui } = useApp()
  const { name, locked, variant } = useStore(s, (s) => ({
    name: trackName(id, s.song),
    locked: s.locked,
    variant: s.song.tracks[id]?.variant ?? 0,
  }))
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
            <MenuItem
              icon={PenLine}
              onClick={(e) => {
                close()
                rename(e.detail ? "mouse" : "keys")
              }}
            >
              Rename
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
  // The rows of a phone are taller, for the finger.
  const height = useLayout() === "narrow" && coarse.matches ? 60 : 44
  useLayoutEffect(() => {
    if (!width) return
    const look = {
      ...{ bar, bars, width, left, height, heard },
      color: trackColor(id),
      rests: restSpans(s.song, id),
    }
    if (take) drawVoice(canvas.current!, take, look)
    else drawNotes(canvas.current!, s.song, id, notes, look)
  }, [s, id, notes, take, sound, rests, heard, bar, bars, width, left, height])
  return <canvas ref={canvas} style={{ width, height }} aria-hidden="true" />
}
