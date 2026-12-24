import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
} from "react"
import { Check, Mic, Pause, Play, Volume2 } from "lucide-react"
import { entry } from "../../music/catalog.ts"
import {
  instruments,
  maxTracks,
  roleOf,
  trackIds,
  trackName,
  tracks,
  type PlayedRole,
  type Role,
} from "../../music/session.ts"
import { clamp, plural } from "../../music/theory.ts"
import { Button, Dialog, IconButton, Select } from "../controls.tsx"
import { canPlay, trackColor, usualRole } from "../instruments.ts"
import { singlePress } from "../start/press.ts"
import { useApp, useLayout, useStore } from "../workspace.ts"
import { useKeys } from "./keys.ts"
import { Preview } from "./preview.ts"
import { Reach } from "./Reach.tsx"
import { SearchField } from "./SearchField.tsx"
import {
  about,
  find,
  groupsFor,
  hasRoom,
  heardIn,
  isSynth,
  nameOf,
  parts,
  recent,
  remember,
  suggested,
  type Choice,
  type Group,
} from "./sounds.ts"
import "./browser.css"

const fingers = () => matchMedia("(pointer: coarse)").matches
const same = (a?: Choice, b?: Choice) => a === b || (!!a && !!b && nameOf(a) === nameOf(b))

