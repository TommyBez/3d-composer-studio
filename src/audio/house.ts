import { masterParams, roleOf, type Master, type Role, type Song, type TrackId } from "../music/session.ts"

// The sound of the house: what every knob of a song means to the desk. The
// numbers of a part and of an instrument are in timbres.ts, all the others here.
export const house = {
  // How far the equalizer of a channel and the tone of the finishing go, in dB.
  band: 12,
  tone: 6,
  // The low-pass of a channel, closed, and the octaves it opens by. Above the
  // last frequency there is nothing to hear, nor to take away.
  cutoff: { hz: 260, octaves: 7.35, open: 20000 },
  // Chorus and phaser move more with the motion of the sound.
  chorus: { still: 0.47, moving: 1.06 },
  phaser: { still: 0.6, moving: 0.8, organ: 0.93, keys: 0.48 },
  // The phaser brings the organ forward.
  phased: 0.87,
  // Players beyond the usual eight turn the sum down by this power of the load.
  crowd: 0.6,
  // How much deeper than its own fader the voice pushes the backing.
  voice: 1.2,
  // The delay answers on the other side after this many beats.
  answer: 0.5,
  // The most that an echo repeats itself while the song is stopped.
  fading: 0.7,
  drumGlue: 0.3,
  // From one end of the knob to the other, in dB before the limiter.
  loudness: { least: 0, most: 9 },
  // The highest true peak that leaves the desk, in dBTP.
  ceiling: -1,
  click: 0.16,
}

// The compressor of a channel has one knob. It lowers the threshold until the
// typical note loses so many dB, and the ratio grows with it.
export const compression = {
  reduction: (amount: number) => amount * (5 + 4 * amount),
  ratio: (amount: number) => 1 + 3 * amount,
  knee: 6,
}

// How much a part is compressed and saturated until somebody decides otherwise.
const parts: Record<Role, { comp: number; drive: number }> = {
  harmony: { comp: 0.18, drive: 0.08 },
  bass: { comp: 0.35, drive: 0.2 },
  piano: { comp: 0.25, drive: 0 },
  arp: { comp: 0.18, drive: 0 },
  percussion: { comp: 0.2, drive: 0.05 },
  lead: { comp: 0.25, drive: 0.05 },
  drums: { comp: 0.35, drive: 0.15 },
  // The voice arrives already compressed by its own channel.
  vocal: { comp: 0.18, drive: 0 },
}
export const compOf = (s: Song, id: TrackId) => s.tracks[id].comp ?? parts[roleOf(id)].comp
export const driveOf = (s: Song, id: TrackId) => s.tracks[id].drive ?? parts[roleOf(id)].drive

const finishing: Required<Master> = {
  low: 0.5,
  mid: 0.5,
  high: 0.5,
  glue: 0.4,
  warmth: 0.25,
  width: 0.5,
  loudness: 0.24,
}
export function masterOf({ master }: Song) {
  const all = { ...finishing }
  for (const param of masterParams) all[param] = master?.[param] ?? all[param]
  return all
}
