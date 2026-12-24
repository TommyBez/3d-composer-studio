import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react"
import { Plus, ZoomIn, ZoomOut } from "lucide-react"
import { isFree, maxTracks, roles, trackIds, type TrackId } from "../../music/session.ts"
import { clamp, mod } from "../../music/theory.ts"
import { Button, IconButton } from "../controls.tsx"
import { Runner, useFrames } from "../frames.ts"
import { trackColor } from "../instruments.ts"
import { LevelBars } from "../LevelBars.tsx"
import { drag } from "../pointer.ts"
import { useMeters } from "../shell/meters.ts"
import { useApp, useLayout, useStore } from "../workspace.ts"
import { ChordLane } from "./ChordLane.tsx"
import type { Span } from "./clip.ts"
import { Cycle, CycleArea } from "./Cycle.tsx"
import { TrackRow } from "./TrackRow.tsx"
import "./arranger.css"

const closest = 1200
const heads = { narrow: 148, medium: 224, wide: 236 }

export const Arranger = memo(function Arranger() {
  const { studio: s, ui } = useApp()
  const { tracks, bars, playing, locked, full } = useStore(s, (s) => ({
    tracks: s.tracks,
    bars: s.song.progression.length,
    playing: s.playing,
    locked: s.locked,
    // At the limit, an instrument can still take a first track nobody has used.
    full:
      trackIds(s.song).length >= maxTracks && !roles.some((role) => role !== "vocal" && isFree(s.song, role)),
  }))
  const { zoom } = useStore(ui, ({ zoom }) => ({ zoom }))
  const layout = useLayout()
  const scroller = useRef<HTMLDivElement>(null)
  const marker = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState(0)
  const { project } = useStore(s, (s) => ({ project: s.project.id }))
  const [left, setLeft] = useState(0)
  useMeters(playing)

  const head = heads[layout]
  // Room for the button that adds a bar, at the end of the song.
  const tail = 34
  const lanes = Math.max(0, room - head)
  // From as far as one can go, all the song is on the page. A long one is shown
  // from closer, until somebody asks.
  const farthest = Math.max(4, (lanes - tail) / bars)
  const usual = Math.max(layout === "narrow" ? 56 : 40, farthest)
  const bar = zoom ? Math.max(farthest, zoom) : usual
  const span: Span = { bar, left, width: Math.min(lanes, bars * bar) }

  useLayoutEffect(() => {
    const element = scroller.current!
    const observer = new ResizeObserver(() => setRoom(element.clientWidth))
    observer.observe(element)
    setRoom(element.clientWidth)
    return () => observer.disconnect()
  }, [])
  // Where one was before looking at something else, unless the song is another.
  const measured = room > 0
  useLayoutEffect(() => {
    if (!measured) return
    if (ui.place.project !== project) ui.place = { project, left: 0, top: 0 }
    scroller.current!.scrollTo(ui.place)
  }, [measured, project, ui])
  // Zooming keeps the same music under the pointer, or in the middle.
  const anchor = useRef<{ bars: number; x: number }>(undefined)
  function zoomBy(factor: number, x = lanes / 2) {
    const next = clamp(bar * factor, farthest, closest)
    anchor.current = { bars: ((scroller.current?.scrollLeft ?? 0) + x) / bar, x }
    ui.set({ zoom: Math.abs(next / usual - 1) < 0.02 ? 0 : next })
  }
  useLayoutEffect(() => {
    if (!anchor.current) return
    scroller.current!.scrollLeft = anchor.current.bars * bar - anchor.current.x
    anchor.current = undefined
  }, [bar])
  const zooming = useRef(zoomBy)
  useEffect(() => {
    zooming.current = zoomBy
  })
  useEffect(() => {
    const element = scroller.current!
    // Not passive: the browser would zoom the page as well.
    function wheel(e: WheelEvent) {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      const x = e.clientX - element.getBoundingClientRect().left - head
      zooming.current(Math.exp(-e.deltaY / 220), Math.max(0, x))
    }
    element.addEventListener("wheel", wheel, { passive: false })
    return () => element.removeEventListener("wheel", wheel)
  }, [head])

  // The new track comes into view when somebody adds it.
  const { selected } = useStore(s, ({ selected }) => ({ selected }))
  const count = useRef(tracks.length)
  useEffect(() => {
    if (tracks.length > count.current && selected)
      document.getElementById("track-" + selected)?.scrollIntoView({ block: "nearest" })
    count.current = tracks.length
  }, [tracks, selected])

  return (
    <section
      className="tile arranger"
      aria-label="Arrangement"
      style={{ "--bar": bar + "px", "--heads": head + "px", "--lanes": bars * bar + "px" } as CSSProperties}
    >
      <div
        ref={scroller}
        className="arranger-scroll"
        onScroll={({ currentTarget: { scrollLeft: left, scrollTop: top } }) => {
          setLeft(left)
          ui.place = { project, left, top }
        }}
      >
        <div className="arranger-page">
          <div className="arranger-top">
            <div className="corner">
              <Button
                icon={Plus}
                className="add-instrument"
                disabled={full || locked}
                tip={full ? `A song can have up to ${maxTracks} tracks` : undefined}
                onClick={() => ui.open("browser")}
              >
                {layout === "narrow" ? "Add" : "Add instrument"}
              </Button>
              <span className="zoom">
                <IconButton
                  icon={ZoomOut}
                  size={14}
                  className="small"
                  label="Zoom out"
                  disabled={bar <= farthest * 1.02}
                  onClick={() => zoomBy(1 / 1.6)}
                />
                <IconButton
                  icon={ZoomIn}
                  size={14}
                  className="small"
                  label="Zoom in"
                  disabled={bar >= closest}
                  onClick={() => zoomBy(1.6)}
                />
              </span>
            </div>
            <Ruler bars={bars} bar={bar} />
            <ChordLane span={span} />
            <div ref={marker} className="playhead marker" aria-hidden="true" />
          </div>
          {tracks.map((id) => (
            <TrackRow key={id} id={id} {...span} bars={bars} />
          ))}
          {!tracks.length && <Empty />}
          <CycleArea bar={bar} />
          <Levels tracks={tracks} />
          <Playhead bar={bar} {...{ scroller, marker, lanes }} scrolls={bars * bar + tail > lanes + 1} />
        </div>
      </div>
    </section>
  )
})

