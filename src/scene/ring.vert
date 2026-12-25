// The ring where the music sounds. In front of each lane it has a tint of its
// track, and shines with it. The arc of the track in hand has its full colour.
uniform float where;
uniform float light;
uniform vec3 core;
// The angle of a lane, half of its width, how much it sounds, and whether it is
// the one in hand.
uniform vec4 lanes[32];
uniform vec3 colors[32];
uniform int count;
out float edge;
out float thick;
out vec3 tone;
flat out float pixel;

const float wide = .3;

void main() {
  float z = ring + where * perBeat;
  float turn = float(gl_VertexID >> 1) / 128. * 6.2831853;
  edge = (gl_VertexID & 1) == 0 ? wide : -wide;
  pixel = pixelAt(z);
  thick = .9 * thin();
  tone = mix(core, vec3(1.), .55) * light;
  vec3 sound = vec3(0.);
  for (int i = 0; i < count; i++) {
    float away = abs(mod(turn - lanes[i].x + 3.1415927, 6.2831853) - 3.1415927) / lanes[i].y;
    float here = smoothstep(1.25, .6, away);
    float marked = here * lanes[i].w;
    thick += marked * .6 * thin();
    tone = mix(tone, colors[i] * mix(light * 2., .95, marked), here * mix(.25, 1., marked));
    sound += colors[i] * here * lanes[i].z;
  }
  tone += sound;
  gl_Position = vec4(project(vec2(cos(turn), sin(turn)) * (radius + edge), z), 0., 1.);
}
