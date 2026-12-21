import { loopBeats } from "../music/session.ts"
import { mod } from "../music/theory.ts"
import { drawField, type Place } from "./field.ts"
import { lighting } from "./light.ts"
import type { Renderer } from "./view.ts"

// The same world coordinates in software, for browsers without WebGL 2.
export function canvasView(canvas: HTMLCanvasElement): Renderer {
  const ctx = canvas.getContext("2d", { alpha: false })!
  let w = 1,
    h = 1
  const notes: Parameters<Place>[] = []
  return {
    resize(width, height, ratio) {
      w = canvas.width = Math.floor(width * ratio)
      h = canvas.height = Math.floor(height * ratio)
    },
    draw({ time, beat: position, power, pulse, project, performance, mic, preview }) {
      const beat = mod(position, loopBeats(project.song))
      const { drift: t } = lighting(project.song, beat, time, power)
      const bg = ctx.createRadialGradient(
        w * (0.29 + 0.17 * Math.cos(t * 2.7)),
        h * (0.41 + 0.17 * Math.sin(t * 2.7)),
        0,
        w * 0.51,
        h * 0.47,
        Math.max(h, w) * 0.81,
      )
      bg.addColorStop(0, "#ff6a8b")
      bg.addColorStop(0.33, "#cb329d")
      bg.addColorStop(0.67, "#592fd3")
      bg.addColorStop(1, "#221779")
      ctx.fillStyle = bg
      ctx.fillRect(0, 0, w, h)
      ctx.save()
      ctx.translate(w / 2, h / 2)
      if (performance.bass.length || preview?.target === "bass") {
        const floor = ctx.createLinearGradient(0, 0, 0, h * 0.6)
        floor.addColorStop(0, "#04adff00")
        floor.addColorStop(1, "#03b3ffcb")
        ctx.fillStyle = floor
        ctx.beginPath()
        ctx.moveTo(0, 0)
        ctx.lineTo(-0.31 * h, h * 0.53)
        ctx.lineTo(0.31 * h, h * 0.53)
        ctx.fill()
      }
      notes.length = 0
      drawField(project, performance, beat, w / h, (...item) => notes.push(item), preview)
      notes.sort((a, b) => b[4] - a[4])
      for (const [shape, , x, y, d, width, height, depth, angle, hex, shine] of notes) {
        if (d <= 0) continue
        const s = (h * 0.8) / d
        const col = "#" + hex.toString(16).padStart(6, "0")
        const sw = s * width,
          sh = s * height
        ctx.save()
        ctx.translate(x * s, -y * s)
        if (shape === "key") {
          ctx.strokeStyle = col + "a5"
          ctx.lineWidth = Math.min(sw, sh)
          ctx.beginPath()
          ctx.moveTo(0, 0)
          ctx.lineTo((-x * s * depth) / (d + depth), (y * s * depth) / (d + depth))
          ctx.stroke()
        }
        ctx.rotate(-angle)
        const paint = ctx.createLinearGradient(0, -sh * 0.5, 0, sh * 0.5)
        paint.addColorStop(0, "#fff4eb")
        paint.addColorStop(0.29, col)
        paint.addColorStop(1, col + "ca")
        ctx.fillStyle = paint
        if (shine > 0.05) {
          ctx.shadowBlur = shine * power * 22
          ctx.shadowColor = "#fff"
        }
        ctx.beginPath()
        if (shape === "disc") ctx.ellipse(0, 0, sw / 2, sh / 2, 0, 0, Math.PI * 2)
        else ctx.roundRect(-sw / 2, -sh / 2, sw, sh, Math.min(sw, sh) * 0.16)
        ctx.fill()
        ctx.restore()
      }
      ctx.strokeStyle = "#c1fcff"
      function circle(r: number, alpha: number, width: number, x = 0, y = 0) {
        ctx.lineWidth = width
        ctx.globalAlpha = alpha
        ctx.beginPath()
        ctx.arc(x, y, h * r, 0, Math.PI * 2)
        ctx.stroke()
      }
      circle(0.16, 0.42, 1)
      circle(0.203, 0.31, 1)
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * 2 * Math.PI
        circle(0.023, 0.29, 1, Math.cos(a) * h * 0.399, Math.sin(a) * h * 0.399)
        circle(0.002, 0.59, 1, Math.cos(a) * h * 0.399, Math.sin(a) * h * 0.399)
      }
      ctx.shadowColor = "#a1feff"
      ctx.shadowBlur = 10
      for (let i = 0; i < 5; i++) {
        const r = 1.04 / (i * 2 + 2 - (beat % 2))
        if (r < 1.6) circle(r, 0.39, 1 + r * 2)
      }
      circle(0.119 + pulse * 0.004 + mic * 0.01, 0.95, 2.1)
      circle(0.104, 0.48, 1.3)
      ctx.restore()
    },
    dispose() {
      notes.length = 0
    },
  }
}
