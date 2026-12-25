// An eclipse: the light is behind the end of the tunnel, and falls on its wall.
uniform vec3 core;
uniform vec3 deep;
uniform float level;
uniform float reach;
in vec2 at;
out vec4 color;

void main() {
  float size = radius * focus / (ring + horizon);
  float d = length(at);
  float wall = clamp((reach - d) / (reach - size), 0., 1.);
  float falls = wall * wall;
  falls *= falls * wall;
  float away = max(0., d - size) * 34. / focus;
  vec3 light = core * (.55 / (1. + away * away)) * wall + deep * falls * .46;
  light = mix(light, deep * .06, clamp((size - d) * halfSize.y + .5, 0., 1.));
  color = vec4(vec3(8., 8., 10.) / 255. + light * level + dither(), 1.);
}
