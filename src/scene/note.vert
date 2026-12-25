// A slab on the wall: the face towards the camera, then the one towards the
// axis, until its end. Nothing else of it can be seen from inside the tunnel.
layout(location = 0) in vec4 span;
layout(location = 1) in vec4 form;
layout(location = 2) in vec4 voice;
uniform float view;
uniform float beat;
uniform float seconds;
uniform float power;
out vec4 at;
flat out vec4 shape;
flat out vec4 tone;

void main() {
  float z0 = ring + (span.x - view) * perBeat;
  float length = span.y * perBeat;
  float z1 = z0 + length;
  if (z1 < ring - past || z0 > ring + horizon) {
    gl_Position = vec4(2.);
    return;
  }
  float rise = form.z;
  int joined = int(form.w);
  float corner = fract(form.w) * min(min(form.x, form.y), (length + rise) * .5);
  shape = vec4(length, rise, (joined & 1) == 0 ? corner : -1., (joined & 2) == 0 ? corner : -1.);
  tone = vec4(unpack(voice.w),
    glowing((beat - voice.x) * seconds, (voice.y - voice.x) * seconds) * voice.z * power);

  // One more pixel all around, for the edges to be smooth.
  int row = gl_VertexID >> 1;
  bool last = row == 2;
  float z = max(last ? z1 : z0, ring - past);
  float pixel = pixelAt(z);
  if (last && (joined & 2) == 0) z += z * pixel / (radius - rise);
  float wide = last ? form.y : form.x;
  float angle = last ? span.w : span.z;
  float across = (wide + pixel) * ((gl_VertexID & 1) == 0 ? -1. : 1.);
  vec2 up = vec2(cos(angle), sin(angle));
  vec2 p = up * (row == 0 ? radius + pixel : radius - rise) + vec2(-up.y, up.x) * across;
  at = vec4(across, row == 0 ? -rise - pixel : z - z0, wide, z - ring);
  gl_Position = vec4(project(p, z) * z, 0., z);
}
