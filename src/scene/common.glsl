// Half of the frame in pixels, how much the lens enlarges, and where the camera
// is with respect to the axis of the tunnel. The frame follows the ring, which
// stays in the middle: it is the rest that turns around it.
uniform vec2 halfSize;
uniform float focus;
uniform vec2 camera;

vec2 project(vec2 p, float z) {
  return (p / z + camera * (1. / ring - 1. / z)) * focus * vec2(halfSize.y / halfSize.x, 1.);
}
// How large a pixel is, that far from the camera.
float pixelAt(float z) {
  return z / (focus * halfSize.y);
}
// How wide a thin line is, in pixels. On a sharp screen, or in a large video, one
// alone could hardly be seen.
float thin() {
  return max(1., sqrt(halfSize.y / 450.));
}
// How bright a note is, this many seconds after it started. One that is held
// for no time is a stroke, and only decays.
float glowing(float t, float held) {
  if (t < 0.) return 0.;
  float level = held > 0. ? .5 + .5 * exp(-t * 4.) : exp(-t * 6.5);
  return level * exp(-max(0., t - held) * 9.);
}
vec3 unpack(float color) {
  int c = int(color);
  return vec3(c >> 16, (c >> 8) & 255, c & 255) / 255.;
}
