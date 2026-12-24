import { masterParams, roleOf, type Master, type Role, type Song, type TrackId } from "../music/session.ts"

// How much a part is compressed and saturated until somebody decides otherwise.
const parts: Record<Role, { comp: number; drive: number }> = {
  harmony: { comp: 0.15, drive: 0.08 },
  bass: { comp: 0.45, drive: 0.2 },
  piano: { comp: 0.25, drive: 0 },
  arp: { comp: 0.15, drive: 0 },
  percussion: { comp: 0.2, drive: 0.05 },
  lead: { comp: 0.25, drive: 0.05 },
  drums: { comp: 0.35, drive: 0.15 },
  // The voice arrives already compressed by its own channel.
  vocal: { comp: 0.15, drive: 0 },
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
  loudness: 0.4,
}
export function masterOf({ master }: Song) {
  const all = { ...finishing }
  for (const param of masterParams) all[param] = master?.[param] ?? all[param]
  return all
}