function Empty() {
  const { ui } = useApp()
  return (
    <div className="arranger-empty">
      <h2>The studio is ready</h2>
      <p>Choose an instrument, or describe the music you hear in your head.</p>
      <div>
        <Button kind="primary" icon={Plus} onClick={() => ui.open("browser")}>
          Choose an instrument
        </Button>
        <Button onClick={() => document.querySelector<HTMLElement>("#request")?.focus()}>Describe it</Button>
      </div>
    </div>
  )
}

function Ruler({ bars, bar }: { bars: number; bar: number }) {
  const { studio: s } = useApp()
  const { at, playing, locked } = useStore(s, (s) => ({
    at: s.playing ? 0 : s.engine.position,
    playing: s.playing,
    locked: s.locked,
  }))
  const ruler = useRef<HTMLDivElement>(null)
  // It also tells the bar to those who listen to the page.
  useFrames(() => {
    const now = String(Math.floor((playing ? s.engine.audiblePosition : at) / 4) + 1)
    if (ruler.current!.getAttribute("aria-valuenow") === now) return
    ruler.current!.setAttribute("aria-valuenow", now)
    ruler.current!.setAttribute("aria-valuetext", "Bar " + now)
  }, playing)
  // Bars that have no room for their number are left without one.
  const every = [1, 2, 4, 8, 16].find((n) => n * bar >= 34) ?? 32
  const total = bars * 4
  function seek(beat: number) {
    // The closer one looks, the finer the grid.
    const grid = bar > 480 ? 4 : bar > 110 ? 1 : 0.5
    s.engine.seek(clamp(Math.floor(beat * grid + 0.25) / grid, 0, total - 0.25))
  }
  return (
    <div className="ruler-lane">
      <div
        ref={ruler}
        className="ruler"
        style={{ "--every": every, "--tick": (bar < 14 ? every : 1) * bar + "px" } as CSSProperties}
        role="slider"
        tabIndex={0}
        aria-label="Position"
        aria-valuemin={1}
        aria-valuemax={bars}
        aria-disabled={locked}
        onKeyDown={(e) => {
          const step = { ArrowRight: 4, ArrowUp: 4, ArrowLeft: -4, ArrowDown: -4 }[e.key]
          if (!step || locked) return
          e.preventDefault()
          const now = Math.round(s.engine.audiblePosition / 4) * 4
          s.engine.seek(mod(now + step, total))
        }}
        onPointerDown={(e) => {
          if (e.button || locked) return
          const start =
            e.nativeEvent.offsetX + (e.target as HTMLElement).offsetLeft * +(e.target !== e.currentTarget)
          const beatAt = (dx: number) => ((start + dx) / bar) * 4
          seek(beatAt(0))
          // While it plays, only the last point is worth hearing.
          drag(e, {
            move: (dx) => !playing && seek(beatAt(dx)),
            end: (last, cancelled) => {
              if (playing && !cancelled && Math.abs(last.clientX - e.clientX) > 3)
                seek(beatAt(last.clientX - e.clientX))
            },
          })
        }}
      >
        {Array.from({ length: Math.ceil(bars / every) }, (_, i) => (
          <span key={i} className={"digits" + ((i * every) % 4 ? "" : " strong")}>
            {i * every + 1}
          </span>
        ))}
      </div>
      <Cycle bars={bars} bar={bar} seek={seek} />
    </div>
  )
}

