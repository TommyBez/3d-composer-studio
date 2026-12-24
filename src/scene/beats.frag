in float edge;
flat in float thick;
flat in vec4 tone;
out vec4 color;

void main() {
  float cover = clamp(thick * .5 + .5 - abs(edge), 0., 1.) * tone.a;
  color = vec4(tone.rgb * cover, cover);
}