export default function Browser() {
  const { studio: s, ui } = useApp()
  const { replace } = useStore(ui, ({ browsing }) => ({ replace: browsing.replace }))
  const { song, playing, auditioning, gone } = useStore(s, (s) => ({
    song: s.song,
    playing: s.playing,
    auditioning: !!s.engine.auditioning,
    gone: !!replace && !s.tracks.includes(replace),
  }))
  const narrow = useLayout() === "narrow"
  const [preview] = useState(() => new Preview(s))
  const field = useRef<HTMLInputElement>(null)
  const sounds = useRef<HTMLDivElement>(null)

  // Which part the sound is for, if somebody has said so.
  const [part, setPart] = useState<PlayedRole>()
  const role: Role | undefined = replace ? roleOf(replace) : part
  const channel = replace && song.tracks[replace]
  const now: Choice | undefined = channel && { sound: channel.instrument, role: role! }

  // Not on every change of the song: the list stays still while one adds.
  const groups = useMemo(() => groupsFor(s.song, role), [s, role, song.style])
  const [family, setFamily] = useState(
    () => now && groups.find((g) => g.name !== recent && g.choices.some((choice) => same(choice, now)))?.name,
  )
  const [text, setText] = useState("")
  const searching = !!text.trim()
  const shown = searching ? undefined : (groups.find(({ name }) => name === family) ?? groups[0])
  const list = useMemo(() => shown?.choices ?? find(text, role), [shown, text, role])
  // A single letter finds almost everything: first what one can see of it.
  const later = useDeferredValue(list.length, 0)

  // The sound one is on, and the last one that was heard. The best match of a
  // search is only pointed at: the first arrow plays it.
  const [at, setAt] = useState(now)
  const [heard, setHeard] = useState(now)

  useEffect(() => {
    if (gone) ui.close()
  }, [gone, ui])
  // On a phone the field would bring up the keyboard over the sounds.
  useEffect(() => {
    ;(fingers() ? sounds : field).current?.focus()
    return () => preview.stop()
  }, [preview])
  // Starting the song puts the sound in it, stopping takes it out again.
  useEffect(() => {
    if (playing && !gone) preview.again()
    else preview.restore()
  }, [playing, song, gone, preview])
  useLayoutEffect(() => {
    sounds.current!.scrollTop = 0
  }, [list])
  // Its row may be one of those that come later.
  useLayoutEffect(() => {
    if (at) document.getElementById("sound-" + nameOf(at))?.scrollIntoView({ block: "nearest" })
  }, [at, list, later])

  function go(choice: Choice, held = false) {
    setAt(choice)
    setHeard(choice)
    if (held) preview.hearSoon(choice, replace)
    else preview.hear(choice, replace)
  }
  function move(step: number, held: boolean) {
    if (!list.length) return
    const from = list.findIndex((choice) => same(choice, at))
    if (from < 0) return go(list.at(step > 0 ? 0 : -1)!, held)
    const next = list[same(at, heard) || step < 0 ? clamp(from + step, 0, list.length - 1) : from]
    if (!same(next, at) || !same(next, heard)) go(next, held)
  }
  function search(text: string) {
    setText(text)
    setAt(text.trim() ? find(text, role)[0] : now)
  }
  const show = useCallback((name: string) => {
    setText("")
    setFamily(name)
    setAt(undefined)
  }, [])
  const press = useCallback(
    (name: string) => {
      show(name)
      sounds.current!.focus()
    },
    [show],
  )
  function assign(part?: PlayedRole) {
    setPart(part)
    if (!at || !isSynth(at.sound)) return
    const next = { sound: at.sound, role: part ?? usualRole(at.sound) }
    if (canPlay(next.role, next.sound)) go(next)
    else setAt(undefined)
  }
  // With `stay` one can put together a whole band without leaving.
  function choose(choice: Choice, stay = false) {
    const { sound, role } = choice
    if (!replace && !hasRoom(song, role)) return setAt(choice)
    preview.taken()
    if (role === "vocal" || !isSynth(sound)) s.track("vocal", { instrument: sound })
    else {
      if (!channel || channel.instrument !== sound || !channel.enabled) s.chooseSound(sound, role, replace)
      remember(sound)
    }
    if (!stay) ui.close()
  }

  useKeys((e) => {
    const target = e.target as Element
    if (e.metaKey || e.ctrlKey || e.altKey || target.matches("select")) return
    // A family, or the voice, is pressed with the same keys that choose a sound.
    if (/^( |Enter)$/.test(e.key) && target.closest("button")) return
    const typing = target === field.current
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10 }[e.key]
    const side = { ArrowRight: 1, ArrowLeft: -1 }[e.key]
    if (step) move(step, e.repeat)
    else if (side && shown) {
      show(groups[clamp(groups.indexOf(shown) + side, 0, groups.length - 1)].name)
      if (!typing) sounds.current!.focus()
    } else if (e.key === "Enter") {
      // The press that opened the browser may still be down.
      if (at && !e.repeat) choose(at, e.shiftKey)
    } else if (e.key === "Escape" && text) search("")
    else if (e.key === " " && typing && !searching) s.toggle()
    else if (typing) return
    else if (/^(Home|End)$/.test(e.key)) {
      const end = list.at(e.key === "Home" ? 0 : -1)
      if (end) go(end)
    }
    // Letters go to the search from anywhere, before they are shortcuts.
    else if (e.key === "Backspace" || (e.key.length === 1 && e.key !== " ")) {
      field.current!.focus()
      search(e.key === "Backspace" ? text.slice(0, -1) : text + e.key)
    } else return
    e.preventDefault()
  })

  return (
    <Dialog
      title={replace ? "Sound of " + trackName(replace, song) : "Add instrument"}
      close={ui.close}
      className="browser"
      footer={
        <>
          <Chosen
            choice={at}
            playing={playing}
            replacing={!!replace}
            full={!!at && !replace && !hasRoom(song, at.role)}
          />
          {!replace && <Plays at={at} part={part} assign={assign} />}
          {at && isSynth(at.sound) && (
            <Reach sound={at.sound} strike={(pitch) => preview.strike(at, pitch, replace)} />
          )}
          <Button
            kind="primary"
            keys="Enter"
            tip={replace ? undefined : "Shift adds it and stays here"}
            disabled={!at || (!replace && !hasRoom(song, at.role))}
            onClick={(e) => {
              singlePress(e)
              choose(at!, e.shiftKey)
            }}
          >
            {replace ? "Replace" : "Add"}
          </Button>
        </>
      }
    >
      <div className="browser-page">
        <div className="browser-search">
          <SearchField
            field={field}
            label="Search instruments"
            placeholder={role ? "Name, family or style" : "Name, family, part or style"}
            role="combobox"
            aria-expanded="true"
            aria-controls="sounds"
            aria-autocomplete="list"
            aria-activedescendant={at && "sound-" + nameOf(at)}
            enterKeyHint="done"
            value={text}
            change={search}
          />
          {!replace && narrow && (
            <IconButton icon={Mic} label="Record a voice" onClick={() => ui.open("record")} />
          )}
        </div>
        <div className="browser-side">
          <Families groups={groups} shown={shown?.name} show={press} />
          {!replace && !narrow && (
            <Button kind="plain" icon={Mic} className="browser-voice" onClick={() => ui.open("record")}>
              Record a voice
            </Button>
          )}
        </div>
        <div
          ref={sounds}
          id="sounds"
          className="browser-list"
          role="listbox"
          tabIndex={0}
          aria-label={shown?.name ?? "Results"}
          aria-activedescendant={at && "sound-" + nameOf(at)}
          onPointerDown={(e) => {
            const choice = under(e, list)
            // Fingers scroll the list as well: they choose with a click.
            if (choice && e.pointerType === "mouse" && !e.button) go(choice)
          }}
          onClick={(e) => {
            const choice = under(e, list)
            if (choice && (e.nativeEvent as PointerEvent).pointerType !== "mouse") go(choice)
          }}
          onDoubleClick={(e) => {
            const choice = under(e, list)
            if (choice) choose(choice, e.shiftKey)
          }}
        >
          {list.slice(0, Math.max(24, later)).map((choice, i) => (
            <Sound
              key={nameOf(choice)}
              choice={choice}
              index={i}
              on={same(choice, at)}
              live={same(choice, heard) && (playing || auditioning)}
              color={replace ? trackColor(replace) : tracks[choice.role].color}
              part={!role}
              mark={
                replace
                  ? same(choice, now)
                    ? "Now"
                    : ""
                  : trackIds(song).some(
                        (id) =>
                          roleOf(id) === choice.role &&
                          song.tracks[id].enabled &&
                          song.tracks[id].instrument === choice.sound,
                      )
                    ? "In the song"
                    : ""
              }
            />
          ))}
          {!list.length && (
            <p className="browser-nothing">
              No instrument matches.
              <span>Try a family, like strings, or a part, like bass.</span>
            </p>
          )}
        </div>
        <p className="unseen" role="status">
          {searching && plural(list.length, "instrument")}
        </p>
      </div>
    </Dialog>
  )
}

