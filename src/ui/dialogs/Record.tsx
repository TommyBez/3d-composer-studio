import { memo, useEffect, useState, type CSSProperties } from "react"
import {
  AudioLines,
  CircleAlert,
  FileMusic,
  Headphones,
  KeyboardMusic,
  Metronome,
  Mic,
  Music2,
  Piano,
  type LucideIcon,
} from "lucide-react"
import type { CaptureTarget } from "../../music/edits.ts"
import { songOf } from "../../music/section.ts"
import {
  instruments,
  loopBeats,
  secondsPerBeat,
  trackName,
  type Channel,
  type Song,
} from "../../music/session.ts"
import { plural } from "../../music/theory.ts"
import type { Studio } from "../../studio.ts"
import { beginsHere, Dialog, Keys, Toggle } from "../controls.tsx"
import { trackColor } from "../instruments.ts"
import { useApp, useStore, type Workspace } from "../workspace.ts"
import "./record.css"

const takes: { id: CaptureTarget; icon: LucideIcon; how: string; keys?: string }[] = [
  { id: "lead", icon: Music2, how: "Hum or sing a tune, in any octave.", keys: "H" },
  { id: "bass", icon: AudioLines, how: "Sing the line as you like, it goes down to the bass." },
  { id: "piano", icon: Piano, how: "Tap a rhythm on the table and the chords play it, or sing a tune." },
  {
    id: "vocal",
    icon: Mic,
    how: "Your own voice, tuned to the chords and looped.",
    keys: "V",
  },
]

export default function Record() {
  const { ui } = useApp()
  const access = useMicrophone()
  useLetters()
  return (
    <Dialog title="Record" close={ui.close} className="record-dialog">
      <div className="record-page" tabIndex={-1} ref={beginsHere}>
        <ByHand />
        <h3>With the microphone</h3>
        <Plan />
        {access !== "ask" && access !== "ready" && (
          <p className="no-microphone">
            <CircleAlert size={15} />
            {access === "blocked"
              ? "The browser blocks the microphone on this page. Allow it in the site settings, or import a file."
              : "The microphone needs a secure address, one that begins with https. Files can be imported anyway."}
          </p>
        )}
        <ul className="record-takes">
          {takes.map((take) => (
            <Take key={take.id} {...take} />
          ))}
        </ul>
        <Hints asks={access === "ask"} />
      </div>
    </Dialog>
  )
}

// As one says it, on one line.
function howLong(song: Song) {
  const seconds = loopBeats(song) * secondsPerBeat(song)
  const whole = Math.round(seconds)
  const text =
    seconds < 60 ? +seconds.toFixed(1) + " s" : Math.floor(whole / 60) + " min " + (whole % 60) + " s"
  return text.replaceAll(" ", "\u00a0")
}

// What happens after the press: four beats, then the loop with its chords, or only
// the bars of it that go round.
const Plan = memo(function Plan() {
  const { studio: s } = useApp()
  const { song, cycle, playing, metronome } = useStore(s, (s) => ({
    song: s.song,
    cycle: s.engine.cycle,
    playing: s.playing,
    metronome: s.engine.metronome,
  }))
  const recorded = cycle ? songOf(song, cycle) : song
  const { progression } = recorded
  const bars = progression.length
  const first = (cycle?.from ?? 0) / 4 + 1
  const which = bars > 1 ? `bars ${first}–${first + bars - 1}` : `bar ${first}`
  const every = bars > 64 ? 16 : bars > 32 ? 8 : 4
  return (
    <div className="record-plan">
      <div className="record-line" aria-hidden="true">
        <span>
          {[1, 2, 3, 4].map((beat) => (
            <i key={beat}>{beat}</i>
          ))}
        </span>
        <ol className={bars > 8 ? "many" : bars > 4 ? "some" : ""}>
          {progression.map((chord, i) => (
            <li key={i} className={i % every ? undefined : "numbered"}>
              <b>{chord}</b>
              <small>{i % every === 0 && first + i}</small>
            </li>
          ))}
        </ol>
      </div>
      <p>
        {playing && "The song goes on. "}Four beats to get ready, then{" "}
        {cycle ? which + " once" : "one whole loop: " + plural(bars, "bar")}, {howLong(recorded)}. It ends by
        itself.
      </p>
      <Toggle
        on={metronome}
        data-tip="A click on every beat"
        data-keys="C"
        onClick={() => s.setMetronome(!metronome)}
      >
        <Metronome size={14} />
        Metronome
      </Toggle>
    </div>
  )
})

// What a track already has, as one would call it: a take changes all of it, or the
// bars that go round.
function written({ notes, enabled, pattern, figure }: Channel, cycling: boolean) {
  if (!notes?.length && !enabled && !pattern && !figure) return
  return cycling ? "those bars" : notes?.length ? "its " + plural(notes.length, "note") : "its part"
}

