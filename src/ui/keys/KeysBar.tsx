import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from "react"
import { Cable, Circle, Minus, Plus, SlidersHorizontal, Square, X } from "lucide-react"
import { homeOf } from "../../hands/hands.ts"
import { grids, highest, noteUnder, padKeys, pianoKeys, piecesOf } from "../../hands/keys.ts"
import { hitNames } from "../../music/catalog.ts"
import { wholePart } from "../../music/score.ts"
import { instruments, isPitched, loopBeats, trackName, type TrackId } from "../../music/session.ts"
import { chordAt, clamp, mod, noteName } from "../../music/theory.ts"
import { IconButton, Popover, Segmented, Select } from "../controls.tsx"
import { useFrames, write } from "../frames.ts"
import { trackColor } from "../instruments.ts"
import { openLayer, takesLetters } from "../shortcuts.ts"
import { useApp, useLayout, useStore, type Layout } from "../workspace.ts"
import "./keys.css"

// The selected track played by hand, on the screen, on the keys of the computer
// or on a MIDI keyboard, and written into the song on request.
export const KeysBar = memo(function KeysBar() {
  const { studio: s, ui, hands } = useApp()
  const layout = useLayout()
  const { track, name, sound } = useStore(s, (s) => ({
    track: hands.track,
    name: hands.track ? trackName(hands.track, s.song) : "Voice",
    sound: hands.track && instruments[s.song.tracks[hands.track].instrument],
  }))
  // A take keeps its track, whatever is selected meanwhile.
  const { base } = useStore(hands, ({ base, track }) => ({ base, track }))
  const letter = useLetters()
  useComputerKeys()
  // Every track is played where its notes are.
  useEffect(() => {
    if (track) hands.set({ base: homeOf(wholePart(s.song, track), track) })
  }, [track, hands, s])
  return (
    <section
      className="tile keys-bar"
      aria-label="Play by hand"
      style={{ "--accent": track && trackColor(track) } as CSSProperties}
    >
      <div className="keys-track">
        <span>
          <i className="dot" />
          <b className="cut">{name}</b>
        </span>
        <small className="cut">{sound}</small>
        {track && isPitched(track) && (
          <div className="keys-octave" role="group" aria-label="Octave under the hands">
            <IconButton
              icon={Minus}
              size={13}
              className="small"
              label="Lower keys"
              keys={letter("KeyZ")}
              disabled={base < 24}
              onClick={() => hands.set({ base: base - 12 })}
            />
            <b className="digits">{noteName(base)}</b>
            <IconButton
              icon={Plus}
              size={13}
              className="small"
              label="Higher keys"
              keys={letter("KeyX")}
              disabled={base > 84}
              onClick={() => hands.set({ base: base + 12 })}
            />
          </div>
        )}
      </div>
      {track ? (
        <Surface key={isPitched(track) + "" + layout} id={track} base={base} layout={layout} />
      ) : (
        <p className="keys-none">The voice is sung, not played. Choose another track to play it by hand.</p>
      )}
      <div className="keys-take">
        <Record />
        {layout === "narrow" ? (
          <Popover
            label="How to record"
            side="top-end"
            button={(props) => (
              <IconButton icon={SlidersHorizontal} size={16} label="How to record" {...props} />
            )}
          >
            <Options />
          </Popover>
        ) : (
          <Options />
        )}
        <IconButton
          icon={X}
          size={16}
          className="keys-close"
          label="Close the keys"
          keys="Esc"
          onClick={() => ui.set({ keys: false })}
        />
      </div>
    </section>
  )
})

/* What is played becomes notes */

