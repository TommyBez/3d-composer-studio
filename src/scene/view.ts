import type { Score } from "../music/score.ts"
import { loopBeats, secondsPerBeat, type LivePart, type Project, type TrackId } from "../music/session.ts"
import { clamp, mod } from "../music/theory.ts"
import { canvasView } from "./canvas.ts"
import { Pace } from "./pace.ts"
import { webgl } from "./webgl.ts"

export type Frame = {
  project: Project
  performance: Score
  preview?: LivePart
  // The beat on the ring. It may go on growing from a lap to the next.
  beat: number
  // How much the music shines: nothing when it is stopped.
  power: number
  // The level of the microphone.
  mic: number
  // The track one is working on, which is marked on the ring.
  selected?: TrackId
  // The score stands still and the ring moves along it.
  still?: boolean
  // A song with an end has nothing before its first lap and after the last.
  laps?: number
  // The light of the stage, which goes out at the end of a song.
  fade?: number
}
export type Renderer = {
  resize: (width: number, height: number) => void
  draw: (frame: Frame) => void
  dispose: () => void
}
// What the studio writes before each frame, always in the same object.
export type Scene = Frame & { playing: boolean; listening: boolean }

// A still picture always has every pixel of the screen, up to a 4K one.
const most = 8_300_000

// The fraction of the way to a value after some milliseconds.
const toward = (delta: number, time: number) => 1 - Math.exp(-delta / time)
const close = (a: number, b: number, distance: number) => Math.abs(a - b) < distance

// Draws the score as long as something moves: the music, the voice, or the
// light that goes out when they stop. Then it sleeps, without a frame or a
// timer, until the studio, the size of the canvas or the browser wakes it up.
export function startScene(
  canvas: HTMLCanvasElement,
  read: (scene: Scene) => void,
  subscribe: (listener: () => void) => () => void,
) {
  // It does not ask for the fastest graphics card: this is little work for any of
  // them, and a laptop would keep that one on for as long as the page is open.
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, stencil: false })
  const display = gl ? webgl(canvas, gl) : canvasView(canvas)
  canvas.dataset.renderer = gl ? "WebGL 2" : "Canvas"
  // Where a program does the work of the graphics card it starts from less.
  const driver = gl?.getExtension("WEBGL_debug_renderer_info")
  const software =
    !gl ||
    /swiftshader|llvmpipe|softpipe|software|basic render/i.test(
      gl.getParameter(driver ? driver.UNMASKED_RENDERER_WEBGL : gl.RENDERER),
    )
  const pace = new Pace(software ? 700_000 : most, most)
  const reduced = matchMedia("(prefers-reduced-motion: reduce)")

  // The size of the canvas in pixels of the screen, and what is given to it.
  let width = 0
  let height = 0
  let across = 0
  let down = 0
  let stale = true
  function resize(moving: boolean) {
    const ratio = Math.min(1, Math.sqrt((moving ? pace.budget : most) / (width * height)))
    const w = Math.max(1, Math.round(width * ratio))
    const h = Math.max(1, Math.round(height * ratio))
    if (w === across && h === down) return
    display.resize((across = w), (down = h))
    stale = true
  }
  const observer = new ResizeObserver(([entry]) => {
    const exact = entry.devicePixelContentBoxSize?.[0]
    const box = entry.contentBoxSize[0]
    const ratio = Math.min(devicePixelRatio, 2)
    const fine = exact && devicePixelRatio <= 2
    width = fine ? exact.inlineSize : Math.round(box.inlineSize * ratio)
    height = fine ? exact.blockSize : Math.round(box.blockSize * ratio)
    // One that comes back from having no size has lost its picture.
    redraw()
  })
  try {
    observer.observe(canvas, { box: "device-pixel-content-box" })
  } catch {
    observer.observe(canvas)
  }

  const scene = { beat: 0, power: 0, mic: 0, fade: 0, playing: false, listening: false } as Scene
  const drawn = { ...scene }
  let raf = 0
  let last = 0
  function wake() {
    if (!raf && width && height && !document.hidden) raf = requestAnimationFrame(tick)
  }
  function tick(now: number) {
    raf = 0
    if (!width || !height || document.hidden) return
    // After a sleep the first frame does not know how long it has been.
    const delta = last ? now - last : 16
    const { power, beat, mic } = drawn
    read(scene)
    const { playing, listening } = scene
    const lights = playing ? 1 : 0
    scene.still = reduced.matches
    scene.fade = Math.min(1, drawn.fade! + delta / 600)
    scene.power = close(power, lights, 0.01) ? lights : power + (lights - power) * toward(delta, 120)
    scene.mic = listening
      ? mic + (scene.mic - mic) * toward(delta, 50)
      : close(mic, 0, 0.004)
        ? 0
        : mic * (1 - toward(delta, 90))
    const { song } = scene.project
    const loop = loopBeats(song)
    // By the shorter way around the loop.
    const between = (from: number, to: number) => mod(to - from + loop / 2, loop) - loop / 2
    if (playing && drawn.playing) {
      // The clock of the sound goes on in steps, the music does not: it follows
      // the frames, and the sound only from a distance. A jump is a jump.
      const seconds = secondsPerBeat(song)
      const next = beat + delta / 1000 / seconds
      const error = between(next, scene.beat)
      if (close(error * seconds, 0, 0.08)) scene.beat = next + error * toward(delta, 200)
    } else if (!playing && !scene.still && drawn.project) {
      // Moving the playhead of a stopped song runs along the score.
      const way = clamp(between(beat, scene.beat), -12, 12)
      if (!close(way, 0, 0.003)) scene.beat -= way * (1 - toward(delta, 75))
    }
    const moving = playing || listening || scene.power > 0
    if (playing && last && pace.frame(delta, across * down)) stale = true
    resize(moving)
    if (stale || changed()) {
      display.draw(scene)
      stale = false
      Object.assign(drawn, scene)
      last = now
      wake()
    } else if (playing || listening) {
      last = now
      wake()
    } else last = 0
  }
  // At rest most of what happens in the studio does not change the picture.
  function changed() {
    return (
      scene.project !== drawn.project ||
      scene.performance !== drawn.performance ||
      scene.preview !== drawn.preview ||
      scene.selected !== drawn.selected ||
      scene.still !== drawn.still ||
      scene.beat !== drawn.beat ||
      scene.power !== drawn.power ||
      scene.fade !== drawn.fade ||
      !close(scene.mic, drawn.mic, 0.002) ||
      (scene.preview !== undefined && scene.listening)
    )
  }

  function redraw() {
    stale = true
    wake()
  }
  const unsubscribe = subscribe(wake)
  reduced.addEventListener("change", redraw)
  document.addEventListener("visibilitychange", wake)
  canvas.addEventListener("webglcontextrestored", redraw)
  return () => {
    unsubscribe()
    observer.disconnect()
    reduced.removeEventListener("change", redraw)
    document.removeEventListener("visibilitychange", wake)
    canvas.removeEventListener("webglcontextrestored", redraw)
    cancelAnimationFrame(raf)
    display.dispose()
  }
}
