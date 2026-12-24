import { leadPath, zPerBeat, type Trail } from "./field.ts"
import { clamp } from "../music/theory.ts"

const capacity = 32
const steps = 48
const vertices = (steps + 1) * 2
// Position, then the coordinates and light of the strip.
const stride = 7

export const trailVertex = `
  layout(location=0) in vec3 position;
  layout(location=1) in vec4 beam;
  out vec4 strip;
  void main(){
    strip=beam;
    gl_Position=project(position);
  }`
export const trailFragment = `
  in vec4 strip;
  out vec4 result;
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
    result=vec4(mix(lilac,ice,strip.w)*light,1.);
  }`

// One continuous translucent ribbon per held note. Its far edge travels
// towards the listener as the note expires. Recycle the same buffers.
export function lightTrails() {
  const data = new Float32Array(capacity * vertices * stride)
  const indices = new Uint16Array(capacity * steps * 6)
  for (let n = 0, at = 0; n < capacity; n++)
    for (let i = 0; i < steps; i++, at += 6) {
      const a = vertices * n + i * 2
      indices.set([a, a + 1, a + 2, a + 2, a + 1, a + 3], at)
    }
  let count = 0
  let power = 0
  function begin(strength: number) {
    count = 0
    power = strength
  }
  const add: Trail = (lane, note, z, fit, strength) => {
    const energy = strength * lane.glow
    if (count === capacity || energy * power < 0.01) return
    const bass = lane.role === "bass"
    const length = bass ? 4.1 : note.length * zPerBeat
    z += lane.back
    const start = Math.max(4.3, z - (bass ? 2.45 : 0.86))
    const end = Math.min(start + 15, z + length + 0.51)
    if (end < start + 0.05) return
    const y = ((bass ? -3.69 : 3.92) + lane.y) * lane.out
    const width = (bass ? 2.68 * lane.span : 1.04) * fit
    let o = count++ * vertices * stride
    for (let i = 0; i <= steps; i++) {
      const along = i / steps
      const depth = start + along * (end - start)
      const portion = clamp((depth - z) / length, 0, 1)
      const x = ((bass ? 0 : leadPath(note, portion) * lane.span) + lane.x) * lane.out * fit
      const fade = clamp((depth - start) * 1.6, 0, 1)
      const gain = energy * power * fade * (bass ? 0.68 : 0.84)
      // Taper only the very end, in world units independent of note length.
      const tip = 0.36 - (end - depth) * 0.3
      for (let side = -1; side < 2; side += 2) {
        data[o++] = x + side * width
        data[o++] = y
        data[o++] = -depth
        data[o++] = side
        data[o++] = tip
        data[o++] = gain
        data[o++] = bass ? 1 : 0
      }
    }
  }
  return {
    data,
    indices,
    stride,
    begin,
    add,
    used: () => ({ floats: count * vertices * stride, indices: count * steps * 6 }),
  }
}
