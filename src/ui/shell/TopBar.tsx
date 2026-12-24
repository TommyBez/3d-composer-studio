import { memo, useEffect, useMemo, useRef, useState } from "react"
import {
  ChevronDown,
  Circle,
  CircleHelp,
  Copy,
  Download,
  FileDown,
  FilePlus2,
  FolderOpen,
  History,
  LibraryBig,
  Maximize,
  Metronome,
  Minimize,
  Pause,
  Play,
  Redo2,
  Repeat,
  SkipBack,
  Square,
  Undo2,
} from "lucide-react"
import { openable } from "../../files.ts"
import { clock, lengthOf, place } from "../../music/bars.ts"
import { changeOf } from "../../music/changes.ts"
import { changeKey, loopBeats, trackName } from "../../music/session.ts"
import { keyName, mod, pitchNames } from "../../music/theory.ts"
import { maxName } from "../../music/project.ts"
import {
  Button,
  IconButton,
  Menu,
  MenuItem,
  NumberField,
  Popover,
  Segmented,
  Select,
  shortcut,
} from "../controls.tsx"
import { useFrames, write } from "../frames.ts"
import { LevelBars } from "../LevelBars.tsx"
import { inks, showDb, toDb } from "../levels.ts"
import { useApp, useStore } from "../workspace.ts"
import { useMeters } from "./meters.ts"

export const TopBar = memo(function TopBar() {
  const { ui } = useApp()
  return (
    <header className="topbar">
      <div className="topbar-side">
        <ProjectMenu />
        <ProjectName />
        <Changes />
      </div>
      <TransportButtons />
      <Display />
      <div className="topbar-side end">
        <MasterMeter />
        <ViewSwitch />
        <Button kind="primary" icon={Download} className="export" onClick={() => ui.open("export")}>
          Export
        </Button>
      </div>
    </header>
  )
})

function ProjectMenu() {
  const { studio: s, ui } = useApp()
  const file = useRef<HTMLInputElement>(null)
  return (
    <>
      <Popover
        menu
        label="Project"
        button={(props) => (
          <button className="brand" aria-label="Project menu" data-tip="Project" {...props}>
            <img src="/mark.svg" alt="" width="24" height="24" />
            <ChevronDown size={13} />
          </button>
        )}
      >
        {(close) => {
          const run = (action: () => void) => () => {
            close()
            action()
          }
          return (
            <Menu label="Project">
              <MenuItem icon={FilePlus2} onClick={run(() => (ui.set({ begun: false }), s.newSong()))}>
                New song
              </MenuItem>
              <MenuItem icon={Copy} disabled={s.isNew} onClick={run(s.duplicate)}>
                Duplicate song
              </MenuItem>
              <MenuItem icon={LibraryBig} onClick={run(() => ui.open("library"))}>
                Songs and examples…
              </MenuItem>
              <MenuItem icon={FolderOpen} onClick={run(() => file.current?.click())}>
                Open a file…
              </MenuItem>
              <MenuItem icon={FileDown} onClick={run(() => void s.export("project"))}>
                Save a copy to disk
              </MenuItem>
              <hr />
              <MenuItem icon={History} onClick={run(() => ui.open("activity"))}>
                Activity
              </MenuItem>
              <MenuItem icon={CircleHelp} keys="?" onClick={run(() => ui.open("help"))}>
                Help and shortcuts
              </MenuItem>
            </Menu>
          )
        }}
      </Popover>
      <input
        ref={file}
        type="file"
        className="unseen"
        tabIndex={-1}
        aria-label="Open a project file"
        accept={openable}
        onChange={(e) => {
          const chosen = e.target.files?.[0]
          e.target.value = ""
          if (chosen) void s.openFile(chosen)
        }}
      />
    </>
  )
}

