import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
} from "react"
import { Copy, Download, Ellipsis, FilePlus2, FolderOpen, Pencil, Trash2 } from "lucide-react"
import { openable } from "../../files.ts"
import type { Saved } from "../../music/library.ts"
import { maxName } from "../../music/project.ts"
import { audible, instruments, trackIds } from "../../music/session.ts"
import { kindOf } from "../../music/title.ts"
import { useKeys } from "../browser/keys.ts"
import { plain } from "../browser/plain.ts"
import { SearchField } from "../browser/SearchField.tsx"
import { Button, Dialog, IconButton, Menu, MenuItem, Popover } from "../controls.tsx"
import { examples } from "../start/beginnings.ts"
import { singlePress } from "../start/press.ts"
import { Sketch } from "../start/Sketch.tsx"
import {
  ago,
  describe,
  duplicate,
  openSong,
  putAside,
  putBack,
  rename,
  saveCopy,
  throwAway,
  useSongs,
} from "../start/songs.ts"
import { Tile } from "../start/Tile.tsx"
import { useApp, useLayout, useStore } from "../workspace.ts"
import "./library.css"

// With more songs than one can see at once, one looks for them by name.
const many = 8
// How long a song that was deleted can come back.
const patience = 10_000

type Deleted = { id: string; title: string; open: boolean }

// What a song can be found by, its instruments included.
const known = new WeakMap<Saved, string>()
function words(saved: Saved) {
  let text = known.get(saved)
  if (!text) {
    const { song } = saved
    const played = trackIds(song).filter((id) => audible(song, id))
    const sounds = played.map((id) => instruments[song.tracks[id].instrument])
    text = " " + plain([saved.title, kindOf(song), song.bpm, ...sounds].join(" "))
    known.set(saved, text)
  }
  return text
}
function search(songs: Saved[], text: string) {
  const wanted = plain(text)
  if (!wanted) return songs
  return songs.filter((saved) => wanted.split(" ").every((word) => words(saved).includes(" " + word)))
}

