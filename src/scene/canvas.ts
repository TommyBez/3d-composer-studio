import { loopBeats, secondsPerBeat } from "../music/session.ts"
import { mod } from "../music/theory.ts"
import { drawField, fieldOf, kickLevel, levelsAt, type Slab } from "./field.ts"
import { lightAt, newLight } from "./light.ts"
import { cameraAt, focusOf, horizon, perBeat, radius, ring, viewed } from "./stage.ts"
import type { Renderer } from "./view.ts"

const css = (r: number, g: number, b: number, alpha = 1) =>
  `rgb(${(r * 255) | 0} ${(g * 255) | 0} ${(b * 255) | 0} / ${alpha})`
const channels = (color: number) => [(color >> 16) / 255, ((color >> 8) & 255) / 255, (color & 255) / 255]

// How far the light of a note arrives.
const reach = 0.22

// The same stage for browsers without WebGL 2, with less light.
export function canvasView(canvas: HTMLCanvasElement): Renderer {
  const ctx = canvas.getContext("2d", { alpha: false })!
  const light = newLight()
  const camera = new Float32Array(2)
  const levels = new Float32Array(kickLevel + 1)
  let width = 1
  let height = 1

  // Around the tunnel, at a distance from the camera.
  function circle(z: number, focus: number, from = 0, to = Math.PI * 2) {
    const shift = (1 / ring - 1 / z) * focus
    ctx.beginPath()
    ctx.arc(camera[0] * shift, camera[1] * shift, (radius * focus) / z, from, to)
  }
  function fill(points: Float32Array, color: string) {
    ctx.fillStyle = color
    ctx.beginPath()
    for (let i = 0; i < 8; i += 2) ctx.lineTo(points[i], points[i + 1])
    ctx.fill()
  }
  function draw({ front, top, spot: [x, y], color, heat, light: near }: Slab, power: number, fade: number) {
    const light = near * fade
    const [r, g, b] = channels(color)
    const hot = heat * power
    const paint = (shade: number) => {
      const lit = shade + (1 - shade) * hot
      const white = hot * 0.4
      return css(
        r * lit * (1 - white) + white,
        g * lit * (1 - white) + white,
        b * lit * (1 - white) + white,
        light,
      )
    }
    fill(top, paint(0.38))
    fill(front, paint(0.85))
    if (hot < 0.02) return
    const glow = ctx.createRadialGradient(x, y, 0, x, y, reach)
    glow.addColorStop(0, css(r, g, b, 0.45 * hot * light))
    glow.addColorStop(0.4, css(r, g, b, 0.1 * hot * light))
    glow.addColorStop(1, css(r, g, b, 0))
    ctx.globalCompositeOperation = "screen"
    ctx.fillStyle = glow
    ctx.fillRect(x - reach, y - reach, 2 * reach, 2 * reach)
    ctx.globalCompositeOperation = "source-over"
  }

  return {
    resize(w, h) {
      width = canvas.width = w
      height = canvas.height = h
    },
    draw({
      project,
      performance,
      preview,
      beat: position,
      power,
      mic,
      selected,
      still,
      laps = Infinity,
      fade = 1,
    }) {
      const { song } = project
      const loop = loopBeats(song)
      const beat = laps < Infinity ? position : mod(position, loop)
      const view = viewed(beat, still)
      const focus = focusOf(width / height)
      // As wide as a thin line in the shaders.
      const thin = (2 / height) * Math.max(1, Math.sqrt(height / 900))
      const field = fieldOf(project, performance, preview)
      levelsAt(field, beat, secondsPerBeat(song), laps, levels)
      lightAt(light, song, Math.min(beat, laps * loop - 0.01), levels[kickLevel] * power, power)
      cameraAt(still ? 0 : beat, loop, camera)
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.fillStyle = "#08080a"
      ctx.fillRect(0, 0, width, height)
      // From here on y goes up, and half of the height is one.
      ctx.setTransform(height / 2, 0, 0, -height / 2, width / 2, height / 2)

      const far = ring + horizon * perBeat
      const shift = (1 / ring - 1 / far) * focus
      const [x, y, size] = [camera[0] * shift, camera[1] * shift, (radius * focus) / far]
      const [r, g, b] = light.deep
      const level = light.level * fade
      const sky = ctx.createRadialGradient(x, y, size, x, y, 0.7 * focus)
      sky.addColorStop(0, css(light.core[0], light.core[1], light.core[2], 0.6 * level))
      sky.addColorStop(0.06, css(r, g, b, 0.45 * level))
      sky.addColorStop(0.35, css(r, g, b, 0.12 * level))
      sky.addColorStop(1, css(r, g, b, 0))
      ctx.fillStyle = sky
      ctx.fillRect(-width / height, -1, (2 * width) / height, 2)

      ctx.lineWidth = thin
      const from = Math.max(view - 2, laps < Infinity ? 0 : -Infinity)
      for (let at = Math.ceil(from); at <= Math.min(laps * loop, view + horizon); at++) {
        const ahead = at - view
        const bar = at % 4 === 0
        if (!bar && ahead > 9) continue
        circle(ring + ahead * perBeat, focus)
        ctx.strokeStyle = css(1, 1, 1, ((bar ? 0.3 : 0.1) * fade) / (1 + Math.abs(ahead) * 0.24))
        ctx.stroke()
      }
      circle(far, focus)
      ctx.fillStyle = "#08080a"
      ctx.fill()
      const visit = (slab: Slab) => draw(slab, power, fade)
      drawField(project, performance, beat, width / height, visit, preview, laps, still)

      const now = ring + (beat - view) * perBeat
      circle(now, focus)
      ctx.lineWidth = thin * 1.8
      ctx.strokeStyle = css(1, 1, 1, ((field.count ? 0.55 : 0.3) + 0.4 * mic) * fade)
      ctx.stroke()
      field.lanes.forEach(({ id, angle, half, color }, i) => {
        circle(now, focus, angle - half, angle + half)
        const [r, g, b] = channels(color)
        ctx.strokeStyle = css(r, g, b, Math.max(id === selected ? 0.6 : 0.2, levels[i] * power) * fade)
        ctx.stroke()
      })
    },
    dispose() {},
  }
}