const saving = {
  saved: "Saved in this browser",
  saving: "Saving…",
  failed: "Not saved: this browser refuses storage",
}
function ProjectName() {
  const { studio: s } = useApp()
  const { name, title, saved, isNew, locked } = useStore(s, (s) => ({
    name: s.project.name ?? "",
    title: s.title,
    saved: s.saved,
    isNew: s.isNew,
    locked: s.locked,
  }))
  // What is being typed, with its spaces. It is stored at every letter: the page
  // may be closed without leaving the field. All of it is one step to undo.
  const [text, setText] = useState<string>()
  const typing = useRef({ from: "", key: "" })
  const store = (text: string) => s.rename(text, typing.current.key)
  const empty = isNew && !name
  useEffect(() => {
    document.title = empty ? "3D Composer Studio" : title + " · 3D Composer Studio"
  }, [empty, title])
  return (
    <div className="project-name">
      <input
        aria-label="Song name"
        placeholder={title}
        spellCheck="false"
        autoComplete="off"
        maxLength={maxName}
        readOnly={locked}
        value={text ?? name}
        onFocus={(e) => {
          typing.current = { from: name, key: "name-" + e.timeStamp }
          e.currentTarget.select()
        }}
        onChange={(e) => {
          setText(e.target.value)
          store(e.target.value)
        }}
        onBlur={() => setText(undefined)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && text !== undefined) store(typing.current.from)
          if (e.key === "Enter" || e.key === "Escape") {
            e.stopPropagation()
            requestAnimationFrame(() => (document.activeElement as HTMLElement | null)?.blur())
          }
        }}
      />
      {!isNew && (
        <i
          className={"save-light " + saved}
          role="status"
          aria-label={saving[saved]}
          data-tip={saving[saved]}
        />
      )}
    </div>
  )
}

function TransportButtons() {
  const { studio: s } = useApp()
  const { locked, playing, metronome, cycling } = useStore(s, (s) => ({
    locked: s.locked,
    playing: s.playing,
    metronome: s.engine.metronome,
    cycling: s.engine.cycling,
  }))
  return (
    <div className="transport" role="group" aria-label="Transport">
      <IconButton
        icon={SkipBack}
        label="Back to start"
        keys="Home"
        disabled={locked}
        onClick={() => s.engine.seek()}
      />
      <button
        type="button"
        className={"play" + (playing ? " playing" : "")}
        aria-label={locked ? "Finish recording" : playing ? "Pause" : "Play"}
        data-tip={locked ? "Finish recording" : playing ? "Pause" : "Play"}
        {...shortcut("Space")}
        onClick={s.toggle}
      >
        {locked ? (
          <Square size={15} fill="currentColor" />
        ) : playing ? (
          <Pause size={17} fill="currentColor" />
        ) : (
          <Play size={17} fill="currentColor" />
        )}
      </button>
      <RecordButton />
      <IconButton
        icon={Metronome}
        label="Metronome"
        keys="C"
        active={metronome}
        aria-pressed={metronome}
        onClick={() => s.setMetronome(!metronome)}
      />
      <IconButton
        icon={Repeat}
        label="Repeat some bars"
        keys="L"
        active={cycling}
        aria-pressed={cycling}
        disabled={locked}
        onClick={s.toggleCycle}
      />
    </div>
  )
}

// With the keys open it is the Record of their bar. Without them it asks what to
// record. It stops any take.
function RecordButton() {
  const { studio: s, ui, hands } = useApp()
  const { keys, begun } = useStore(ui, ({ keys, begun }) => ({ keys, begun }))
  const { writing } = useStore(hands, ({ writing }) => ({ writing }))
  const { locked, into } = useStore(s, (s) => {
    // The start page has no keys.
    const track = keys && (begun || !s.isNew) ? hands.track : undefined
    return { locked: s.locked, into: track && trackName(track, s.song) }
  })
  const [tip, press] = locked
    ? ["Finish recording", () => s.recorder.finish()]
    : writing
      ? ["Stop recording. The song goes on", () => hands.stop()]
      : into
        ? ["Record what you play into " + into, () => void hands.record()]
        : ["Record", () => ui.open("record")]
  const taking = locked || writing
  return (
    <IconButton
      icon={Circle}
      label={taking ? "Stop recording" : "Record"}
      data-tip={tip}
      className={"record" + (taking ? " on" : "")}
      onClick={press}
    />
  )
}