// At the edge of the heads, over all of them.
const Levels = memo(function Levels({ tracks }: { tracks: readonly TrackId[] }) {
  const { studio: s } = useApp()
  const { playing } = useStore(s, (s) => ({ playing: s.playing }))
  // All rows are as high as the first.
  const [row, setRow] = useState(0)
  const first = tracks[0]
  useLayoutEffect(() => {
    const element = document.getElementById("track-" + first)
    if (!element) return
    const read = () => setRow(element.offsetHeight)
    const observer = new ResizeObserver(read)
    observer.observe(element)
    read()
    return () => observer.disconnect()
  }, [first])
  const { meters } = s.engine
  const bars = useMemo(
    () =>
      tracks.map((id, i) => ({
        key: id,
        x: 0,
        y: i * row + 6,
        color: trackColor(id),
        read: () => meters.tracks.get(id)?.peak ?? -Infinity,
      })),
    [tracks, row, meters],
  )
  return (
    <div className="levels">
      <LevelBars bars={bars} width={4} height={tracks.length * row} long={row - 11} active={playing} />
    </div>
  )
})

// The line over the tracks, and with it the marker over the ruler.
function Playhead({
  bar,
  scroller,
  marker,
  lanes,
  scrolls,
}: {
  bar: number
  lanes: number
  // Whether the song is longer than the page.
  scrolls: boolean
  scroller: { current: HTMLDivElement | null }
  marker: { current: HTMLDivElement | null }
}) {
  const { studio: s, ui } = useApp()
  const { at, playing, lap, bpm } = useStore(s, (s) => ({
    at: s.playing ? 0 : s.engine.position,
    playing: s.playing,
    lap: s.engine.lap,
    bpm: s.song.bpm,
  }))
  const line = useRef<HTMLDivElement>(null)
  const runners = useRef<Runner[]>(undefined)
  // Whoever scrolls away from the music stays there until it comes by again.
  const page = useRef({ follow: true, left: 0 })
  useEffect(() => {
    page.current.follow = true
  }, [playing])
  useFrames(() => {
    const x = ((playing ? s.engine.audiblePosition : at) / 4) * bar
    const [from, to] = [lap.from, lap.to].map((beat) => (beat / 4) * bar)
    runners.current ??= [line, marker].map(({ current }) => new Runner(current!))
    for (const runner of runners.current)
      runner.move(((x - from) / bar) * 4, { beats: lap.to - lap.from, bpm, from, to }, playing)
    // The scroller is not asked where it is: with something just moved, the
    // answer costs a layout.
    const { left } = ui.place
    const behind = x < left - 5
    if (marker.current!.hidden !== behind) marker.current!.hidden = behind
    // Turn the page when the music leaves it.
    const view = scroller.current
    if (!playing || !scrolls || !view) return
    const own = page.current
    if (x >= left && x <= left + lanes - 24) own.follow = true
    else if (Math.abs(left - own.left) > 1) own.follow = false
    else if (own.follow) {
      view.scrollLeft = Math.max(0, x - 24)
      own.left = view.scrollLeft
      return
    }
    own.left = left
  }, playing)
  return <div ref={line} className="playhead" aria-hidden="true" />
}

export type RowProps = Span & { id: TrackId; bars: number }
