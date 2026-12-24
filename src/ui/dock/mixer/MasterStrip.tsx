import { memo, useLayoutEffect, useMemo, useRef, useState } from "react"
import { ChevronRight } from "lucide-react"
import { session } from "../../../music/session.ts"
import { useFrames } from "../../frames.ts"
import { showDb, toDb } from "../../levels.ts"
import { useApp, useLayout, useStore } from "../../workspace.ts"
import { Awaken } from "./Awaken.tsx"
import { write } from "./desk.ts"
import { Fader } from "./Fader.tsx"
import { MeterBank, meterWidth } from "./MeterBank.tsx"

const usual = session().volume

// Where all the tracks meet: always in view, at the right of the console.
export const MasterStrip = memo(function MasterStrip() {
  const { studio: s, ui } = useApp()
  const layout = useLayout()
  const { volume, playing, locked } = useStore(s, (s) => ({
    volume: s.song.volume,
    playing: s.playing,
    locked: s.locked,
  }))
  const { meters } = s.engine
  const loudness = useRef<HTMLElement>(null)
  const limiter = useRef<HTMLElement>(null)
  const own = useRef({ next: 0, taken: 0 })
  useFrames((now, elapsed) => {
    const state = own.current
    // The deepest reduction stays long enough to be read.
    state.taken = playing ? Math.max(Math.abs(meters.limiter) || 0, state.taken - elapsed / 300) : 0
    if (playing && now < state.next) return
    state.next = now + 200
    write(loudness.current, showDb(playing ? meters.short : -Infinity))
    write(limiter.current, playing ? showDb(-state.taken) : "0.0")
  }, playing)
  return (
    <section className="master-strip" aria-label="Main output">
      <header>
        <button
          type="button"
          aria-label="Open the master"
          data-tip="Tone, loudness, room and echo of the whole song"
          onClick={() => ui.set({ dock: "master", view: "studio" })}
        >
          <b>Master</b>
          <small className="cut">Tone and loudness</small>
          <ChevronRight size={14} aria-hidden="true" />
        </button>
      </header>
      {/* On a phone they have no other place that never moves the strips. */}
      {layout === "narrow" && <Awaken />}
      <div className="master-body">
        <div className="master-level">
          <Fader
            label="Main volume"
            gain={volume}
            usual={usual}
            disabled={locked}
            change={(volume) => s.edit({ volume }, "volume")}
          />
          <StereoMeter playing={playing} />
          <footer>
            <span className="digits" aria-hidden="true">
              {showDb(toDb(volume))}
            </span>
          </footer>
        </div>
        <dl className="master-readings">
          <div data-tip="Loudness of the last 3 seconds. Streaming services play songs at about -14">
            <dt className="caption">Loudness</dt>
            <dd>
              <b className="digits" ref={loudness} /> <small>LUFS</small>
            </dd>
          </div>
          <div data-tip="How much the limiter holds back the loudest moments">
            <dt className="caption">Limiter</dt>
            <dd>
              <b className="digits" ref={limiter} /> <small>dB</small>
            </dd>
          </div>
        </dl>
      </div>
    </section>
  )
})

// Left and right, and what the limiter takes away.
const StereoMeter = memo(function StereoMeter({ playing }: { playing: boolean }) {
  const { meters } = useApp().studio.engine
  const groove = useRef<HTMLElement>(null)
  const [height, setHeight] = useState(0)
  useLayoutEffect(() => {
    const observer = new ResizeObserver(() => setHeight(groove.current!.offsetHeight))
    observer.observe(groove.current!)
    return () => observer.disconnect()
  }, [])
  const channels = useMemo(
    () => [
      {
        key: "main",
        x: 0,
        color: "#e9e8e4",
        read: (side: number) => toDb(side ? meters.right : meters.left),
        taken: () => meters.limiter,
      },
    ],
    [meters],
  )
  return (
    <i ref={groove} className="groove stereo">
      <MeterBank channels={channels} bars={2} width={meterWidth(2)} height={height} active={playing} />
    </i>
  )
})
