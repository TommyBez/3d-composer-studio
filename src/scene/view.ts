import type { Score } from "../music/score.ts"
import type { LivePart, Project } from "../music/session.ts"
import { webgl } from "./webgl.ts"
import { canvasView } from "./canvas.ts"

export type Frame = {
  project: Project
  performance: Score
  preview?: LivePart
  beat: number
  time: number
  pulse: number
  power: number
  mic: number
}
export type Renderer = {
  resize: (width: number, height: number, pixelRatio: number) => void
  draw: (frame: Frame) => void
  dispose: () => void
}

// Software rasterisers spend most of a frame antialiasing geometry smaller
// than a pixel. Test a disposable context before choosing MSAA for the stage.
function softwareRendering() {
  const probe = document.createElement("canvas")
  const gl = probe.getContext("webgl2", { powerPreference: "high-performance" })
  if (!gl) return true
  const extension = gl.getExtension("WEBGL_debug_renderer_info")
  const driver = extension ? gl.getParameter(extension.UNMASKED_RENDERER_WEBGL) : ""
  gl.getExtension("WEBGL_lose_context")?.loseContext()
  return /swiftshader|llvmpipe|softpipe|software rasterizer/i.test(driver)
}

export function startScene(
  canvas: HTMLCanvasElement,
  read: () => Omit<Frame, "time" | "pulse" | "power"> & { playing: boolean },
) {
  const software = softwareRendering()
  const context = canvas.getContext("webgl2", {
    alpha: false,
    antialias: !software,
    powerPreference: "high-performance",
  })
  const display = context ? webgl(canvas, context, software) : canvasView(canvas)
  canvas.dataset.renderer = context ? "WebGL 2" : "Canvas"
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)")
  let size = ""
  function resize() {
    const w = canvas.clientWidth,
      h = canvas.clientHeight
    if (!w || !h) return
    const budget = software ? 518400 : 4_000_000
    const ratio = Math.min(devicePixelRatio, 2, Math.sqrt(budget / (w * h)))
    // The observer also reports the initial size, which would allocate twice.
    const wanted = [w, h, ratio].join()
    if (wanted === size) return
    size = wanted
    display.resize(w, h, ratio)
  }
  const observer = new ResizeObserver(resize)
  observer.observe(canvas)
  resize()
  let raf = 0,
    timer = 0,
    last = -Infinity,
    power = 0
  function loop(now: number) {
    const data = read()
    const { playing, beat, mic } = data
    const delta = now - last
    const idle = !playing && !mic && power < 0.01
    const pause = idle ? (reduced.matches ? 90 : 41) : 0
    const due = !document.hidden && delta >= pause
    if (due) last = now
    // At rest a frame is due only every few refreshes. Sleep until the one
    // before it rather than waking up at each refresh to do nothing.
    if (pause) timer = window.setTimeout(next, last + pause - 7 - now)
    else next()
    if (!due) return
    const target = playing ? 1 : 0
    power += (target - power) * Math.min(1, delta / 140)
    const pulse = power * Math.exp(-6.75 * (beat % 1))
    display.draw({ ...data, time: reduced.matches ? 0 : now / 1000, power, pulse })
  }
  function next() {
    raf = requestAnimationFrame(loop)
  }
  loop(performance.now())
  return () => {
    observer.disconnect()
    clearTimeout(timer)
    cancelAnimationFrame(raf)
    display.dispose()
  }
}
