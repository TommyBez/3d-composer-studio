import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react"
import { restSpans } from "../../../music/bars.ts"
import { entry, type SynthSound } from "../../../music/catalog.ts"
import { audible, isPitched, trackName, type TrackId } from "../../../music/session.ts"
import { clamp, plural } from "../../../music/theory.ts"
import { Runner, useFrames } from "../../frames.ts"
import { trackColor } from "../../instruments.ts"
import { useApp, useStore } from "../../workspace.ts"
import { grids, strokeLength } from "./editing.ts"
import { editorOf, partOf, type Editor } from "./editor.ts"
import { press } from "./gestures.ts"
import { keyPressed } from "./keyboard.ts"
import { Page } from "./page.ts"
import { Ruler } from "./Ruler.tsx"
import { Keyboard, Pieces, usePlaying } from "./Side.tsx"
import { Tools } from "./Tools.tsx"

const closest = 2400
const coarse = matchMedia("(pointer: coarse)")

// The velocities take a fifth of the page, or nothing when it is very low.
const laneOf = (height: number, finger: boolean) =>
  height < 188 ? 0 : clamp(Math.round(height / 5), finger ? 60 : 48, 120)
// So high that the part fits the page, as long as its notes can still be taken.
function usualRow({ notes }: Editor, height: number, finger: boolean) {
  if (finger) return 26
  const pitches = notes.map((n) => n.pitch)
  const span = notes.length ? Math.max(...pitches) - Math.min(...pitches) : 12
  return clamp(Math.floor((height - laneOf(height, finger)) / (span + 4)), 11, 15)
}

