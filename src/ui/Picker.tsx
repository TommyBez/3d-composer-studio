import { useMemo, useRef, useState, type KeyboardEvent } from "react"
import { ChevronLeft, Search } from "lucide-react"
import { entry, families, synthSounds, type SynthSound } from "../music/catalog.ts"
import { instruments, roles, tracks, type PlayedRole, type TrackId } from "../music/session.ts"
import type { Studio } from "../studio.ts"
import { IconButton, Sheet, type Controls } from "./common.tsx"
import { canPlay, isFree, usualRole } from "./instruments.ts"

const parts = roles.filter((role): role is PlayedRole => role !== "vocal")
const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()

// The first track of a role is always there: use it before adding a second.
function add(s: Studio, role: PlayedRole, instrument: SynthSound): TrackId | undefined {
  if (!isFree(s.song, role)) return s.addTrack(role, instrument)
  s.track(role, { enabled: true, instrument })
  return role
}

export function InstrumentPicker({
  studio: s,
  show,
  done,
}: Pick<Controls, "studio" | "show"> & { done: (added?: TrackId) => void }) {
  const [text, setText] = useState("")
  const [part, setPart] = useState<PlayedRole>()
  const list = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const groups = useMemo(() => {
    const words = plain(text).split(" ").filter(Boolean)
    if (text.trim() && !words.length) return []
    return families.flatMap((family) => {
      const sounds = synthSounds.filter((sound) => {
        const role = part ?? usualRole(sound)
        const name = plain([instruments[sound], family, tracks[role].name].join(" "))
        return entry(sound).family === family && canPlay(role, sound) && words.every((w) => name.includes(w))
      })
      return sounds.length ? [{ family, sounds }] : []
    })
  }, [text, part])
  const first = groups[0]?.sounds[0]
  // Enter takes the name being typed before anything else that contains it.
  const best =
    groups
      .flatMap(({ sounds }) => sounds)
      .find((sound) => plain(instruments[sound]).startsWith(plain(text))) ?? first
  const choose = (sound: SynthSound) => done(add(s, part ?? usualRole(sound), sound))

  // One stop for the Tab key, then the arrows walk the whole list.
  function walk(e: KeyboardEvent<HTMLElement>) {
    const items = [...(list.current?.querySelectorAll("button") ?? [])]
    const here = items.indexOf(e.target as HTMLButtonElement)
    const { offsetTop: top, offsetLeft: left } = items[Math.max(0, here)] ?? {}
    const below = (item: HTMLElement) => item.offsetTop > top && item.offsetLeft === left
    const above = (item: HTMLElement) => item.offsetTop < top && item.offsetLeft === left
    const next = {
      ArrowDown: () => (here < 0 ? items[0] : items.slice(here).find(below)),
      ArrowUp: () => items.slice(0, Math.max(0, here)).findLast(above),
      ArrowRight: () => items[here + 1],
      ArrowLeft: () => items[here - 1],
    }[e.key]
    if (!next || (here < 0 && e.key !== "ArrowDown")) return
    e.preventDefault()
    const target = next()
    if (target) target.focus()
    else if (e.key === "ArrowUp") search.current?.focus()
  }

  return (
    <Sheet title="Add instrument" show={show} className="mixer picker" focus={search}>
      <form
        className="picker-search"
        onSubmit={(e) => {
          e.preventDefault()
          if (best && plain(text)) choose(best)
        }}
      >
        <IconButton icon={ChevronLeft} label="Back to the mixer" size={17} onClick={() => done()} />
        <label className="search">
          <Search size={15} />
          <input
            ref={search}
            type="search"
            aria-label="Search instruments"
            placeholder="Search"
            autoComplete="off"
            spellCheck="false"
            enterKeyHint="done"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={walk}
          />
        </label>
        <label className="plays">
          Plays
          <select value={part ?? ""} onChange={(e) => setPart((e.target.value as PlayedRole) || undefined)}>
            <option value="">Suggested</option>
            {parts.map((role) => (
              <option key={role} value={role}>
                {tracks[role].name}
              </option>
            ))}
          </select>
        </label>
      </form>
      <div className="catalogue" ref={list} onKeyDown={walk}>
        {groups.map(({ family, sounds }) => (
          <section key={family} aria-label={family}>
            <h3>{family}</h3>
            <div className="sounds">
              {sounds.map((sound) => (
                <button
                  key={sound}
                  type="button"
                  tabIndex={sound === first ? 0 : -1}
                  onClick={() => choose(sound)}
                >
                  <b>{instruments[sound]}</b>
                  <small>{tracks[part ?? usualRole(sound)].name}</small>
                </button>
              ))}
            </div>
          </section>
        ))}
        <p role="status">{groups.length ? "" : "No instrument matches."}</p>
      </div>
    </Sheet>
  )
}
