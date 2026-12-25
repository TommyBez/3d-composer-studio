import type { TrackId } from "../music/session.ts"

// What the desk measures while a view is watching. The object never changes:
// read it in a frame loop, not in a render.
export type Meters = {
  // Peak after the fader and compression, both in dB, of every track that sounds.
  tracks: Map<TrackId, { peak: number; reduction: number }>
  // Peaks of the output since the last update, as amplitudes.
  left: number
  right: number
  // What limiter and bus compressor take away, in dB.
  limiter: number
  glue: number
  // LUFS, as in EBU R 128: over 400 ms, over 3 s and since playback started.
  momentary: number
  short: number
  integrated: number
  // The highest true peak since playback started, in dBTP.
  truePeak: number
  // From -1, out of phase, to 1, mono.
  correlation: number
}

export const silence = (): Meters => ({
  tracks: new Map(),
  left: 0,
  right: 0,
  limiter: 0,
  glue: 0,
  momentary: -Infinity,
  short: -Infinity,
  integrated: -Infinity,
  truePeak: -Infinity,
  correlation: 1,
})
