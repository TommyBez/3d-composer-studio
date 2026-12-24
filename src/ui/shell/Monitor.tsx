import { memo, useEffect, useRef } from "react"
import { Maximize2 } from "lucide-react"
import { IconButton } from "../controls.tsx"
import { useApp, useStore } from "../workspace.ts"

// Fetched together with the interface, which does not wait for it. Compiling the
// shaders takes longer than drawing the controls, so let one frame go first.
const frame = new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve)))
const scene = Promise.all([import("../../scene/view.ts"), frame]).then(([view]) => view)

// The score in three dimensions: a window of the studio, or the whole stage.
// It is the same canvas, so nothing is loaded again to go from one to the other.
export const Monitor = memo(function Monitor() {
  const { studio: s, ui } = useApp()
  const { stage } = useStore(ui, ({ view }) => ({ stage: view === "stage" }))
  const element = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = element.current!
    let mounted = true
    let stop = () => {}
    void scene.then(({ startScene }) => {
      if (!mounted) return
      stop = startScene(canvas, () => ({
        project: s.project,
        performance: s.engine.performance,
        beat: s.engine.audiblePosition,
        playing: s.playing,
        mic: s.recorder.level,
        preview: s.recorder.preview,
      }))
    })
    return () => {
      mounted = false
      stop()
    }
  }, [s])
  return (
    <div className="monitor">
      <canvas ref={element} id="stage" aria-label="Three-dimensional score" />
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
