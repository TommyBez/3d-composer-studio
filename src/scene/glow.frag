in vec2 at;
flat in vec3 tone;
out vec4 color;

void main() {
  float fall = max(0., 1. - dot(at, at));
  fall *= fall;
  float heart = fall * fall;
  color = vec4(tone * (.17 * fall + .33 * heart * heart) + dither(), 1.);
}
