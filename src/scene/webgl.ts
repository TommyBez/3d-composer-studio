import { secondsPerBeat } from "../music/session.ts"
import { mod } from "../music/theory.ts"
import { columns, fieldKeeper, kickLevel, levelsAt, startingAfter, type Field } from "./field.ts"
import { lightAt, newLight } from "./light.ts"
import { cameraAt, focusOf, horizon, past, perBeat, radius, ring, viewed } from "./stage.ts"
import type { Frame, Renderer } from "./view.ts"
import beatsFrag from "./beats.frag?raw"
import beatsVert from "./beats.vert?raw"
import common from "./common.glsl?raw"
import dither from "./dither.glsl?raw"
import glowFrag from "./glow.frag?raw"
import glowVert from "./glow.vert?raw"
import noteFrag from "./note.frag?raw"
import noteVert from "./note.vert?raw"
import ringFrag from "./ring.frag?raw"
import ringVert from "./ring.vert?raw"
import skyFrag from "./sky.frag?raw"
import skyVert from "./sky.vert?raw"

const measures = { radius, ring, perBeat, past: past * perBeat, horizon: horizon * perBeat }
const head = [
  "#version 300 es",
  "precision highp float;",
  ...Object.entries(measures).map(([name, value]) => `const float ${name} = ${value.toFixed(4)};`),
  common,
].join("\n")
const sources = {
  sky: [skyVert, skyFrag],
  beats: [beatsVert, beatsFrag],
  note: [noteVert, noteFrag],
  ring: [ringVert, ringFrag],
  glow: [glowVert, glowFrag],
} as const
type Name = keyof typeof sources
type Program = { program: WebGLProgram; at: Record<string, WebGLUniformLocation> }

