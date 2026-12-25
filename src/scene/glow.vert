// The light that a sounding note spills around itself.
layout(location = 0) in vec4 span;
layout(location = 1) in vec4 form;
layout(location = 2) in vec4 voice;
uniform float view;
uniform float beat;
uniform float seconds;
uniform float power;
uniform float fade;
out vec2 at;
flat out vec3 tone;

void main() {
  float energy = glowing((beat - voice.x) * seconds, (voice.y - voice.x) * seconds) * voice.z * power * fade;
  // Of a note made of many slabs, only the one that is on the ring.
  bool here = beat >= span.x && (beat < span.x + span.y || (int(form.w) & 2) == 0);
  // A stroke takes its light along for a while.
  float along = clamp((beat - span.x) / span.y, 0., 1.);
  float z = ring + (mix(span.x, span.x + span.y, along) - view) * perBeat;
  energy *= smoothstep(-past * .7, 0., z - ring);
  if (!here || energy < .015) {
    gl_Position = vec4(2.);
    return;
  }
  float angle = mix(span.z, span.w, along);
  float size = .95 + 1.5 * mix(form.x, form.y, along);
  tone = unpack(voice.w) * energy;
  at = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2. - 1.;
  gl_Position = vec4(project(vec2(cos(angle), sin(angle)) * (radius - form.z * .5) + at * size, z), 0., 1.);
}