export default function Library() {
  const { studio: s, ui } = useApp()
  const { open, isNew } = useStore(s, (s) => ({ open: s.project.id, isNew: s.isNew }))
  const { songs, failed } = useSongs()
  const [text, setText] = useState("")
  // What can still come back.
  const [deleted, setDeleted] = useState<Deleted[]>([])
  const bin = useRef(deleted)
  const field = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const undo = useRef<HTMLParagraphElement>(null)
  const file = useRef<HTMLInputElement>(null)

  const shown = useMemo(() => search(songs ?? [], text), [songs, text])
  // As many as one can see at once, the others while nobody waits for them.
  const later = useDeferredValue(shown.length, 0)
  const searching = (songs?.length ?? 0) > many || !!text
  // As high as it was with the most songs: nothing moves while they are deleted.
  const [most, setMost] = useState(0)
  if (songs && songs.length > most) setMost(songs.length)
  const nothing = text
    ? ["No song matches.", "Try a style, a key or an instrument."]
    : failed
      ? ["This browser does not keep songs.", "Save a copy of yours before you leave the page."]
      : ["No songs yet.", "Whatever you begin is kept here, without saving."]

  const buttons = () => [...(list.current?.querySelectorAll<HTMLElement>(".library-open") ?? [])]
  // The song that has the focus until somebody presses something: when one
  // comes, the open one, or the first of the list.
  const next = useRef<string | undefined>(open)
  const untouched = useRef(true)
  function touch() {
    next.current = undefined
    untouched.current = false
  }
  useEffect(() => {
    const all = buttons()
    const row = all.find((row) => row.dataset.id === next.current) ?? (untouched.current && all[0])
    if (row) row.focus()
    else if (!all.length && deleted.length) undo.current?.querySelector("button")!.focus()
  })
  const fill = useCallback((songs: Deleted[]) => {
    bin.current = songs
    setDeleted(songs)
  }, [])
  const empty = useCallback(() => {
    const ids = bin.current.map(({ id }) => id)
    if (!ids.length) return
    fill([])
    throwAway(ids).catch((e: Error) => s.error(e.message))
  }, [s, fill])
  useEffect(() => {
    if (!deleted.length) return
    const timer = setTimeout(empty, patience)
    return () => clearTimeout(timer)
  }, [deleted, empty])
  // The time is also up when the library closes, or the page.
  useEffect(() => {
    window.addEventListener("pagehide", empty)
    return () => {
      window.removeEventListener("pagehide", empty)
      empty()
    }
  }, [empty])

  const show = useCallback(
    (id: string) => {
      void openSong(s, ui, id)
      ui.close()
    },
    [s, ui],
  )
  const remove = useCallback(
    (saved: Saved) => {
      const { id, title } = saved
      const open = id === s.project.id
      const all = buttons()
      const at = all.findIndex((row) => row.dataset.id === id)
      next.current = (all[at + 1] ?? all[at - 1])?.dataset.id
      if (open) {
        s.newSession()
        ui.set({ begun: false })
      }
      putAside(id)
      fill([...bin.current, { id, title, open }])
    },
    [s, ui, fill],
  )
  function bringBack() {
    const back = bin.current
    next.current = back.at(-1)!.id
    fill([])
    putBack(back.map(({ id }) => id))
    const last = back.find(({ open }) => open)
    if (last) void openSong(s, ui, last.id)
  }
  useKeys((e) => {
    if (e.altKey) return
    touch()
    const command = e.metaKey || e.ctrlKey
    const typing = e.target === field.current
    const all = buttons()
    const row = (e.target as Element).closest("li")?.querySelector<HTMLElement>(".library-open")
    const at = row ? all.indexOf(row) : -1
    if (command && e.key.toLowerCase() === "z" && !typing) {
      if (deleted.length) bringBack()
    } else if (command) return
    else if (e.key === "ArrowDown") all[Math.min(at + 1, all.length - 1)]?.focus()
    else if (e.key === "ArrowUp" && at === 0 && searching) field.current!.focus()
    else if (e.key === "ArrowUp" && at >= 0) all[Math.max(at - 1, 0)].focus()
    else if (e.key === "Home" && !typing) all[0]?.focus()
    else if (e.key === "End" && !typing) all.at(-1)?.focus()
    // With a search one goes back to correct it.
    else if (e.key === "Backspace" && text && !typing) {
      field.current!.focus()
      setText(text.slice(0, -1))
    } else if (/^(Delete|Backspace)$/.test(e.key) && at >= 0) {
      if (!e.repeat) remove(shown[at])
    } else if (e.key === "Escape" && text) setText("")
    else if (e.key === "Enter" && typing && shown[0] && text) show(shown[0].id)
    else if (!typing && /^[\p{L}\p{N}]$/u.test(e.key)) {
      field.current?.focus()
      if (searching) setText(text + e.key)
    } else return
    e.preventDefault()
  })

  return (
    <Dialog
      title="Songs"
      close={ui.close}
      className="library"
      footer={
        <>
          {deleted.length ? (
            <p ref={undo} role="status">
              <span className="cut">
                {deleted.length > 1 ? deleted.length + " songs" : `“${deleted[0].title}”`}
              </span>{" "}
              deleted
              <Button keys="Mod+Z" onClick={bringBack}>
                Undo
              </Button>
            </p>
          ) : (
            <p className="hint">
              {!failed && "Songs stay in this browser. Save a copy to keep one elsewhere."}
            </p>
          )}
          <Button icon={FolderOpen} onClick={() => file.current?.click()}>
            Open a file
          </Button>
          <Button
            icon={FilePlus2}
            onClick={(e) => {
              singlePress(e)
              ui.set({ begun: false })
              s.newSong()
              ui.close()
            }}
          >
            New song
          </Button>
        </>
      }
    >
      <div
        className="library-page"
        style={{ "--rows": songs ? most : many } as CSSProperties}
        onPointerDown={touch}
      >
        {searching && (
          <div className="library-search">
            <SearchField
              field={field}
              label="Search songs"
              placeholder="Name, style, key or instrument"
              enterKeyHint="go"
              value={text}
              change={setText}
            />
          </div>
        )}
        {shown.length ? (
          <ul ref={list} className="library-songs" aria-label="Your songs">
            {shown.slice(0, Math.max(12, later)).map((saved) => (
              <Row key={saved.id} saved={saved} current={saved.id === open} show={show} remove={remove} />
            ))}
          </ul>
        ) : (
          <div className="library-songs none">
            {songs && (
              <p>
                {nothing[0]}
                <span>{nothing[1]}</span>
              </p>
            )}
            {failed && !isNew && (
              <Button icon={Download} onClick={() => void s.export("project")}>
                Save a copy
              </Button>
            )}
          </div>
        )}
        <section className="library-examples" aria-label="Examples">
          <h3>Examples</h3>
          <ul>
            {examples.map(({ name, detail, preview }) => (
              <Tile
                key={name}
                song={preview}
                title={name}
                detail={detail}
                play={() => {
                  s.example(name)
                  ui.close()
                }}
              />
            ))}
          </ul>
        </section>
      </div>
      <input
        ref={file}
        type="file"
        className="unseen"
        tabIndex={-1}
        aria-label="Open a song file"
        accept={openable}
        onChange={(e) => {
          const chosen = e.target.files?.[0]
          if (!chosen) return
          void s.openFile(chosen)
          ui.close()
        }}
      />
    </Dialog>
  )
}

