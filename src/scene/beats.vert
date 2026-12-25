// A circle around the tunnel for each beat, brighter for each bar, and more for
// the one where the loop starts again. Far away only the bars can be told apart.
uniform float view;
uniform float loop;
uniform float every;
uniform float first;
uniform float fade;
uniform float segments;
uniform vec3 core;
out float edge;
flat out float thick;
flat out vec4 tone;

void main() {
  float at = (first + float(gl_InstanceID)) * every;
  float z = ring + (at - view) * perBeat;
  float ahead = z - ring;
  bool bar = mod(at, 4.) == 0.;
  if (z < 3. || ahead > horizon || (bar && every == 1.)) {
    gl_Position = vec4(2.);
    return;
  }
  float seen = ahead > 0. ? smoothstep(horizon, horizon * .7, ahead) / (1. + ahead * .09) : exp(ahead * .5);
  tone = vec4(mix(core, vec3(1.), .4), (mod(at, loop) == 0. ? .5 : bar ? .34 : .11) * seen * fade);
  thick = (bar ? 1.5 : 1.) * thin();
  edge = (thick * .5 + 1.) * ((gl_VertexID & 1) == 0 ? 1. : -1.);
  float turn = float(gl_VertexID >> 1) / segments * 6.2831853;
  gl_Position = vec4(project(vec2(cos(turn), sin(turn)) * (radius + edge * pixelAt(z)), z), 0., 1.);
}