// The notes of a track as a drawing that one edits: a canvas for what is many,
// elements for the keys and what follows the pointer or the music.
export const Roll = memo(function Roll({ id }: { id: TrackId }) {
  const { studio: s, hands } = useApp()
  const editor = editorOf(s)
  const [page] = useState(() => new Page(editor))
  const { name, part, progression, instrument, octave, rests, heard, locked } = useStore(s, (s) => ({
    name: trackName(id, s.song),
    part: partOf(s, id),
    progression: s.song.progression,
    rests: s.song.tracks[id]?.rests,
    instrument: s.song.tracks[id]?.instrument,
    octave: s.song.tracks[id]?.octave ?? 0,
    heard: !!s.song.tracks[id] && audible(s.song, id),
    locked: s.locked,
  }))
  const { section, cycling } = useStore(s, ({ engine }) => ({
    section: engine.section,
    cycling: engine.cycling,
  }))
  const { taking } = useStore(hands, (hands) => ({ taking: hands.writing && hands.track === id }))
  const set = useStore(editor, ({ grid, zoom, row, allPieces }) => ({ grid, zoom, row, allPieces }))
  if (editor.id !== id || editor.part !== part) editor.follow(id)
  const pitched = isPitched(id)
  const per = grids[set.grid]
  const beats = progression.length * 4
  const finger = coarse.matches

  // The same rows keep their identity, whatever the notes in them.
  const list = editor.rows
  const names = list.join()
  const rows = useMemo(() => list, [names])
  const [size, setSize] = useState({ width: 0, height: 0, row: 12 })
  const usual = laneOf(size.height, finger)
  const row = pitched
    ? set.row || size.row
    : clamp(Math.floor((size.height - usual) / rows.length), finger ? 36 : 18, finger ? 60 : 56)
  // A few pieces leave their room to the velocities, which are right below them.
  const rest = pitched ? 0 : size.height - rows.length * row
  const lane = rest < 48 ? usual : Math.min(rest, 320)
  const height = Math.max(0, size.height - Math.max(lane, rest))

  // The whole loop, unless its bars would be too small to write in. The cells of
  // a kit are what one presses.
  const fit = size.width / progression.length
  const least = Math.max(finger ? 200 : 88, pitched ? 0 : per * (finger ? 104 : 33))
  const bar = clamp(set.zoom || Math.max(fit, least), fit, closest)
  const range = pitched ? entry(instrument as SynthSound).range : undefined
  const [low, high] = range ?? [0, 0]
  const written = useMemo(
    () => (range ? ([low - octave * 12, high - octave * 12] as const) : undefined),
    [!!range, low, high, octave],
  )

  // Zooming keeps the same music under the pointer, or in the middle.
  const anchor = useRef<{ beat?: number; x?: number; row?: number; y?: number }>(undefined)
  const zoomBy = (factor: number, x = size.width / 2) => {
    anchor.current = { beat: (page.view.left + x) / page.view.beat, x }
    // The store may already be ahead of what is on the page.
    editor.set({ zoom: clamp(clamp(editor.zoom || bar, fit, closest) * factor, fit, closest) })
  }
  const stretchRows = (factor: number, y = height / 2) => {
    anchor.current = { row: (page.view.top + y) / page.view.row, y }
    editor.set({ row: clamp((editor.row || row) * factor, 7, 32) })
  }
  const latest = useRef({ zoomBy, stretchRows })
  const zoom = useCallback((factor: number) => latest.current.zoomBy(factor), [])

  const refs = useMemo(() => {
    const element = <T extends keyof Page>(name: T) => {
      return (node: Page[T] | null) => {
        if (node) page[name] = node
      }
    }
    return {
      scroller: element("scroller"),
      ground: element("ground"),
      ink: element("ink"),
      light: element("light"),
      ruler: element("ruler"),
      side: element("side"),
      heads: element("heads"),
      frame: element("frame"),
      caret: element("caret"),
      value: element("value"),
    }
  }, [page])

  useLayoutEffect(() => {
    const { scroller } = page
    const read = () => {
      const { clientWidth: width, clientHeight: height } = scroller
      // The height of the rows is decided once: they must not jump while one writes.
      setSize((last) => {
        if (last.width === width && last.height === height) return last
        return { width, height, row: last.width ? last.row : usualRow(editor, height, finger) }
      })
    }
    const observer = new ResizeObserver(read)
    observer.observe(scroller)
    read()
    return () => observer.disconnect()
  }, [page, editor, finger])

  useLayoutEffect(() => {
    page.look.repeated = { section, cycling }
    page.request(true)
  }, [page, section, cycling])
  // Changes with everything that is drawn below the notes, but for that.
  const color = trackColor(id)
  const paper = useMemo(
    () => ({}),
    [beats, rows, bar, row, size, height, pitched, per, color, heard, progression, rests, written, lane],
  )
  const drawn = useRef<object>(undefined)
  useLayoutEffect(() => {
    latest.current = { zoomBy, stretchRows }
    if (!size.width) return
    const { view, look } = page
    page.finger = finger
    Object.assign(view, { beats, rows, beat: bar / 4, row, width: size.width, height })
    view.stroke = pitched ? undefined : strokeLength(per)
    const silent = rests ? restSpans(s.song, id) : []
    Object.assign(look, { color, heard, progression, per, rests: silent, range: written, lane })
    const to = anchor.current
    anchor.current = undefined
    const kept = editor.tops.get(id)
    if (!drawn.current || kept === undefined) {
      page.scrollTo(editor.left * view.beat, (kept ?? 0) * row)
      if (kept === undefined || page.empty) page.centre()
    } else if (to)
      page.scrollTo(
        to.beat === undefined ? view.left : to.beat * view.beat - to.x!,
        to.row === undefined ? view.top : to.row * view.row - to.y!,
      )
    page.take(taking)
    if (editor.told() && editor.sung()) page.gather(editor.notes)
    page.paint(paper !== drawn.current)
    drawn.current = paper
  })
  useEffect(() => {
    editor.reveal = page.reveal
    return editor.subscribe(() => page.request())
  }, [editor, page])
  useEffect(() => () => page.gesture?.stop(), [page])
  useEffect(() => {
    window.addEventListener("keydown", page.modified)
    window.addEventListener("keyup", page.modified)
    return () => {
      window.removeEventListener("keydown", page.modified)
      window.removeEventListener("keyup", page.modified)
    }
  }, [page])
  useEffect(() => {
    let live = true
    void document.fonts.ready.then(() => live && page.request(true))
    return () => {
      live = false
    }
  }, [page])

  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const { scroller } = page
    const area = root.current!
    // Not passive: the browser would zoom or scroll the whole page as well.
    function wheel(e: WheelEvent) {
      const { left, top } = scroller.getBoundingClientRect()
      const { zoomBy, stretchRows } = latest.current
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault()
        zoomBy(Math.exp(-e.deltaY / 220), Math.max(0, e.clientX - left))
      } else if (e.altKey && pitched) {
        e.preventDefault()
        stretchRows(Math.exp(-e.deltaY / 300), Math.max(0, e.clientY - top))
      } else if (!scroller.contains(e.target as Node)) {
        // The keys and the ruler scroll with the notes.
        e.preventDefault()
        scroller.scrollBy(e.shiftKey ? e.deltaY : e.deltaX, e.shiftKey ? 0 : e.deltaY)
      }
    }
    // One finger moves the notes that are selected and scrolls the page from
    // everywhere else. Two fingers always move and zoom the page.
    let pinch: { size: number; x: number; y: number } | undefined
    function touch(e: TouchEvent) {
      const [a, b] = e.touches
      const begins = e.type === "touchstart"
      if (b) {
        if (e.cancelable) e.preventDefault()
        const size = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
        const [x, y] = [(a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2]
        if (begins) page.gesture?.cancel()
        else if (pinch) {
          page.scrollTo(page.view.left + pinch.x - x, page.view.top + pinch.y - y)
          latest.current.zoomBy(size / pinch.size, x - scroller.getBoundingClientRect().left)
        }
        pinch = { size: Math.max(size, 20), x, y }
        return
      }
      pinch = undefined
      if (!begins) {
        if (page.gesture?.begun && e.cancelable) e.preventDefault()
        return
      }
      if (page.moving) return
      page.measure()
      page.finger = true
      const point = page.point(a)
      const taken = page.hit(point)
      if (
        editor.tool === "select" ||
        page.inLane(point) ||
        (pitched && taken && editor.selected.has(taken.note))
      )
        e.preventDefault()
    }
    area.addEventListener("wheel", wheel, { passive: false })
    scroller.addEventListener("touchstart", touch, { passive: false })
    scroller.addEventListener("touchmove", touch, { passive: false })
    return () => {
      area.removeEventListener("wheel", wheel)
      scroller.removeEventListener("touchstart", touch)
      scroller.removeEventListener("touchmove", touch)
    }
  }, [page, editor, pitched])

  const play = usePlaying(s, id)
  const strike = useCallback((pitch: number) => s.engine.press(id, pitch, 0.8), [s, id])
  const beatAt = useCallback(
    ({ clientX }: { clientX: number }) => {
      page.measure()
      return page.point({ clientX, clientY: 0 }).beat
    },
    [page],
  )
  const sought = useCallback(
    (beat: number) => {
      page.sought(beat)
      // What is pasted next goes there.
      editor.cursor.at = beat
    },
    [page, editor],
  )
  const help = useId()
  const count = editor.notes.length
  const sheet = { width: size.width, height: height + lane }
  return (
    <>
      <Tools id={id} zoom={zoom} wider={bar > fit + 0.01} closer={bar < closest} />
      <div
        ref={root}
        className={"notes" + (pitched ? "" : " hits") + (locked ? " locked" : "")}
        style={{ "--accent": trackColor(id), "--row": row + "px", "--bar": bar + "px" } as CSSProperties}
      >
        <Ruler
          beats={beats}
          bar={bar}
          width={size.width}
          beatAt={beatAt}
          sought={sought}
          ruler={refs.ruler}
        />
        <div className="notes-side" onPointerDown={play}>
          {/* They end with the notes: the lane and the scrollbar are below. */}
          <div
            ref={refs.side}
            className="notes-keys"
            style={{ height }}
            tabIndex={-1}
            aria-hidden={pitched || undefined}
            onScroll={page.besides}
          >
            {pitched ? <Keyboard range={written} /> : <Pieces rows={rows} press={strike} />}
          </div>
          <div className="lane-name" style={{ top: height, height: lane }} hidden={!lane}>
            <span className="caption">Velocity</span>
            <b ref={refs.value} className="digits" />
          </div>
        </div>
        <div className="notes-view">
          <canvas ref={refs.ground} style={sheet} aria-hidden="true" />
          <canvas ref={refs.ink} style={sheet} aria-hidden="true" />
          <canvas ref={refs.light} style={sheet} aria-hidden="true" />
          <div className="notes-over" style={{ height }} aria-hidden="true">
            <i ref={refs.caret} className="caret" hidden />
            <i ref={refs.frame} className="frame" hidden />
          </div>
          {!count && (
            <p className="notes-empty" style={{ height: pitched ? height : height + lane }}>
              <span>
                {finger ? "Tap" : "Click"}{" "}
                {pitched ? "anywhere to write the first note" : "a cell to place the first hit"}
                {pitched && <small>The lit rows fit the chord of each bar</small>}
              </span>
            </p>
          )}
          <div
            ref={refs.scroller}
            className="notes-scroll"
            role="application"
            aria-label={name + " notes"}
            aria-describedby={help}
            tabIndex={0}
            onScroll={page.scrolled}
            onPointerDown={(e) => press(page, e)}
            onPointerMove={(e) => {
              if (page.gesture || e.pointerType === "touch") return
              page.finger = false
              page.measure()
              page.hover(e)
            }}
            onPointerLeave={() => page.gesture || page.hover()}
            onContextMenu={(e) => e.preventDefault()}
            onKeyDown={(e) => keyPressed(editor, page, e)}
            onBlur={() => editor.typing && editor.set({ typing: false })}
          >
            <div
              style={{
                width: bar > fit + 0.01 ? progression.length * bar : "100%",
                height: rows.length * row + lane,
              }}
            />
          </div>
        </div>
        <div ref={refs.heads} className="notes-heads" tabIndex={-1} aria-hidden="true">
          <Playhead page={page} />
          <i style={{ width: progression.length * bar }} />
        </div>
        <Live editor={editor} />
        <p id={help} hidden>
          {plural(count, pitched ? "note" : "hit")} in {plural(progression.length, "bar")}. Arrow keys move
          the selection or the cursor, with Shift by octaves or to change the length. Enter adds a note, comma
          and period go to the previous and to the next one, Delete removes the selection.
        </p>
      </div>
    </>
  )
})

