import { memo, useEffect, useRef, useState } from "react"
import {
  ChevronDown,
  Circle,
  CircleHelp,
  Download,
  FileDown,
  FilePlus2,
  FolderOpen,
  History,
  LibraryBig,
  Maximize,
  Metronome,
  Pause,
  Play,
  Redo2,
  SkipBack,
  Square,
  Undo2,
} from "lucide-react"
import { openable } from "../../files.ts"
import { clock, lengthOf, place } from "../../music/bars.ts"
import { changeKey, loopBeats } from "../../music/session.ts"
import { keyName, mod, pitchNames } from "../../music/theory.ts"
import { maxName } from "../../music/project.ts"
import {
  Button,
  IconButton,
  LevelMeter,
  Menu,
  MenuItem,
  NumberField,
  Popover,
  Segmented,
  Select,
} from "../controls.tsx"
import { useFrames } from "../frames.ts"
import { showDb, toDb } from "../levels.ts"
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
              <MenuItem icon={FilePlus2} onClick={run(() => (ui.set({ begun: false }), s.newSession()))}>
                New song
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
  const { name, saved, isNew } = useStore(s, (s) => ({
    name: s.project.name ?? "",
    saved: s.saved,
    isNew: s.isNew,
  }))
  const [text, setText] = useState<string>()
  const shown = text ?? name
  useEffect(() => {
    document.title = name ? name + " · 3D Composer Studio" : "3D Composer Studio"
  }, [name])
  return (
    <div className="project-name">
      <input
        aria-label="Song name"
        placeholder="Untitled song"
        spellCheck="false"
        autoComplete="off"
        maxLength={maxName}
        value={shown}
        onFocus={(e) => {
          setText(name)
          e.currentTarget.select()
        }}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          if (text !== undefined && text.trim() !== name) s.rename(text)
          setText(undefined)
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") setText(name)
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
  const { studio: s, ui } = useApp()
  const { locked, playing, metronome } = useStore(s, (s) => ({
    locked: s.locked,
    playing: s.playing,
    metronome: s.engine.metronome,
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
        aria-keyshortcuts="Space"
        data-tip={locked ? "Finish recording" : playing ? "Pause" : "Play"}
        data-keys="Space"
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
      <IconButton
        icon={Circle}
        label="Record"
        className={"record" + (locked ? " on" : "")}
        disabled={locked}
        onClick={() => ui.open("record")}
      />
      <IconButton
        icon={Metronome}
        label="Metronome"
        keys="C"
        active={metronome}
        aria-pressed={metronome}
        onClick={() => s.setMetronome(!metronome)}
      />
    </div>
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
// Rewriting the same text would lay the bar out again on every frame.
function write(element: HTMLElement | null, text: string) {
  if (element && element.textContent !== text) element.textContent = text
}

function MasterMeter() {
  const { studio: s, ui } = useApp()
  const { playing, open } = {
    ...useStore(s, (s) => ({ playing: s.playing })),
    ...useStore(ui, (ui) => ({ open: ui.dock === "master" && ui.view === "studio" })),
  }
  useMeters(playing)
  const { meters } = s.engine
  const loudness = useRef<HTMLElement>(null)
  useFrames(() => write(loudness.current, showDb(playing ? meters.short : -Infinity)), playing)
  return (
    <button
      type="button"
      className="master-meter"
      aria-label="Master"
      aria-expanded={open}
      data-tip="Loudness of the last 3 seconds. Open the master"
      onClick={() => ui.toggleDock("master")}
    >
      <span className="bars">
        <LevelMeter className="flat" read={() => toDb(meters.left)} active={playing} />
        <LevelMeter className="flat" read={() => toDb(meters.right)} active={playing} />
      </span>
      <span className="digits" ref={loudness} />
      <small>LUFS</small>
    </button>
  )
}

function Changes() {
  const { studio: s } = useApp()
  const { undo, redo } = useStore(s, (s) => ({
    undo: s.previous.length > 0 && !s.locked,
    redo: s.future.length > 0 && !s.locked,
  }))
  return (
    <div className="pair">
      <IconButton icon={Undo2} label="Undo" keys="⌘Z" disabled={!undo} onClick={() => s.undo()} />
      <IconButton icon={Redo2} label="Redo" keys="⇧⌘Z" disabled={!redo} onClick={() => s.undo(true)} />
    </div>
  )
}

function ViewSwitch() {
  const { studio: s, ui } = useApp()
  const { view } = useStore(ui, ({ view }) => ({ view }))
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
      {view === "stage" && (
        <IconButton icon={Maximize} label="Full screen" keys="F" onClick={s.toggleProjection} />
      )}
    </>
  )
}
