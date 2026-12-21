import {
  AdditiveBlending,
  BoxGeometry,
  Color,
  DynamicDrawUsage,
  InstancedMesh,
  Mesh,
  Object3D,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  Vector2,
  WebGLRenderer,
} from "three"
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js"
import sky from "./sky.frag?raw"
import rings from "./rings.frag?raw"
import vertexShader from "./notes.vert?raw"
import fragmentShader from "./notes.frag?raw"
import { lighting } from "./light.ts"
import { lightTrails } from "./trails.ts"
import { loopBeats } from "../music/session.ts"
import { mod } from "../music/theory.ts"
import { drawField, type Place } from "./field.ts"
import type { Frame, Renderer } from "./view.ts"

const quad = "varying vec2 point; void main(){point=uv; gl_Position=vec4(position.xy,0.,1.);}"
const haloVertex =
  "varying vec2 p; varying vec3 tint; void main(){p=position.xy; tint=instanceColor; gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.);}"
const haloFragment =
  "varying vec2 p; varying vec3 tint; void main(){ float r=dot(p,p); gl_FragColor=vec4(tint*(exp(-r*22.)*.28+exp(-r*143.)*.64+exp(-r*690.)*.8),1.); }"

export function webgl(
  canvas: HTMLCanvasElement,
  context: WebGL2RenderingContext,
  software = false,
): Renderer {
  const renderer = new WebGLRenderer({
    canvas,
    context,
    alpha: false,
    antialias: !software,
    powerPreference: "high-performance",
  })
  const camera = new PerspectiveCamera(64, 1, 0.22, 148)
  const scene = new Scene()
  const uniforms = {
    warmth: { value: 0 },
    drift: { value: 0 },
    phase: { value: 0 },
    glint: { value: 0 },
    spinOffset: { value: 0 },
    beat: { value: 0 },
    pulse: { value: 0 },
    power: { value: 0 },
    bass: { value: 0 },
    mic: { value: 0 },
    size: { value: new Vector2(1, 1) },
  }
  const screen = new PlaneGeometry(2, 2)
  function layer(shader: string, order: number) {
    const mesh = new Mesh(
      screen,
      new ShaderMaterial({
        vertexShader: quad,
        fragmentShader: shader,
        uniforms,
        transparent: order > 0,
        depthWrite: false,
        depthTest: false,
        ...(order > 0 ? { blending: AdditiveBlending } : {}),
      }),
    )
    mesh.frustumCulled = false
    mesh.renderOrder = order
    scene.add(mesh)
    return mesh
  }
  const trails = lightTrails()
  scene.add(trails.mesh)
  const background = layer(sky, -1)
  const overlay = layer(rings, 3)
  const material = new ShaderMaterial({ uniforms, vertexShader, fragmentShader })
  const haloMaterial = new ShaderMaterial({
    vertexShader: haloVertex,
    fragmentShader: haloFragment,
    transparent: true,
    blending: AdditiveBlending,
    depthWrite: false,
    depthTest: false,
  })
  const meshes = {
    key: new InstancedMesh(new RoundedBoxGeometry(1, 1, 1, 1, 0.113), material, 1200),
    disc: new InstancedMesh(new SphereGeometry(0.5, software ? 12 : 18, software ? 8 : 12), material, 1250),
    halo: new InstancedMesh(new PlaneGeometry(1, 1), haloMaterial, 140),
    ...(software
      ? {
          distantKeys: new InstancedMesh(new BoxGeometry(1, 1, 1), material, 1200),
          distantDiscs: new InstancedMesh(new SphereGeometry(0.5, 7, 5), material, 1250),
        }
      : {}),
  }
  const batches = Object.values(meshes)
  for (const mesh of batches) {
    mesh.frustumCulled = false
    mesh.instanceMatrix.setUsage(DynamicDrawUsage)
    mesh.setColorAt(0, new Color(1, 1, 1))
    mesh.instanceColor!.setUsage(DynamicDrawUsage)
    scene.add(mesh)
  }
  meshes.halo.renderOrder = 2
  const transform = new Object3D()
  const ink = new Color()
  let power = 0,
    warmth = 0
  const place: Place = (shape, id, x, y, distance, w, h, depth, angle, hex, shine, tilt = 0) => {
    const mesh =
      distance > 15 && shape === "key" && meshes.distantKeys
        ? meshes.distantKeys
        : distance > 13 && shape === "disc" && meshes.distantDiscs
          ? meshes.distantDiscs
          : meshes[shape]
    if (mesh.count >= mesh.instanceMatrix.count) return
    const flash = shine * power
    transform.position.set(x, y, -distance)
    transform.scale.set(w, h, depth)
    transform.rotation.set(tilt, 0, angle)
    transform.updateMatrix()
    mesh.setMatrixAt(mesh.count, transform.matrix)
    const r = (hex >> 16) / 255,
      g = ((hex >> 8) & 255) / 255,
      b = (hex & 255) / 255
    if (id === "arp") ink.setRGB(r * 1.14, g * 1.23, b * 0.91)
    else ink.setRGB(r + flash * 0.14, g + flash * 0.18, b + flash * 0.24)
    mesh.setColorAt(mesh.count++, ink)
    const halo = meshes.halo
    if (halo.count >= halo.instanceMatrix.count || distance > 22 || (shine < 0.07 && distance > 9)) return
    const hot =
      flash * (id === "drums" ? 0.4 : id === "lead" ? 0.28 : id === "percussion" ? 0.39 : 0.49) + 0.013
    const wide = id === "bass" || id === "lead"
    const size = wide ? 4.7 : 3.48
    transform.scale.set(size, size, 1)
    transform.rotation.set(0, 0, 0)
    transform.updateMatrix()
    halo.setMatrixAt(halo.count, transform.matrix)
    ink.setRGB((0.32 + warmth * 0.78) * hot, (0.68 + g * 0.31) * hot, (1.13 - warmth * 0.34) * hot)
    halo.setColorAt(halo.count++, ink)
  }
  function resize(w: number, h: number, ratio: number) {
    renderer.setPixelRatio(ratio)
    renderer.setSize(w, h, false)
    renderer.getDrawingBufferSize(uniforms.size.value)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
  }
  function draw(frame: Frame) {
    const { time, pulse, project, performance, mic } = frame
    const beat = mod(frame.beat, loopBeats(project.song))
    power = frame.power
    const light = lighting(project.song, beat, time, power)
    warmth = uniforms.warmth.value = light.warmth
    uniforms.drift.value = light.drift
    uniforms.phase.value = light.phase
    uniforms.glint.value = light.glint
    uniforms.spinOffset.value = light.spin
    uniforms.beat.value = beat
    uniforms.pulse.value = pulse
    uniforms.power.value = power
    uniforms.bass.value = performance.bass.length || frame.preview?.target === "bass" ? 1 : 0
    uniforms.mic.value = mic
    for (const mesh of batches) mesh.count = 0
    trails.begin(power)
    drawField(project, performance, beat, camera.aspect, place, frame.preview, trails.add)
    trails.finish()
    for (const mesh of batches) {
      mesh.instanceMatrix.needsUpdate = true
      mesh.instanceColor!.needsUpdate = true
    }
    renderer.render(scene, camera)
  }
  function dispose() {
    for (const mesh of batches) {
      mesh.dispose()
      mesh.geometry.dispose()
    }
    for (const mat of [material, haloMaterial, background.material, overlay.material]) mat.dispose()
    trails.dispose()
    screen.dispose()
    renderer.dispose()
  }
  return { resize, draw, dispose }
}