const Record = memo(function Record() {
  const { studio: s, hands } = useApp()
  const { writing } = useStore(hands, ({ writing }) => ({ writing }))
  const { playable, playing } = useStore(s, (s) => ({
    playable: !!hands.track && !s.locked,
    playing: s.playing,
  }))
  const label = useRef<HTMLSpanElement>(null)
  // The beats left before the first bar.
  useFrames(() => {
    const left = writing ? Math.ceil(-hands.now) : 0
    write(label.current, left > 0 ? String(Math.min(4, left)) : writing ? "Stop" : "Record")
  }, writing && playing)
  return (
    <button
      type="button"
      className={"button keys-record" + (writing ? " on" : "")}
      aria-label={writing ? "Stop recording notes" : "Record what I play"}
      aria-pressed={writing}
      data-tip={writing ? "Stop recording. The song goes on" : "Write what you play into the track"}
      disabled={!playable && !writing}
      onClick={() => (writing ? hands.stop() : void hands.record())}
    >
      {writing ? (
        <Square size={11} fill="currentColor" />
      ) : (
        <Circle size={12} fill="currentColor" stroke="none" />
      )}
      <span ref={label} />
    </button>
  )
})

const midiText = {
  missing: "This browser cannot reach MIDI keyboards",
  off: "Connect a MIDI keyboard",
  asking: "Allow MIDI in the message of the browser",
  refused: "MIDI is blocked. Allow it in the site settings",
  on: "No MIDI keyboard found yet. Plug one in",
}
const Options = memo(function Options() {
  const { hands } = useApp()
  const { grid, adding, midi, devices } = useStore(hands, ({ grid, adding, midi, devices }) => ({
    grid,
    adding,
    midi,
    devices,
  }))
  const midiLabel = devices.length ? "Playing from " + devices.join(", ") : midiText[midi]
  return (
    <div className="keys-options">
      <Segmented
        label="What recording does to the part"
        value={adding ? "add" : "new"}
        options={[
          { value: "new", name: "New", label: "Start the part over" },
          { value: "add", name: "Add", label: "Add to the part" },
        ]}
        change={(value) => hands.set({ adding: value === "add" })}
      />
      <Select
        label="Timing of recorded notes"
        data-tip="Recorded notes move to this grid"
        value={grid}
        onChange={(e) => hands.set({ grid: +e.target.value })}
      >
        {grids.map(({ value, name }) => (
          <option key={name} value={value}>
            {name}
          </option>
        ))}
      </Select>
      <IconButton
        icon={Cable}
        size={16}
        label={midiLabel}
        active={devices.length > 0}
        disabled={midi === "missing"}
        onClick={() => void hands.connect()}
      />
    </div>
  )
})

/* The keys on the screen */

// Which computer key plays a note, as printed on the user's own keyboard.
const printed = new Map<string, string>()
type Keyboard = { getLayoutMap?: () => Promise<ReadonlyMap<string, string>> }
function useLetters() {
  const [, loaded] = useState(printed.size)
  useEffect(() => {
    if (printed.size) return
    void (navigator as { keyboard?: Keyboard }).keyboard
      ?.getLayoutMap?.()
      .then((map) => {
        for (const [code, letter] of map) printed.set(code, letter.toUpperCase())
        loaded(printed.size)
      })
      .catch(() => {})
  }, [])
  return (code: string) =>
    printed.get(code) ?? { Semicolon: ";", Quote: "'" }[code] ?? code.replace(/^Key/, "")
}

type Shown = { pitch: number; name: string; letter?: string; black?: boolean; at: number }
const isBlack = (pitch: number) => [1, 3, 6, 8, 10].includes(mod(pitch, 12))
function pianoFrom(first: number, whites: number) {
  const keys: Shown[] = []
  for (let pitch = first, white = 0; pitch <= highest; pitch++) {
    const black = isBlack(pitch)
    if (white >= whites && !(black && white === whites)) break
    if (black && white === whites) break
    keys.push({ pitch, name: noteName(pitch), black, at: black ? white - 0.31 : white++ })
  }
  return keys
}

