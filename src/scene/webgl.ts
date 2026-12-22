import sky from "./sky.frag?raw"
import clouds from "./clouds.frag?raw"
import rings from "./rings.frag?raw"
import notesVertex from "./notes.vert?raw"
import notesFragment from "./notes.frag?raw"
import { lighting } from "./light.ts"
import { lightTrails, trailFragment, trailVertex } from "./trails.ts"
import { ball, box, type Mould } from "./shapes.ts"
import { loopBeats } from "../music/session.ts"
import { mod } from "../music/theory.ts"
import { drawField, type Place } from "./field.ts"
import type { Frame, Renderer } from "./view.ts"

const header = "#version 300 es\nprecision highp float;\n"
const projection =
  "uniform vec4 lens; vec4 project(vec3 v){ return vec4(v.xy*lens.xy,v.z*lens.z+lens.w,-v.z); }\n"
// One triangle larger than the frame, without a seam along the diagonal.
const screenVertex =
  "out vec2 point; void main(){ vec2 c=vec2(gl_VertexID&1,gl_VertexID>>1)*2.; point=c; gl_Position=vec4(c*2.-1.,0.,1.); }"
// The clock adds less than half a level of an 8-bit pixel outside this
// radius. Leave the rest of the frame alone. Each side is one triangle.
const clockSides = 32
const clockVertex = `
  uniform vec2 size;
  out vec2 p;
  void main(){
    float angle=float(gl_VertexID/3+gl_VertexID%3-1)*${((2 * Math.PI) / clockSides).toFixed(8)};
    p=gl_VertexID%3==0 ? vec2(0.) : ${(0.64 / Math.cos(Math.PI / clockSides)).toFixed(6)}*vec2(cos(angle),sin(angle));
    gl_Position=vec4(p*vec2(2.*size.y/size.x,2.),0.,1.);
  }`
// Most halos are faint. Shrink the square to the part that changes a pixel:
// the wide lobe, tint*.28*exp(-22*r*r), falls under .4/255 at the new edge.
const haloVertex = `
  layout(location=2) in vec4 spot;
  layout(location=3) in vec3 tint;
  out vec2 p;
  flat out vec3 light;
  void main(){
    float peak=max(tint.r,max(tint.g,tint.b));
    float reach=sqrt(clamp(log(max(peak,.001)*178.5)/22.,.03,.25));
    p=reach*vec2(gl_VertexID%2*2-1,gl_VertexID/2*2-1);
    light=tint;
    gl_Position=project(spot.xyz+vec3(p*spot.w,0.));
  }`
const haloFragment =
  "in vec2 p; flat in vec3 light; out vec4 result; void main(){ float r=dot(p,p); result=vec4(light*(exp(-r*22.)*.28+exp(-r*143.)*.64+exp(-r*690.)*.8),1.); }"

const near = 0.22
const far = 148
const focus = 1 / Math.tan((32 * Math.PI) / 180)

type Pair = [number, number]
type Quad = [number, number, number, number]
type Uniforms = Record<string, number | Pair | Quad>

function link(gl: WebGL2RenderingContext, vertex: string, fragment: string) {
  const program = gl.createProgram()
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, header + source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(program)
  let locations: [string, WebGLUniformLocation][] | undefined
  return {
    program,
    // Reading the result blocks until the driver finishes. Ask at the first
    // draw, when all the programs have been compiling side by side.
    use(uniforms: Uniforms) {
      gl.useProgram(program)
      if (!locations) {
        if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost())
          throw new Error("Shader: " + gl.getProgramInfoLog(program))
        locations = Object.keys(uniforms).flatMap((name) => {
          const at = gl.getUniformLocation(program, name)
          return at ? [[name, at] as [string, WebGLUniformLocation]] : []
        })
      }
      for (const [name, at] of locations) {
        const value = uniforms[name]
        if (typeof value === "number") gl.uniform1f(at, value)
        else if (value.length === 2) gl.uniform2f(at, value[0], value[1])
        else gl.uniform4f(at, value[0], value[1], value[2], value[3])
      }
    },
  }
}