const Row = memo(function Row({
  saved,
  current,
  show,
  remove,
}: {
  saved: Saved
  current: boolean
  show: (id: string) => void
  remove: (saved: Saved) => void
}) {
  const { studio: s } = useApp()
  const narrow = useLayout() === "narrow"
  const { title } = saved
  const [renaming, setRenaming] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  // A mouse on the name may be about to press twice, to change it.
  const waiting = useRef(0)
  useEffect(() => () => clearTimeout(waiting.current), [])
  function open(e: MouseEvent) {
    singlePress(e)
    show(saved.id)
  }
  const actions = [
    { icon: Pencil, label: "Rename", of: "Rename ", run: () => setRenaming(true) },
    { icon: Copy, label: "Duplicate", of: "Duplicate ", run: () => duplicate(s, saved) },
    { icon: Download, label: "Save a copy", of: "Save a copy of ", run: () => void saveCopy(s, saved) },
    { icon: Trash2, label: "Delete", of: "Delete ", keys: "Del", run: () => remove(saved) },
  ]
  return (
    <li>
      <button
        ref={button}
        type="button"
        className="library-open"
        data-id={saved.id}
        data-tip={title.length > 48 ? title : undefined}
        aria-current={current || undefined}
        onClick={(e) => {
          clearTimeout(waiting.current)
          const { pointerType } = e.nativeEvent as PointerEvent
          if (!e.detail || pointerType === "touch" || !onName(e)) open(e)
          else if (e.detail === 1) waiting.current = window.setTimeout(open, 250, e)
        }}
        onDoubleClick={(e) => onName(e) && setRenaming(true)}
      >
        <Sketch song={saved.song} />
        <span>
          <b className="cut">{title}</b>
          <small className="cut">{describe(saved)}</small>
        </span>
        <time dateTime={new Date(saved.changed).toISOString()}>
          {current ? "Open now" : ago(saved.changed)}
        </time>
      </button>
      {renaming && (
        <input
          className="field library-name"
          aria-label={"New name for " + title}
          defaultValue={title}
          maxLength={maxName}
          spellCheck="false"
          autoComplete="off"
          autoFocus
          onFocus={(e) => e.currentTarget.select()}
          onBlur={(e) => {
            setRenaming(false)
            rename(s, saved, e.currentTarget.value)
          }}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key !== "Enter" && e.key !== "Escape") return
            e.preventDefault()
            if (e.key === "Escape") e.currentTarget.value = title
            button.current!.focus()
          }}
        />
      )}
      {narrow ? (
        <Popover
          menu
          side="bottom-end"
          label={title + " options"}
          button={(props) => <IconButton icon={Ellipsis} label={title + " options"} {...props} />}
        >
          {(close) => (
            <Menu label={title + " options"}>
              {actions.map(({ icon, label, run }) => (
                <MenuItem
                  key={label}
                  icon={icon}
                  danger={label === "Delete"}
                  onClick={() => {
                    close()
                    run()
                  }}
                >
                  {label}
                </MenuItem>
              ))}
            </Menu>
          )}
        </Popover>
      ) : (
        actions.map(({ icon, of, keys, run }) => (
          <IconButton key={of} icon={icon} label={of + title} keys={keys} onClick={run} />
        ))
      )}
    </li>
  )
})
const onName = (e: MouseEvent) => !!(e.target as Element).closest("b")
