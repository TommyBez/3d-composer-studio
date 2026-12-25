// Less than one step of colour, or the gradients of a dark picture show their
// bands. It stays where it is, so that it does not flicker or trouble a video.
float dither() {
  return (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))) - .5) / 255.;
}
