import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react"
import { Plus } from "lucide-react"
import { isFree, maxTracks, roles, trackIds } from "../../../music/session.ts"
import { Button } from "../../controls.tsx"
import { shownTrack, useApp, useLayout, useStore } from "../../workspace.ts"
import { DockTools } from "../DockTools.tsx"
import { Awaken } from "./Awaken.tsx"
import { deskKeys, useAtOnce, useMeasured } from "./desk.ts"
import { MasterStrip } from "./MasterStrip.tsx"
import { Strip } from "./Strip.tsx"
import { StripMeters } from "./StripMeters.tsx"
import "./mixer.css"

export default memo(function Mixer() {
  return useAtOnce() && <Console />
})

// The console: a strip for each track, side by side, and the master.
function Console() {
  const { studio: s, ui } = useApp()
  const { tracks, locked, full } = useStore(s, (s) => ({
    tracks: s.tracks,
    locked: s.locked,
    // At the limit, an instrument can still take a first track nobody has used.
    full:
      trackIds(s.song).length >= maxTracks && !roles.some((role) => role !== "vocal" && isFree(s.song, role)),
  }))
  useMeasured()
  const root = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  // Tone and dynamics have their place only on a tall desk. Until then their
  // knobs, up to 160 of them, do not exist.
  const [tall, setTall] = useState(false)
  useLayoutEffect(() => {
    const element = root.current!
    const measure = () => setTall(element.clientHeight >= 380)
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    measure()
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const element = scroller.current!
    // Not passive, because the page must not move as well.
    function wheel(e: WheelEvent) {
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.deltaX || element.scrollWidth <= element.clientWidth)
        return
      e.preventDefault()
      element.scrollLeft += e.deltaY
    }
    element.addEventListener("wheel", wheel, { passive: false })
    return () => element.removeEventListener("wheel", wheel)
  }, [])
  useFollowed(scroller)
  const layout = useLayout()
  const keys = useMemo(() => deskKeys(s), [s])
  return (
    <>
      {layout !== "narrow" && (
        <DockTools>
          <Awaken />
        </DockTools>
      )}
      <div ref={root} className="mixer" onKeyDown={keys}>
        <div
          ref={scroller}
          className="console"
          style={{ "--strips": tracks.length + 1 } as CSSProperties}
          onKeyDown={walk}
        >
          {tracks.map((id) => (
            <Strip key={id} id={id} tall={tall} />
          ))}
          <StripMeters tracks={tracks} />
          {tracks.length ? (
            <button
              type="button"
              className="strip-add"
              data-tip={full ? `A song can have up to ${maxTracks} tracks` : undefined}
              disabled={full || locked}
              onClick={() => ui.open("browser")}
            >
              <Plus size={16} />
              Add instrument
            </button>
          ) : (
            <div className="mixer-empty">
              <h2>Every instrument gets its channel here</h2>
              <p>Volume, place in the room, tone and dynamics, side by side.</p>
              <Button icon={Plus} disabled={locked} onClick={() => ui.open("browser")}>
                Add instrument
              </Button>
            </div>
          )}
        </div>
        <MasterStrip />
      </div>
    </>
  )
}

// The arrows go from the name of a strip to the next one.
function walk(e: KeyboardEvent<HTMLElement>) {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key]
  const names = [...e.currentTarget.querySelectorAll<HTMLElement>(".strip-name")]
  const at = names.indexOf(e.target as HTMLElement)
  if (!step || at < 0) return
  e.preventDefault()
  names[at + step]?.focus()
  names[at + step]?.click()
}

// The strip of a track that is selected elsewhere comes into view.
function useFollowed(scroller: { current: HTMLDivElement | null }) {
  const { studio: s } = useApp()
  const { shown } = useStore(s, (s) => ({ shown: s.tracks.length ? shownTrack(s.song, s.selected) : "" }))
  useEffect(() => {
    const strip = document.getElementById("strip-" + shown)
    const view = scroller.current!
    // A strip that is being used must not move under the pointer.
    if (!strip || strip.matches(":active, :focus-within")) return
    const [from, to] = [strip.offsetLeft, strip.offsetLeft + strip.offsetWidth]
    if (from < view.scrollLeft) view.scrollLeft = from
    else if (to > view.scrollLeft + view.clientWidth) view.scrollLeft = to - view.clientWidth
  }, [scroller, shown])
}