const Surface = memo(function Surface({ id, base, layout }: { id: TrackId; base: number; layout: Layout }) {
  const { studio: s, hands } = useApp()
  const { song, playing, at } = useStore(s, (s) => ({
    song: s.song,
    playing: s.playing,
    at: s.playing ? 0 : s.engine.position,
  }))
  const { held } = useStore(hands, ({ held }) => ({ held }))
  const letter = useLetters()
  const pitched = isPitched(id)
  const element = useRef<HTMLDivElement>(null)
  const [whites, setWhites] = useState(0)
  useLayoutEffect(() => {
    if (!pitched) return
    const measure = () =>
      setWhites(clamp(Math.floor(element.current!.clientWidth / (layout === "narrow" ? 38 : 34)), 8, 42))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element.current!)
    return () => observer.disconnect()
  }, [pitched, layout])
  // With room to spare the letters are not at the very beginning.
  const first = Math.max(12, whites >= 22 ? base - 12 : base)
  const pieces = pitched ? "" : piecesOf(song, id).join()
  const keys = useMemo(() => {
    if (pitched) return pianoFrom(first, whites)
    return pieces.split(",").map((pitch, at): Shown => ({ pitch: +pitch, name: hitNames[+pitch], at }))
  }, [pitched, first, whites, pieces])
  const codes = pitched ? pianoKeys : padKeys
  const letters = new Map(codes.map((code) => [noteUnder(code, song, id, base), letter(code)]))

  useLights(element, { id, playing, at, held, pitched, keys })
  const touch = useTouch(id)
  return (
    <div
      ref={element}
      className={pitched ? "piano" : "pads" + (keys.length > 7 ? " kit" : "")}
      role="group"
      aria-label={pitched ? "Piano keys" : "Pads"}
      style={{ "--whites": whites } as CSSProperties}
      {...touch}
    >
      {keys.map(({ pitch, name, black, at }) => (
        <button
          key={pitch}
          type="button"
          tabIndex={-1}
          aria-label={name}
          data-pitch={pitch}
          className={black ? "black" : ""}
          style={pitched ? ({ "--at": at } as CSSProperties) : undefined}
        >
          {!pitched && <span className="cut">{name}</span>}
          <i />
          {letters.has(pitch) && <kbd>{letters.get(pitch)}</kbd>}
          {pitched && !(pitch % 12) && <small>{name}</small>}
        </button>
      ))}
    </div>
  )
})

// Lights the keys held and those the song is playing, and marks the notes of
// the chord of the bar. It writes only what changes, on every frame.
function useLights(
  element: { current: HTMLDivElement | null },
  {
    id,
    playing,
    at,
    held,
    pitched,
    keys,
  }: {
    id: TrackId
    playing: boolean
    at: number
    held: ReadonlyMap<string, { id: TrackId; pitch: number }>
    pitched: boolean
    keys: Shown[]
  },
) {
  const { studio: s, hands } = useApp()
  const shown = useRef(new Map<number, string>())
  useLayoutEffect(() => shown.current.clear(), [keys])
  useFrames(() => {
    const root = element.current
    if (!root) return
    const { song, engine } = s
    const beat = mod(playing ? engine.audiblePosition : at, loopBeats(song))
    const { root: tonic, tones } = chordAt(song.progression[Math.floor(beat / 4)])
    const chord = new Set(pitched ? tones.map((tone) => mod(tonic + tone, 12)) : [])
    const now = new Set<number>()
    // Nothing sounds during a count-in.
    if (playing && hands.now >= 0) {
      const octave = pitched ? song.tracks[id].octave * 12 : 0
      for (const note of engine.performance[id] ?? []) {
        if (note.at > beat) break
        if (note.at + Math.max(note.length, 0.12) > beat) now.add(note.pitch - octave)
      }
    }
    const down = new Set<number>()
    for (const key of held.values()) if (key.id === id) down.add(key.pitch)
    keys.forEach(({ pitch, black }, i) => {
      const look = [
        black && "black",
        down.has(pitch) && "down",
        now.has(pitch) && "sounding",
        chord.has(mod(pitch, 12)) && "tone",
      ]
        .filter(Boolean)
        .join(" ")
      if (shown.current.get(pitch) === look) return
      shown.current.set(pitch, look)
      const key = root.children[i]
      if (key) key.className = look
    })
  }, playing)
}