function Display() {
  const { studio: s, ui } = useApp()
  const { playing, bpm, at, locked, style, total, first } = useStore(s, (s) => ({
    playing: s.playing,
    bpm: s.song.bpm,
    // While it plays the frame loop below reads it.
    at: s.playing ? 0 : s.engine.position,
    locked: s.locked,
    style: s.song.style,
    total: lengthOf(s.song),
    first: s.song.progression[0],
  }))
  const position = useRef<HTMLElement>(null)
  const time = useRef<HTMLElement>(null)
  useFrames(() => {
    const beat = mod(playing ? s.engine.audiblePosition : at, loopBeats(s.song))
    write(position.current, place(beat).join("."))
    write(time.current, clock(s.song, beat))
  }, playing)
  const key = keyName(first)
  const minor = key.endsWith("m")
  return (
    <div className="display" role="group" aria-label="Song">
      <span className="readout" aria-hidden="true">
        <b className="digits" ref={position} />
        <small className="digits">
          <span ref={time} /> / {total}
        </small>
      </span>
      <NumberField
        label="BPM"
        unit="BPM"
        value={bpm}
        min={55}
        max={200}
        disabled={locked}
        change={(bpm) => s.edit({ bpm }, "tempo")}
      />
      <Select
        label="Key"
        className="bare"
        value={key}
        disabled={locked}
        onChange={(e) => s.edit(changeKey(s.song, e.target.value))}
      >
        {pitchNames.map((name) => (
          <option key={name} value={name + (minor ? "m" : "")}>
            {name + (minor ? " minor" : " major")}
          </option>
        ))}
      </Select>
      <button
        className="style-button"
        aria-label="Style, groove and chords"
        data-tip="Style, groove and chords"
        onClick={() => ui.open("song")}
      >
        <span className="cut">{style}</span>
        <ChevronDown size={13} />
      </button>
    </div>
  )
}

function MasterMeter() {
  const { studio: s, ui } = useApp()
  const { playing, open } = {
    ...useStore(s, (s) => ({ playing: s.playing })),
    ...useStore(ui, (ui) => ({ open: ui.dock === "master" && ui.view === "studio" })),
  }
  useMeters(playing)
  const { meters } = s.engine
  const bars = useMemo(
    () =>
      (["left", "right"] as const).map((side, i) => ({
        key: side,
        x: 0,
        y: i * 7,
        read: () => toDb(meters[side]),
      })),
    [meters],
  )
  const loudness = useRef<HTMLElement>(null)
  const told = useRef(0)
  useFrames((now) => {
    // Nobody reads more than some numbers a second.
    if (playing && now - told.current < 150) return
    told.current = now
    write(loudness.current, showDb(playing ? meters.short : -Infinity))
  }, playing)
  return (
    <button
      type="button"
      className="master-meter"
      aria-label="Master"
      aria-expanded={open}
      data-tip="Loudness of the last 3 seconds. Open the master"
      onClick={() => ui.toggleDock("master")}
    >
      <LevelBars bars={bars} width={74} height={11} long={74} flat ground={inks.edge} active={playing} />
      <span className="digits" ref={loudness} />
      <small>LUFS</small>
    </button>
  )
}

function Changes() {
  const { studio: s } = useApp()
  const { project, before, after } = useStore(s, (s) => ({
    project: s.project,
    before: s.locked ? undefined : s.previous.at(-1),
    after: s.locked ? undefined : s.future.at(-1),
  }))
  const undo = useMemo(() => before && changeOf(before, project), [before, project])
  const redo = useMemo(() => after && changeOf(project, after), [after, project])
  return (
    <div className="pair">
      {/* Whoever goes back with the keyboard stays on the button after the last step. */}
      <IconButton
        icon={Undo2}
        label="Undo"
        keys="Mod+Z"
        data-tip={undo ? "Undo: " + undo : "Undo"}
        aria-description={undo}
        aria-disabled={!undo}
        onClick={() => s.undo()}
      />
      <IconButton
        icon={Redo2}
        label="Redo"
        keys="Shift+Mod+Z"
        data-tip={redo ? "Redo: " + redo : "Redo"}
        aria-description={redo}
        aria-disabled={!redo}
        onClick={() => s.undo(true)}
      />
    </div>
  )
}

function ViewSwitch() {
  const { studio: s, ui } = useApp()
  const { view } = useStore(ui, ({ view }) => ({ view }))
  const { projection } = useStore(s, ({ projection }) => ({ projection }))
  return (
    <>
      <Segmented
        label="View"
        value={view}
        options={[
          { value: "studio", name: "Studio" },
          { value: "stage", name: "Stage" },
        ]}
        change={(view) => ui.set({ view })}
      />
      {(view === "stage" || projection) && (
        <IconButton
          icon={projection ? Minimize : Maximize}
          label={projection ? "Leave full screen" : "Full screen"}
          keys="F"
          onClick={s.toggleProjection}
        />
      )}
    </>
  )
}