function Choice({
  id,
  icon: Icon,
  name,
  label,
  how,
  now,
  keys,
  begin,
}: {
  id: string
  icon: LucideIcon
  name: string
  label: string
  how: string
  now: string
  keys?: string
  begin: () => void
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-describedby={`take-${id} now-${id}`}
      aria-keyshortcuts={keys}
      onClick={begin}
    >
      <Icon size={18} strokeWidth={1.9} />
      <span className="take-text">
        <b>
          {name}
          {keys && <Keys>{keys}</Keys>}
        </b>
        <span id={"take-" + id}>{how}</span>
        <small id={"now-" + id}>{now}</small>
      </span>
      <span className="take-start">
        <i />
        <em>Record</em>
      </span>
    </button>
  )
}

// The selected track under the hands. The voice is not played but sung.
const ByHand = memo(function ByHand() {
  const { studio: s, ui, hands } = useApp()
  const { track, name, now } = useStore(s, ({ song, engine }) => {
    const { track } = hands
    if (!track) return { track, name: "", now: "" }
    const part = written(song.tracks[track], !!engine.cycle)
    const change = part && (hands.adding ? " · adds to " : " · replaces ") + part
    return {
      track,
      name: "Play " + trackName(track, song) + " on the keys",
      now: instruments[song.tracks[track].instrument] + (change || ""),
    }
  })
  if (!track) return null
  return (
    <div className="record-take by-hand" style={{ "--accent": trackColor(track) } as CSSProperties}>
      <Choice
        id="keys"
        icon={KeyboardMusic}
        name={name}
        label={name}
        how="On the computer keys, a MIDI keyboard or the screen, until you stop."
        now={now}
        begin={() => {
          ui.set({ dialog: undefined, keys: true, begun: true })
          void hands.record()
        }}
      />
    </div>
  )
})

const Take = memo(function Take({ id, icon, how, keys }: (typeof takes)[number]) {
  const { studio: s, ui } = useApp()
  const { name, now } = useStore(s, ({ song, project, engine }) => {
    const name = trackName(id, song)
    if (id === "vocal") {
      const before = engine.cycle ? "Replaces the voice of those bars" : "Replaces the voice recorded before"
      return { name, now: project.take ? before : "Nothing recorded yet" }
    }
    const part = written(song.tracks[id], !!engine.cycle)
    const now = instruments[song.tracks[id].instrument] + (part ? " · replaces " + part : "")
    return { name, now }
  })
  return (
    <li className="record-take" style={{ "--accent": trackColor(id) } as CSSProperties}>
      <Choice
        id={id}
        icon={icon}
        name={name}
        label={"Record " + name}
        how={how}
        now={now}
        keys={keys}
        begin={() => begin(s, ui, id)}
      />
      <label className="button plain" data-tip="Use an audio file instead">
        <FileMusic size={15} strokeWidth={1.9} />
        <span>Import</span>
        <input
          type="file"
          className="unseen"
          accept="audio/*"
          aria-label={"Import " + name}
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (!file) return
            ui.close()
            void s.openFile(file, id)
          }}
        />
      </label>
    </li>
  )
})

function begin(s: Studio, ui: Workspace, target: CaptureTarget) {
  ui.close()
  void s.recorder.begin(target)
}

// The keys written in this window work in it, wherever the focus is.
function useLetters() {
  const { studio: s, ui } = useApp()
  useEffect(() => {
    function pressed(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return
      const key = e.key.toUpperCase()
      const take = takes.find(({ keys }) => keys === key)
      if (take) begin(s, ui, take.id)
      else if (key === "C") s.setMetronome(!s.engine.metronome)
      else return
      e.preventDefault()
      e.stopPropagation()
    }
    window.addEventListener("keydown", pressed, true)
    return () => window.removeEventListener("keydown", pressed, true)
  }, [s, ui])
}

type Access = "ready" | "ask" | "blocked" | "missing"
function useMicrophone() {
  // Without a secure address the browser has no such thing.
  const missing = !("mediaDevices" in navigator)
  const [access, setAccess] = useState<Access>(missing ? "missing" : "ready")
  useEffect(() => {
    if (missing) return
    const controller = new AbortController()
    const { signal } = controller
    // Not every browser tells: then the answer comes with the first take.
    void navigator.permissions
      ?.query({ name: "microphone" as PermissionName })
      .then((status) => {
        const read = () =>
          setAccess(({ granted: "ready", prompt: "ask", denied: "blocked" } as const)[status.state])
        if (signal.aborted) return
        read()
        status.addEventListener("change", read, { signal })
      })
      .catch(() => {})
    return () => controller.abort()
  }, [missing])
  return access
}

function Hints({ asks }: { asks: boolean }) {
  const { studio: s } = useApp()
  const { length, silent } = useStore(s, (s) => ({
    length: howLong(s.song),
    silent: !s.hasSound && !s.engine.metronome,
  }))
  return (
    <ul className="record-hints">
      {silent && (
        <li>
          <Metronome size={15} />
          Nothing plays yet: with the metronome you keep the time.
        </li>
      )}
      {asks && (
        <li>
          <Mic size={15} />
          The browser will ask for the microphone the first time.
        </li>
      )}
      <li>
        <Headphones size={15} />
        Headphones give the cleanest take, as the microphone hears only you.
      </li>
      <li>
        <FileMusic size={15} />
        Of an imported file the first {length} are used, as long as the loop.
      </li>
    </ul>
  )
}