function under(e: MouseEvent, list: Choice[]) {
  const row = (e.target as Element).closest<HTMLElement>("[role=option]")
  return row ? list[+row.dataset.index!] : undefined
}

const Families = memo(function Families({
  groups,
  shown,
  show,
}: {
  groups: Group[]
  shown?: string
  show: (name: string) => void
}) {
  const element = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const tab = element.current!.querySelector("[aria-selected=true]")
    tab?.scrollIntoView({ block: "nearest", inline: "center" })
  }, [shown])
  return (
    <div ref={element} className="browser-families" role="tablist" aria-label="Families">
      {groups.map(({ name, choices }, i) => (
        <button
          key={name}
          type="button"
          role="tab"
          aria-controls="sounds"
          aria-selected={name === shown}
          className={name === recent || (name === suggested && groups[1]?.name !== recent) ? "last" : ""}
          tabIndex={name === shown || (!shown && !i) ? 0 : -1}
          onClick={() => show(name)}
        >
          <span className="cut">{name}</span>
          <small className="digits">{choices.length}</small>
        </button>
      ))}
    </div>
  )
})

type SoundProps = {
  choice: Choice
  index: number
  on: boolean
  live: boolean
  color: string
  part: boolean
  mark: string
}
const Sound = memo(function Sound({ choice, index, on, live, color, part, mark }: SoundProps) {
  const { sound, role, title } = choice
  const { range } = isSynth(sound) ? entry(sound) : {}
  const name = instruments[sound]
  return (
    <>
      {title && (
        <p className="caption" role="presentation">
          {title}
        </p>
      )}
      <div
        role="option"
        id={"sound-" + nameOf(choice)}
        data-index={index}
        aria-selected={on}
        aria-label={[name, tracks[role].name, mark].filter(Boolean).join(", ")}
        className="browser-sound"
        style={{ "--accent": color } as CSSProperties}
      >
        {live ? <Volume2 size={14} strokeWidth={2.2} /> : <i className="browser-dot" />}
        <b>
          <span className="cut">{name}</span>
          {mark && (
            <span data-tip={mark}>
              <Check size={13} strokeWidth={2.4} />
            </span>
          )}
        </b>
        {range ? (
          <span className="browser-extent">
            <i
              style={{ left: (range[0] - 21) / 0.88 + "%", width: (range[1] - range[0] + 1) / 0.88 + "%" }}
            />
          </span>
        ) : (
          <small className="cut">{heardIn(sound)}</small>
        )}
        {part && <small className="cut">{tracks[role].name}</small>}
      </div>
    </>
  )
})

function Chosen({
  choice,
  playing,
  replacing,
  full,
}: {
  choice?: Choice
  playing: boolean
  replacing: boolean
  full: boolean
}) {
  const { studio: s } = useApp()
  const { hasSound } = useStore(s, ({ hasSound }) => ({ hasSound }))
  if (!choice) {
    const hear = playing ? " a sound to hear it in the song." : " a sound to hear it."
    return (
      <p className="browser-chosen hint">
        {fingers()
          ? "Touch" + hear
          : `Move to${hear} Enter or a double click ${replacing ? "takes" : "adds"} it.`}
      </p>
    )
  }
  return (
    <div className="browser-chosen">
      {hasSound && (
        <IconButton
          icon={playing ? Pause : Play}
          keys="Space"
          label={playing ? "Pause the song" : "Hear it in the song"}
          onClick={s.toggle}
        />
      )}
      <span>
        <b className="cut">{instruments[choice.sound]}</b>
        {full ? (
          <small role="alert">A song can have up to {maxTracks} tracks. Remove one to add this.</small>
        ) : (
          <small className="cut">
            {playing || isSynth(choice.sound) ? about(choice.sound) : "Play the song to hear it"}
          </small>
        )}
      </span>
    </div>
  )
}

function Plays({
  at,
  part,
  assign,
}: {
  at?: Choice
  part?: PlayedRole
  assign: (part?: PlayedRole) => void
}) {
  return (
    <label className="browser-plays">
      <span className="caption">Plays</span>
      <Select
        label="Plays"
        value={part ?? at?.role ?? ""}
        onChange={(e) => assign((e.target.value || undefined) as PlayedRole | undefined)}
      >
        <option value="">Usual part</option>
        {parts.map((role) => (
          <option key={role} value={role}>
            {tracks[role].name}
          </option>
        ))}
      </Select>
    </label>
  )
}
