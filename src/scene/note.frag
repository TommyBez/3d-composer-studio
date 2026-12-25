uniform float where;
uniform float fade;
// Across and along, half of the width, and how far from the ring.
in vec4 at;
flat in vec4 shape;
flat in vec4 tone;
out vec4 color;

void main() {
  float wide = at.z;
  float middle = (shape.x - shape.y) * .5;
  float tall = (shape.x + shape.y) * .5;
  // Distance from the outline, on the slab as if it were unfolded. An end that
  // goes on into the next slab has none.
  float corner = at.y > middle ? shape.w : shape.z;
  float round = max(corner, 0.);
  vec2 q = vec2(abs(at.x) - wide, corner < 0. ? -1. : abs(at.y - middle) - tall) + round;
  float d = min(max(q.x, q.y), 0.) + length(max(q, 0.)) - round;
  float pixel = max(fwidth(d), 1e-5);
  vec2 size = fwidth(at.xy);
  float cover = clamp(.5 - d / pixel, 0., 1.) * min(1., 2. * wide / size.x) * min(1., 2. * tall / size.y);

  // A dark glass with polished edges, whose front catches the light.
  float across = at.x / wide;
  across *= across;
  float light = mix(.92 + .25 * at.y / shape.y, .36 + .08 * across, clamp(at.y * 25. + .5, 0., 1.));
  float edge = max(0., 1. + d / max(.045, pixel * 1.8));
  float fold = max(0., 1. - abs(at.y) / max(.04, size.y));
  light = max(light, edge * edge * .85) + .4 * fold * fold;
  light *= .25 + .75 / (1. + max(0., at.w) * .075);
  // While it sounds it is full of light, hottest in the middle and on the ring.
  float away = at.w - where * perBeat;
  float near = 1. / (1. + away * away * .4);
  vec3 hot = mix(tone.rgb, vec3(1.), (.55 - .3 * across) * near);
  vec3 lit = mix(tone.rgb * light, hot, min(1., tone.a * (.35 + .65 * near)));
  float seen = clamp(1. + at.w / past, 0., 1.) * clamp((horizon - at.w) / (horizon * .3), 0., 1.);
  color = vec4(lit + dither(), 1.) * cover * seen * seen * fade;
}
