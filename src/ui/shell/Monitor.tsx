import { memo, useEffect, useRef } from "react"
import { Maximize2 } from "lucide-react"
import { trackIds, type TrackId } from "../../music/session.ts"
import { plural } from "../../music/theory.ts"
import type { Scene } from "../../scene/view.ts"
import { IconButton } from "../controls.tsx"
import { shownTrack, useApp, useStore } from "../workspace.ts"

// Fetched together with the interface, which does not wait for it. Compiling the
// shaders takes longer than drawing the controls, so let one frame go first.
const frame = new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve)))
const scene = Promise.all([import("../../scene/view.ts"), frame]).then(([view]) => view)

// The score in three dimensions: a window of the studio, or the whole stage.
// It is the same canvas, so nothing is loaded again to go from one to the other.
export const Monitor = memo(function Monitor() {
  const { studio: s, ui } = useApp()
  const { stage } = useStore(ui, ({ view }) => ({ stage: view === "stage" }))
  const { bars, playing } = useStore(s, ({ song }) => ({
    bars: song.progression.length,
    playing: trackIds(song).filter((id) => song.tracks[id].enabled).length,
  }))
  const element = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = element.current!
    let mounted = true
    let stop = () => {}
    let chosen: TrackId | undefined
    let shown: TrackId | undefined
    function read(into: Scene) {
      const { engine, recorder, project, selected } = s
      if (project !== into.project || selected !== chosen) shown = shownTrack(project.song, selected)
      chosen = selected
      into.project = project
      into.performance = engine.performance
      into.preview = recorder.preview
      into.beat = engine.audiblePosition
      // Next to the inspector, the picture tells where its track is.
      into.selected = ui.view === "studio" && !s.projection ? shown : undefined
      into.playing = s.playing
      into.mic = recorder.level
      into.listening = recorder.listening || !!recorder.recording
    }
    void scene.then(({ startScene }) => {
      if (mounted) stop = startScene(canvas, read, s.subscribe)
    })
    return () => {
      mounted = false
      stop()
    }
  }, [s, ui])
  return (
    <div className="monitor">
      <canvas
        ref={element}
        id="stage"
        role="img"
        aria-label={`Three-dimensional score: ${plural(playing, "track")} on ${plural(bars, "bar")}`}
      />
      {!stage && (
        <IconButton
          icon={Maximize2}
          size={14}
          className="small"
          label="Open the stage"
          onClick={() => ui.set({ view: "stage" })}
        />
      )}
    </div>
  )
})