// Every finger holds a key and may slide over the others. The lower a key is
// touched, the harder it is struck.
function useTouch(id: TrackId) {
  const { hands } = useApp()
  const fingers = useRef(new Map<number, string>())
  useEffect(() => {
    const now = fingers.current
    return () => {
      for (const pointer of now.keys()) hands.lift("finger " + pointer)
      now.clear()
    }
  }, [id, hands])
  function follow(e: PointerEvent) {
    const under = document.elementFromPoint(e.clientX, e.clientY)
    const key = under?.closest<HTMLElement>("[data-pitch]")
    const pitch = e.currentTarget.contains(key ?? null) ? key!.dataset.pitch! : ""
    if (fingers.current.get(e.pointerId) === pitch) return
    fingers.current.set(e.pointerId, pitch)
    const source = "finger " + e.pointerId
    if (!pitch) return hands.lift(source, e.timeStamp)
    const { top, height } = key!.getBoundingClientRect()
    hands.press(source, +pitch, 0.45 + 0.55 * clamp((e.clientY - top) / height, 0, 1), e.timeStamp)
  }
  function leave(e: PointerEvent) {
    if (fingers.current.delete(e.pointerId)) hands.lift("finger " + e.pointerId, e.timeStamp)
  }
  return {
    onPointerDown(e: PointerEvent) {
      if (e.button) return
      e.preventDefault()
      e.currentTarget.setPointerCapture(e.pointerId)
      follow(e)
    },
    onPointerMove(e: PointerEvent) {
      if (fingers.current.has(e.pointerId)) follow(e)
    },
    onPointerUp: leave,
    onPointerCancel: leave,
    onLostPointerCapture: leave,
  }
}

const playing = new Set([...pianoKeys, ...padKeys])
// While the bar is open the letters are notes, before any shortcut. Those that
// an instrument with few pieces does not use do nothing at all.
function useComputerKeys() {
  const { studio: s, ui, hands } = useApp()
  useEffect(() => {
    // A Mac does not say which keys are let go while ⌘ is down.
    function command({ key }: KeyboardEvent) {
      if (key === "Meta") for (const code of [...hands.held.keys()]) if (playing.has(code)) hands.lift(code)
    }
    function down(e: KeyboardEvent) {
      command(e)
      if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing || ui.dialog || s.locked) return
      if (takesLetters(e.target)) return
      const { track, base, velocity } = hands
      const pitch = track && noteUnder(e.code, s.song, track, base)
      if (pitch !== undefined) {
        if (!e.repeat) hands.press(e.code, pitch, velocity, e.timeStamp)
      } else if (e.code === "KeyZ" || e.code === "KeyX") {
        hands.set({ base: base + (e.code === "KeyZ" ? -12 : 12) })
      } else if (e.code === "KeyC" || e.code === "KeyV") {
        hands.set({ velocity: velocity + (e.code === "KeyC" ? -0.1 : 0.1) })
        s.notify("Strength " + Math.round(hands.velocity * 100) + "%")
      } else if (e.key === "Escape" && !s.projection) {
        // What is under way stops first.
        const { listening, analysing } = s.recorder
        if (listening || analysing || s.working || openLayer()) return
        ui.set({ keys: false })
      } else if (!playing.has(e.code)) return
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    function up(e: KeyboardEvent) {
      command(e)
      hands.lift(e.code, e.timeStamp)
    }
    window.addEventListener("keydown", down, true)
    window.addEventListener("keyup", up, true)
    return () => {
      window.removeEventListener("keydown", down, true)
      window.removeEventListener("keyup", up, true)
      hands.rest()
      hands.stop()
    }
  }, [s, ui, hands])
}