// What was selected and what changed, for those who cannot see it.
function Live({ editor }: { editor: Editor }) {
  const element = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    editor.say = (text) => {
      if (element.current) element.current.textContent = text
    }
    return () => {
      editor.say = () => {}
    }
  }, [editor])
  return <p ref={element} className="unseen" role="status" />
}

function Playhead({ page }: { page: Page }) {
  const { studio: s } = useApp()
  const { at, playing, since, lap } = useStore(s, (s) => ({
    at: s.playing ? 0 : s.engine.position,
    playing: s.playing,
    lap: s.engine.lap,
    since: s.playing ? s.engine.beatTime(0) : 0,
  }))
  // One runner for as long as its line: another would leave the first one running.
  const line = useCallback(
    (node: HTMLDivElement) => {
      page.runner = new Runner(node)
      return () => node.getAnimations().forEach((run) => run.cancel())
    },
    [page],
  )
  useFrames(() => page.play(playing ? s.engine.audiblePosition : at, playing, since, lap), playing)
  // Going back to the start says nothing when the music is there already.
  useEffect(() => {
    const back = (e: Event) => {
      const key = e instanceof KeyboardEvent
      if (key ? e.key !== "Home" : !(e.target as Element).closest("[aria-keyshortcuts=Home]")) return
      setTimeout(() => (!key || e.defaultPrevented) && page.follow(true))
    }
    window.addEventListener("keydown", back)
    window.addEventListener("click", back)
    return () => {
      window.removeEventListener("keydown", back)
      window.removeEventListener("click", back)
    }
  }, [page])
  return <div ref={line} />
}
