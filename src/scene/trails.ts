import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  DynamicDrawUsage,
  Mesh,
  ShaderMaterial,
} from "three"
import { leadPath, zPerBeat, type Trail } from "./field.ts"
import { clamp } from "../music/theory.ts"

const capacity = 12
const steps = 48
const vertices = (steps + 1) * 2

// One continuous translucent ribbon per held note. Its far edge travels
// towards the listener as the note expires. Recycle the same GPU buffers.
export function lightTrails() {
  const geometry = new BufferGeometry()
  const position = new BufferAttribute(new Float32Array(capacity * vertices * 3), 3).setUsage(
    DynamicDrawUsage,
  )
  const beam = new BufferAttribute(new Float32Array(capacity * vertices * 4), 4).setUsage(DynamicDrawUsage)
  const indices = []
  for (let n = 0; n < capacity; n++)
    for (let i = 0; i < steps; i++) {
      const a = vertices * n + i * 2
      indices.push(a, a + 1, a + 2, a + 2, a + 1, a + 3)
    }
  geometry.setIndex(indices)
  geometry.setAttribute("position", position)
  geometry.setAttribute("beam", beam)
  const material = new ShaderMaterial({
    transparent: true,
    blending: AdditiveBlending,
    depthWrite: false,
    depthTest: false,
    side: DoubleSide,
    vertexShader: `
      attribute vec4 beam;
      varying vec4 strip;
      void main(){
        strip=beam;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
    fragmentShader: `
      varying vec4 strip;
      void main(){
        float x=abs(strip.x);
        float y=strip.y;
        float cap=smoothstep(.02,.35,y);
        float d=length(vec2(x,.48*cap));
        float edge=d-.37;
        float outside=exp(-d*d*3.)*(1.-smoothstep(.76,1.,d));
        float rim=exp(-edge*edge*720.);
        float core=(1.-smoothstep(.33,.405,d));
        float light=(.42*core+rim*.65+outside*.31)*strip.z;
        vec3 ice=vec3(.60,.90,1.);
        vec3 lilac=vec3(1.,.89,.94);
        gl_FragColor=vec4(mix(lilac,ice,strip.w)*light,1.);
      }`,
  })
  material.forceSinglePass = true
  const mesh = new Mesh(geometry, material)
  mesh.frustumCulled = false
  mesh.renderOrder = 1
  let count = 0
  let power = 0
  function begin(strength: number) {
    count = 0
    power = strength
  }
  const add: Trail = (id, note, z, fit, energy) => {
    if (count === capacity || energy * power < 0.01) return
    const bass = id === "bass"
    const length = bass ? 4.1 : note.length * zPerBeat
    const start = Math.max(4.3, z - (bass ? 2.45 : 0.86))
    const end = Math.min(start + 15, z + length + 0.51)
    if (end < start + 0.05) return
    const y = bass ? -3.69 : 3.92
    const width = (bass ? 2.68 : 1.04) * fit
    const first = count++ * vertices
    for (let i = 0; i <= steps; i++) {
      const along = i / steps
      const depth = start + along * (end - start)
      const portion = clamp((depth - z) / length, 0, 1)
      const x = bass ? 0 : leadPath(note, portion) * fit
      const fade = clamp((depth - start) * 1.6, 0, 1)
      const gain = energy * power * fade * (bass ? 0.68 : 0.84)
      const v = first + i * 2
      position.setXYZ(v, x - width, y, -depth)
      position.setXYZ(v + 1, x + width, y, -depth)
      // Taper only the very end, in world units independent of note length.
      const tip = 0.36 - (end - depth) * 0.3
      beam.setXYZW(v, -1, tip, gain, bass ? 1 : 0)
      beam.setXYZW(v + 1, 1, tip, gain, bass ? 1 : 0)
    }
  }
  function finish() {
    geometry.setDrawRange(0, count * steps * 6)
    if (count) position.needsUpdate = beam.needsUpdate = true
  }
  function dispose() {
    material.dispose()
    geometry.dispose()
  }
  return { mesh, begin, add, finish, dispose }
}
