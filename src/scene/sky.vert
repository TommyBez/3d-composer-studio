// Only as large as the light: the rest of the frame is the colour of the page.
uniform float reach;
out vec2 at;

void main() {
  float end = ring + horizon;
  float turn = float(gl_VertexID >> 1) / 24. * 3.1415927;
  // A strip across a circle, from one side to the other.
  vec2 p = vec2(-cos(turn), sin(turn) * ((gl_VertexID & 1) == 0 ? 1. : -1.)) * reach * 1.01;
  at = p;
  vec2 middle = camera * focus * (1. / ring - 1. / end);
  gl_Position = vec4((middle + p) * vec2(halfSize.y / halfSize.x, 1.), 0., 1.);
}
