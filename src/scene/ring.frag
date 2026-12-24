in float edge;
in float thick;
in vec3 tone;
flat in float pixel;
out vec4 color;

void main() {
  float away = abs(edge);
  float halo = max(0., 1. - away / .3);
  color = vec4(tone * (clamp(thick + .5 - away / pixel, 0., 1.) * .85 + halo * halo * halo * .16) + dither(), 1.);
}
