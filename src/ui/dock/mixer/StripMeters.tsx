import { memo, useEffect, useMemo, useState } from "react"
import { audible, type TrackId } from "../../../music/session.ts"
import { trackColor } from "../../instruments.ts"
import { useApp, useStore } from "../../workspace.ts"
import { asleep } from "./desk.ts"
import { MeterBank } from "./MeterBank.tsx"

// Draws the levels into the groove that every strip keeps free for them.
export const StripMeters = memo(function StripMeters({ tracks }: { tracks: readonly TrackId[] }) {
  const { studio: s } = useApp()
  const { playing, heard } = useStore(s, (s) => ({
    playing: s.playing,
    heard: tracks.map((id) => +(Object.hasOwn(s.song.tracks, id) && audible(s.song, id))).join(""),
  }))
  // All strips have the same shape: the place of one groove is enough.
  const [groove, setGroove] = useState({ x: 0, top: 0, height: 0, strip: 0 })
  const first = tracks[0]
  useEffect(() => {
    const strip = document.getElementById("strip-" + first)
    if (!strip) return
    const element = strip.querySelector<HTMLElement>(".strip-groove")!
    const observer = new ResizeObserver(() => {
      const { offsetLeft: x, offsetTop: top, offsetHeight: height } = element
      setGroove({ x, top, height, strip: strip.offsetWidth })
    })
    // The strip changes its width without the groove, and the groove its height
    // without the strip.
    observer.observe(element)
    observer.observe(strip)
    return () => observer.disconnect()
  }, [first])
  const { meters } = s.engine
  const channels = useMemo(
    () =>
      tracks.map((id, i) => ({
        key: id,
        x: i * groove.strip + groove.x,
        color: heard[i] === "1" ? trackColor(id) : asleep,
        read: heard[i] === "1" ? () => meters.tracks.get(id)?.peak ?? -Infinity : undefined,
        taken: () => meters.tracks.get(id)?.reduction ?? 0,
      })),
    [tracks, heard, groove, meters],
  )
  return (
    <MeterBank
      channels={channels}
      bars={1}
      width={tracks.length * groove.strip}
      height={groove.height}
      top={groove.top}
      active={playing}
    />
  )
})