// Everything about the notes is in a buffer that is written only when one of
// them changes. A frame sets a few numbers and the graphics card does the rest.
export function webgl(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext): Renderer {
  const fieldOf = fieldKeeper()
  const light = newLight()
  const levels = new Float32Array(kickLevel + 1)
  const lanes = new Float32Array(32 * 4)
  const colors = new Float32Array(32 * 3)
  const camera = new Float32Array(2)
  // The frame that is being drawn: the beat of the ring, the one the score is
  // seen from, how long a beat lasts, and how much light there is.
  const now = { beat: 0, view: 0, laps: Infinity, seconds: 1, power: 0, fade: 1 }
  // The one in the buffer.
  let field: Field | undefined
  let width = 1
  let height = 1
  let { programs, empty, slabs, buffer } = build()

  function build() {
    const made = {} as Record<Name, Program>
    for (const name of Object.keys(sources) as Name[]) {
      const program = gl.createProgram()!
      sources[name].forEach((source, i) => {
        const shader = gl.createShader(i ? gl.FRAGMENT_SHADER : gl.VERTEX_SHADER)!
        gl.shaderSource(shader, head + (i ? dither : "") + source)
        gl.compileShader(shader)
        gl.attachShader(program, shader)
      })
      gl.linkProgram(program)
      made[name] = { program, at: {} }
    }
    // Asked after all of them have been sent, so that they compile together.
    for (const { program, at } of Object.values(made)) {
      if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost())
        throw new Error(
          [program, ...gl.getAttachedShaders(program)!]
            .map((of, i) => (i ? gl.getShaderInfoLog(of) : gl.getProgramInfoLog(of)))
            .join("\n"),
        )
      for (let i = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) - 1; i >= 0; i--) {
        const { name } = gl.getActiveUniform(program, i)!
        at[name.replace("[0]", "")] = gl.getUniformLocation(program, name)!
      }
    }
    const slabs = gl.createVertexArray()!
    const buffer = gl.createBuffer()!
    gl.bindVertexArray(slabs)
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    for (let i = 0; i < 3; i++) {
      gl.enableVertexAttribArray(i)
      gl.vertexAttribDivisor(i, 1)
    }
    return { programs: made, empty: gl.createVertexArray()!, slabs, buffer }
  }

  function use(name: Name) {
    const { program, at } = programs[name]
    gl.useProgram(program)
    gl.uniform2f(at.halfSize, width / 2, height / 2)
    gl.uniform1f(at.focus, focusOf(width / height))
    gl.uniform2fv(at.camera, camera)
    // Those that a program does not have are ignored.
    gl.uniform1f(at.where, now.beat - now.view)
    gl.uniform1f(at.seconds, now.seconds)
    gl.uniform1f(at.power, now.power)
    gl.uniform1f(at.fade, now.fade)
    return at
  }

  function upload(next: Field) {
    field = next
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, next.rows, gl.STATIC_DRAW)
    next.lanes.forEach(({ angle, half, color }, i) => {
      lanes[i * 4] = mod(angle, Math.PI * 2)
      lanes[i * 4 + 1] = half
      colors[i * 3] = (color >> 16) / 255
      colors[i * 3 + 1] = ((color >> 8) & 255) / 255
      colors[i * 3 + 2] = (color & 255) / 255
    })
  }

  // The rows that start between two beats, for each lap that has some in sight.
  function drawSlabs(name: Name, vertices: number, from: number, to: number) {
    const { rows, loop } = field!
    if (!rows.length) return
    const at = use(name)
    for (let lap = Math.floor(to / loop); lap >= Math.floor(from / loop); lap--) {
      if (now.laps < Infinity && (lap < 0 || lap >= now.laps)) continue
      const first = startingAfter(field!, to - lap * loop)
      const count = startingAfter(field!, from - lap * loop) - first
      if (!count) continue
      for (let i = 0; i < 3; i++)
        gl.vertexAttribPointer(i, 4, gl.FLOAT, false, columns * 4, (first * columns + i * 4) * 4)
      gl.uniform1f(at.view, now.view - lap * loop)
      gl.uniform1f(at.beat, now.beat - lap * loop)
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, vertices, count)
    }
  }

  // One every so many beats, from the nearest, as far as the song goes.
  function circles(at: Program["at"], every: number, from: number, to: number, segments: number) {
    const first = Math.ceil(from / every)
    const count = Math.floor(to / every) - first + 1
    if (count <= 0) return
    gl.uniform1f(at.every, every)
    gl.uniform1f(at.first, first)
    gl.uniform1f(at.segments, segments)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (segments + 1) * 2, count)
  }

  function draw({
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
  }: Frame) {
    const { song } = project
    const seconds = secondsPerBeat(song)
    const next = fieldOf(project, performance, preview)
    if (next !== field) upload(next)
    const { loop, length, tail } = next
    const beat = laps < Infinity ? position : mod(position, loop)
    const view = viewed(beat, still)
    now.beat = beat
    now.view = view
    now.laps = laps
    now.seconds = seconds
    now.power = power
    now.fade = fade
    levelsAt(next, beat, seconds, laps, levels)
    // The last chord goes on until the light is out.
    lightAt(light, song, Math.min(beat, laps * loop - 0.01), levels[kickLevel] * power, power)
    cameraAt(still ? 0 : beat, loop, camera)
    for (let i = 0; i < next.lanes.length; i++) {
      lanes[i * 4 + 2] = levels[i] * power * fade
      lanes[i * 4 + 3] = next.lanes[i].id === selected ? 1 : 0
    }

    gl.viewport(0, 0, width, height)
    gl.clearColor(8 / 255, 8 / 255, 10 / 255, 1)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.bindVertexArray(empty)
    gl.disable(gl.BLEND)
    let at = use("sky")
    gl.uniform1f(at.reach, 0.7 * focusOf(width / height))
    gl.uniform3fv(at.core, light.core)
    gl.uniform3fv(at.deep, light.deep)
    gl.uniform1f(at.level, light.level * fade)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 50)

    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    at = use("beats")
    gl.uniform1f(at.view, view)
    gl.uniform1f(at.loop, loop)
    gl.uniform3fv(at.core, light.core)
    const from = Math.max(view - 2, laps < Infinity ? 0 : -Infinity)
    const to = laps * loop
    circles(at, 4, from, Math.min(to, view + horizon), 64)
    circles(at, 1, from, Math.min(to, view + 9), 96)

    gl.bindVertexArray(slabs)
    drawSlabs("note", 6, view - past - length, view + horizon)

    // Light is added to light without ever going beyond white.
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR)
    gl.bindVertexArray(empty)
    at = use("ring")
    // It waits for the music in the dark.
    const awake = next.count ? 0.45 : 0.22
    gl.uniform1f(at.light, (awake + 0.25 * levels[kickLevel] * power + 0.4 * mic) * fade)
    gl.uniform3fv(at.core, light.core)
    gl.uniform4fv(at.lanes, lanes)
    gl.uniform3fv(at.colors, colors)
    gl.uniform1i(at.count, next.lanes.length)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 129 * 2)

    gl.bindVertexArray(slabs)
    if (power > 0) drawSlabs("glow", 4, beat - tail - 1 / seconds, beat)
  }

  const lost = (event: Event) => event.preventDefault()
  function restored() {
    ;({ programs, empty, slabs, buffer } = build())
    field = undefined
  }
  canvas.addEventListener("webglcontextlost", lost)
  canvas.addEventListener("webglcontextrestored", restored)
  return {
    resize(w, h) {
      width = canvas.width = w
      height = canvas.height = h
    },
    draw,
    dispose() {
      canvas.removeEventListener("webglcontextlost", lost)
      canvas.removeEventListener("webglcontextrestored", restored)
      for (const { program } of Object.values(programs)) gl.deleteProgram(program)
      for (const array of [empty, slabs]) gl.deleteVertexArray(array)
      gl.deleteBuffer(buffer)
    },
  }
}
