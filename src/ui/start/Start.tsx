import { memo, useRef, type CSSProperties, type ReactNode } from "react"
import { ArrowRight, AudioLines, FolderOpen } from "lucide-react"
import { openable } from "../../files.ts"
import type { Saved } from "../../music/library.ts"
import { Button } from "../controls.tsx"
import { bandNames } from "../instruments.ts"
import { CommandBar } from "../shell/CommandBar.tsx"
import { useApp, useLayout, useStore } from "../workspace.ts"
import { bands, examples, requests } from "./beginnings.ts"
import { singlePress } from "./press.ts"
import { ago, describe, keyOf, openSong, titleOf, useSongs } from "./songs.ts"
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

function Shelf({ title, more, children }: { title: string; more?: ReactNode; children: ReactNode[] }) {
  return (
    <section
      className="start-shelf"
      aria-label={title}
      style={{ "--count": children.length } as CSSProperties}
    >
      <header>
        <h2>{title}</h2>
        {more}
      </header>
      <ul>{children}</ul>
    </section>
  )
}

// One press, and a band plays.
function Styles() {
  const { studio: s, ui } = useApp()
  function begin({ style, bpm, progression, join }: (typeof bands)[number]) {
    s.commit({ ...s.project, song: join(s.song) })
    s.notify(style + " · " + bpm + " BPM", progression.join(" · "))
    void s.play()
  }
  return (
    <div className="start-styles">
      <Shelf
        title="Start with a style"
        more={
          <Button kind="plain" onClick={() => ui.open("song")}>
            All styles
          </Button>
        }
      >
        {bands.map((band) => (
          <Tile
            key={band.style}
            groove
            song={band.preview}
            title={band.style}
            detail={band.bpm + " BPM"}
            tip={bandNames(band.style)}
            play={() => begin(band)}
          />
        ))}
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
          more={
            <Button kind="plain" onClick={() => ui.open("library")}>
              All songs
            </Button>
          }
        >
          {latest.map((saved) => (
            <Tile
              key={saved.id}
              song={saved.song}
              title={titleOf(saved)}
              detail={ago(saved.changed)}
              tip={titleOf(saved) + " · " + describe(saved)}
              play={() => void openSong(s, ui, saved.id)}
            />
          ))}
        </Shelf>
      )}
      <Shelf title="Examples">
        {examples.map(({ name, preview }) => (
          <Tile
            key={name}
            song={preview}
            title={name}
            detail={preview().bpm + " BPM · " + keyOf(preview())}
            play={() => s.example(name)}
          />
        ))}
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