// Instances are written once per frame into one array per shape.
function batch(capacity: number, stride: number) {
  return { data: new Float32Array(capacity * stride), capacity, stride, count: 0 }
}
type Batch = ReturnType<typeof batch>

const halfFloat = (gl: WebGL2RenderingContext) =>
  gl.getExtension("EXT_color_buffer_float") ?? gl.getExtension("EXT_color_buffer_half_float")

export function webgl(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext, software = false): Renderer {
  const uniforms = {
    size: [1, 1] as Pair,
    coarse: [2, 2] as Pair,
    lens: [1, 1, (far + near) / (near - far), (2 * far * near) / (near - far)] as Quad,
    warmth: 0,
    drift: 0,
    phase: 0,
    glint: 0,
    facing: [1, 0] as Pair,
    sparkTurn: [1, 0] as Pair,
    gleamTurn: [1, 0] as Pair,
    keyTurn: [1, 0] as Pair,
    beat: 0,
    pulse: 0,
    power: 0,
    bass: 0,
    mic: 0,
  }
  let aspect = 1
  // Rounded, while the canvas is floored: at a fractional ratio the picture may
  // extend past the last column by less than a pixel.
  let view = [1, 1]
  const trails = lightTrails()
  const keys = batch(1200, 15)
  const discs = batch(1250, 15)
  const halos = batch(140, 7)
  const distantKeys = software ? batch(1200, 15) : undefined
  const distantDiscs = software ? batch(1250, 15) : undefined

  // Everything that lives on the GPU, so that it can be made again
  // when the browser restores a lost context.
  function build() {
    const buffers: WebGLBuffer[] = []
    const arrays: WebGLVertexArrayObject[] = []
    function buffer(target: number, data: ArrayBufferView<ArrayBuffer> | number) {
      const created = gl.createBuffer()
      buffers.push(created)
      gl.bindBuffer(target, created)
      if (typeof data === "number") gl.bufferData(target, data, gl.DYNAMIC_DRAW)
      else gl.bufferData(target, data, gl.STATIC_DRAW)
      return created
    }
    function attributes(first: number, sizes: number[], divisor: number) {
      const stride = sizes.reduce((sum, size) => sum + size, 0) * 4
      let offset = 0
      sizes.forEach((size, i) => {
        gl.enableVertexAttribArray(first + i)
        gl.vertexAttribPointer(first + i, size, gl.FLOAT, false, stride, offset)
        gl.vertexAttribDivisor(first + i, divisor)
        offset += size * 4
      })
    }
    function layout() {
      const array = gl.createVertexArray()
      arrays.push(array)
      gl.bindVertexArray(array)
      return array
    }
    function instances(items: Batch, sizes: number[], mould?: Mould) {
      const array = layout()
      if (mould) {
        buffer(gl.ARRAY_BUFFER, mould.vertices)
        attributes(0, [3, 3], 0)
        buffer(gl.ELEMENT_ARRAY_BUFFER, mould.indices)
      }
      const stream = buffer(gl.ARRAY_BUFFER, items.data.byteLength)
      attributes(2, sizes, 1)
      return {
        upload() {
          if (!items.count) return
          gl.bindBuffer(gl.ARRAY_BUFFER, stream)
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, items.data, 0, items.count * items.stride)
        },
        draw() {
          if (!items.count) return
          gl.bindVertexArray(array)
          if (mould)
            gl.drawElementsInstanced(gl.TRIANGLES, mould.indices.length, gl.UNSIGNED_SHORT, 0, items.count)
          else gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, items.count)
        },
      }
    }
    const cloudProgram = link(gl, screenVertex, clouds)
    const skyProgram = link(gl, screenVertex, sky)
    const noteProgram = link(gl, projection + notesVertex, notesFragment)
    const trailProgram = link(gl, projection + trailVertex, trailFragment)
    const haloProgram = link(gl, projection + haloVertex, haloFragment)
    const clockProgram = link(gl, clockVertex, rings)

    const note = [3, 3, 3, 3, 3]
    const solids = [
      instances(keys, note, box(0.113)),
      instances(discs, note, ball(software ? 12 : 18, software ? 8 : 12)),
    ]
    if (distantKeys && distantDiscs)
      solids.push(instances(distantKeys, note, box()), instances(distantDiscs, note, ball(7, 5)))
    const glows = instances(halos, [4, 3])
    const ribbons = layout()
    const strip = buffer(gl.ARRAY_BUFFER, trails.data.byteLength)
    attributes(0, [3, 4], 0)
    buffer(gl.ELEMENT_ARRAY_BUFFER, trails.indices)
    const empty = layout()

    const texture = gl.createTexture()
    const target = gl.createFramebuffer()
    const float = halfFloat(gl)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    for (const name of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
      gl.texParameteri(gl.TEXTURE_2D, name, gl.CLAMP_TO_EDGE)
    for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
      gl.texParameteri(gl.TEXTURE_2D, name, gl.LINEAR)
    gl.bindFramebuffer(gl.FRAMEBUFFER, target)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.enable(gl.CULL_FACE)
    gl.depthFunc(gl.LEQUAL)
    gl.blendFunc(gl.ONE, gl.ONE)

    return {
      resize() {
        const [w, h] = uniforms.coarse
        if (float) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null)
        else
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB10_A2, w, h, 0, gl.RGBA, gl.UNSIGNED_INT_2_10_10_10_REV, null)
      },
      render() {
        // Finish the uploads first. A buffer written between two draws can make
        // a tiled GPU save and reload the whole picture.
        for (const items of [...solids, glows]) items.upload()
        const ribbon = trails.used()
        if (ribbon.indices) {
          gl.bindBuffer(gl.ARRAY_BUFFER, strip)
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, trails.data, 0, ribbon.floats)
        }
        gl.disable(gl.BLEND)
        gl.disable(gl.DEPTH_TEST)
        gl.bindVertexArray(empty)
        gl.bindFramebuffer(gl.FRAMEBUFFER, target)
        gl.viewport(0, 0, uniforms.coarse[0], uniforms.coarse[1])
        cloudProgram.use(uniforms)
        gl.drawArrays(gl.TRIANGLES, 0, 3)

        gl.bindFramebuffer(gl.FRAMEBUFFER, null)
        gl.viewport(0, 0, view[0], view[1])
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
        skyProgram.use(uniforms)
        gl.drawArrays(gl.TRIANGLES, 0, 3)

        gl.enable(gl.DEPTH_TEST)
        noteProgram.use(uniforms)
        for (const items of solids) items.draw()

        gl.disable(gl.DEPTH_TEST)
        gl.enable(gl.BLEND)
        if (ribbon.indices) {
          // The path of a sung note can turn a ribbon over.
          gl.disable(gl.CULL_FACE)
          trailProgram.use(uniforms)
          gl.bindVertexArray(ribbons)
          gl.drawElements(gl.TRIANGLES, ribbon.indices, gl.UNSIGNED_SHORT, 0)
          gl.enable(gl.CULL_FACE)
        }
        haloProgram.use(uniforms)
        glows.draw()
        clockProgram.use(uniforms)
        gl.bindVertexArray(empty)
        gl.drawArrays(gl.TRIANGLES, 0, clockSides * 3)
      },
      dispose() {
        gl.bindVertexArray(null)
        arrays.forEach((array) => gl.deleteVertexArray(array))
        buffers.forEach((item) => gl.deleteBuffer(item))
        for (const { program } of [
          cloudProgram,
          skyProgram,
          noteProgram,
          trailProgram,
          haloProgram,
          clockProgram,
        ])
          gl.deleteProgram(program)
        gl.deleteFramebuffer(target)
        gl.deleteTexture(texture)
      },
    }
  }
  let stage = build()
  stage.resize()

  let power = 0,
    warmth = 0
  let angle = 0,
    cos = 1,
    sin = 0
  const place: Place = (shape, id, x, y, distance, w, h, depth, turn, hex, shine, tilt = 0) => {
    const items =
      shape === "key"
        ? distantKeys && distance > 15
          ? distantKeys
          : keys
        : distantDiscs && distance > 13
          ? distantDiscs
          : discs
    if (items.count >= items.capacity) return
    const flash = shine * power
    if (turn !== angle) {
      angle = turn
      cos = Math.cos(turn)
      sin = Math.sin(turn)
    }
    const cosTilt = Math.cos(tilt)
    const sinTilt = Math.sin(tilt)
    const r = (hex >> 16) / 255,
      g = ((hex >> 8) & 255) / 255,
      b = (hex & 255) / 255
    const arp = id === "arp"
    const data = items.data
    let o = items.count++ * 15
    data[o++] = x
    data[o++] = y
    data[o++] = -distance
    data[o++] = arp ? r * 1.14 : r + flash * 0.14
    data[o++] = arp ? g * 1.23 : g + flash * 0.18
    data[o++] = arp ? b * 0.91 : b + flash * 0.24
    data[o++] = cos * w
    data[o++] = cosTilt * sin * w
    data[o++] = sinTilt * sin * w
    data[o++] = -sin * h
    data[o++] = cosTilt * cos * h
    data[o++] = sinTilt * cos * h
    data[o++] = 0
    data[o++] = -sinTilt * depth
    data[o++] = cosTilt * depth
    if (halos.count >= halos.capacity || distance > 22 || (shine < 0.07 && distance > 9)) return
    const hot =
      flash * (id === "drums" ? 0.4 : id === "lead" ? 0.28 : id === "percussion" ? 0.39 : 0.49) + 0.013
    const wide = id === "bass" || id === "lead"
    const light = halos.data
    let p = halos.count++ * 7
    light[p++] = x
    light[p++] = y
    light[p++] = -distance
    light[p++] = wide ? 4.7 : 3.48
    light[p++] = (0.32 + warmth * 0.78) * hot
    light[p++] = (0.68 + g * 0.31) * hot
    light[p++] = (1.13 - warmth * 0.34) * hot
  }
  function resize(w: number, h: number, ratio: number) {
    uniforms.size = [(canvas.width = Math.floor(w * ratio)), (canvas.height = Math.floor(h * ratio))]
    view = [Math.round(w * ratio), Math.round(h * ratio)]
    aspect = w / h
    uniforms.lens[0] = focus / aspect
    uniforms.lens[1] = focus
    uniforms.coarse = [Math.min(1024, Math.max(2, Math.round(240 * aspect))), 240]
    stage.resize()
  }
  function draw(frame: Frame) {
    if (gl.isContextLost()) return
    const { time, pulse, project, performance, mic } = frame
    const beat = mod(frame.beat, loopBeats(project.song))
    power = frame.power
    const light = lighting(project.song, beat, time, power)
    warmth = uniforms.warmth = light.warmth
    uniforms.drift = light.drift
    uniforms.phase = light.phase
    uniforms.glint = light.glint
    // Rotations common to every pixel. A positive angle turns against the
    // sign of the sine in cos(n * angle + turn).
    uniforms.facing = [Math.cos(light.glint), Math.sin(light.glint)]
    const spark = light.spin * 2 - 0.54
    const gleam = light.spin * 3 + 1.2
    const key = light.phase * 2 * Math.PI
    uniforms.sparkTurn = [Math.cos(spark), -Math.sin(spark)]
    uniforms.gleamTurn = [Math.cos(gleam), -Math.sin(gleam)]
    uniforms.keyTurn = [Math.cos(key), -Math.sin(key)]
    uniforms.beat = beat
    uniforms.pulse = pulse
    uniforms.power = power
    uniforms.bass = performance.bass.length || frame.preview?.target === "bass" ? 1 : 0
    uniforms.mic = mic
    keys.count = discs.count = halos.count = 0
    if (distantKeys && distantDiscs) distantKeys.count = distantDiscs.count = 0
    trails.begin(power)
    drawField(project, performance, beat, aspect, place, frame.preview, trails.add)
    stage.render()
  }
  function lost(event: Event) {
    // Without this the browser never restores the context.
    event.preventDefault()
  }
  function restored() {
    stage = build()
    stage.resize()
  }
  canvas.addEventListener("webglcontextlost", lost)
  canvas.addEventListener("webglcontextrestored", restored)
  function dispose() {
    canvas.removeEventListener("webglcontextlost", lost)
    canvas.removeEventListener("webglcontextrestored", restored)
    stage.dispose()
  }
  return { resize, draw, dispose }
}
