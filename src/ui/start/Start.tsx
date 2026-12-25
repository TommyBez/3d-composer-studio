import {
  Fragment,
  memo,
  useDeferredValue,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react"
import { ArrowRight, AudioLines, FolderOpen } from "lucide-react"
import { openable } from "../../files.ts"
import type { Saved } from "../../music/library.ts"
import type { Style } from "../../music/session.ts"
import { SearchField } from "../browser/SearchField.tsx"
import { Button } from "../controls.tsx"
import { findStyles } from "../dialogs/song-sheet.ts"
import { bandNames } from "../instruments.ts"
import { CommandBar } from "../shell/CommandBar.tsx"
import { useApp, useLayout, useStore } from "../workspace.ts"
import { bands, examples, favourites, requests, type Band } from "./beginnings.ts"
import { singlePress } from "./press.ts"
import { ago, describe, openSong, useSongs } from "./songs.ts"
import { Tile } from "./Tile.tsx"
import "./start.css"

// The first thing anybody sees: one question, and a few ways to answer it.
export const Start = memo(function Start() {
  const { studio: s } = useApp()
  const { working } = useStore(s, (s) => ({ working: !!s.working }))
  const narrow = useLayout() === "narrow"
  const { songs } = useSongs()
  const latest = songs?.slice(0, 3) ?? []
  // Whoever has a song on the way looks for that one first.
  const shelves = [<Songs key="songs" latest={latest} />, <Styles key="styles" />]
  if (!latest.length) shelves.reverse()
  return (
    <div className="start">
      <div className={"start-page" + (songs ? " ready" : "")}>
        <div className="start-ask">
          <h1>What do you want to hear?</h1>
          <CommandBar large />
          <ul className="start-requests" aria-label="Requests to try">
            {requests.map((request) => (
              <li key={request}>
                <button disabled={working} onClick={() => s.submit(request)}>
                  “{request}”
                </button>
              </li>
            ))}
          </ul>
        </div>
        <div className="start-below">
          {narrow && <Others />}
          {shelves}
          {!narrow && <Others />}
        </div>
      </div>
    </div>
  )
})

function Shelf({ title, count, more, children }: ShelfProps) {
  return (
    <section className="start-shelf" aria-label={title} style={{ "--count": count } as CSSProperties}>
      <header>
        <h2>{title}</h2>
        {more}
      </header>
      {children}
    </section>
  )
}
type ShelfProps = { title: string; count: number; more?: ReactNode; children: ReactNode }

// One press, and a band plays. Behind the first eight there are all the others.
function Styles() {
  const { studio: s } = useApp()
  const [all, setAll] = useState(false)
  const [query, setQuery] = useState("")
  const field = useRef<HTMLInputElement>(null)
  const found = useMemo(
    () => (all ? findStyles(query).filter(({ group }) => group !== "No style") : []),
    [all, query],
  )
  // The families one can see at once, the others while nobody waits for them.
  const later = useDeferredValue(found.length)
  // "Blues" is a family too, and Swing the first of it.
  function beginFound() {
    const names = found.flatMap(({ styles }) => styles.map(({ style }) => style))
    const written = query.trim().toLowerCase()
    const best = names.find((name) => name.toLowerCase().startsWith(written)) ?? names[0]
    if (written && best) begin(bands[best]!)
  }
  function begin({ style, bpm, progression, join }: Band) {
    s.begin(join(s.song))
    const changes = progression.filter((chord, i) => chord !== progression[i - 1])
    s.notify(style + " · " + bpm + " BPM", changes.join(" · "))
    void s.play()
  }
  const tile = (style: Style, by?: string) => {
    const band = bands[style]!
    return (
      <Tile
        key={style}
        groove
        song={band.preview}
        title={style}
        detail={by ?? band.bpm + " BPM"}
        tip={bandNames(style)}
        play={() => begin(band)}
      />
    )
  }
  return (
    <div className={"start-styles" + (all ? " all" : "")}>
      <Shelf
        title="Start with a style"
        count={favourites.length}
        more={
          <>
            {all && (
              <SearchField
                field={field}
                label="Find a style"
                placeholder="Style, sound or tempo"
                enterKeyHint="go"
                value={query}
                change={(text) => {
                  setQuery(text)
                  // What is found begins under the field, however far one has scrolled.
                  const list = field.current!.closest("header")!.nextElementSibling!
                  list.scrollIntoView({ block: "nearest" })
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") beginFound()
                  if (e.key === "Escape") setQuery("")
                }}
              />
            )}
            <Button
              kind="plain"
              onClick={(e) => {
                singlePress(e)
                setAll(!all)
                setQuery("")
              }}
            >
              {all ? "Fewer styles" : "All styles"}
            </Button>
          </>
        }
      >
        {!all ? (
          <ul>{favourites.map((style) => tile(style))}</ul>
        ) : found.length ? (
          found.slice(0, Math.max(2, later)).map(({ group, styles }) => (
            <Fragment key={group}>
              <h3>{group}</h3>
              <ul aria-label={group}>{styles.map(({ style, by }) => tile(style, by))}</ul>
            </Fragment>
          ))
        ) : (
          <p>Nothing by that name. Try a family like jazz, an instrument or a tempo.</p>
        )}
      </Shelf>
    </div>
  )
}

function Songs({ latest }: { latest: Saved[] }) {
  const { studio: s, ui } = useApp()
  return (
    <div className="start-songs">
      {latest.length > 0 && (
        <Shelf
          title="Your songs"
          count={latest.length}
          more={
            <Button kind="plain" onClick={() => ui.open("library")}>
              All songs
            </Button>
          }
        >
          <ul>
            {latest.map((saved) => (
              <Tile
                key={saved.id}
                song={saved.song}
                title={saved.title}
                detail={ago(saved.changed)}
                tip={saved.title + " · " + describe(saved)}
                play={() => void openSong(s, ui, saved.id)}
              />
            ))}
          </ul>
        </Shelf>
      )}
      <Shelf title="Examples" count={examples.length}>
        <ul>
          {examples.map(({ name, detail, preview }) => (
            <Tile key={name} song={preview} title={name} detail={detail} play={() => s.example(name)} />
          ))}
        </ul>
      </Shelf>
    </div>
  )
}

function Others() {
  const { studio: s, ui } = useApp()
  const { opening } = useStore(s, (s) => ({ opening: s.recorder.opening }))
  const file = useRef<HTMLInputElement>(null)
  return (
    <div className="start-others">
      <Button
        kind="plain"
        icon={AudioLines}
        keys="H"
        tip="Sing or hum, and it becomes notes"
        disabled={opening}
        onClick={() => void s.recorder.begin("lead")}
      >
        Hum a melody
      </Button>
      <Button kind="plain" icon={FolderOpen} onClick={() => file.current?.click()}>
        Open a file
      </Button>
      <Button
        kind="plain"
        className="start-empty"
        onClick={(e) => {
          singlePress(e)
          ui.set({ begun: true })
        }}
      >
        Empty studio
        <ArrowRight size={15} />
      </Button>
      <input
        ref={file}
        type="file"
        className="unseen"
        tabIndex={-1}
        aria-label="Open a song file"
        accept={openable}
        onChange={(e) => {
          const chosen = e.target.files?.[0]
          e.target.value = ""
          if (chosen) void s.openFile(chosen)
        }}
      />
    </div>
  )
}
