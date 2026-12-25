import { masterOf } from "../../../audio/house.ts"
import { masterParams, type Master, type Song } from "../../../music/session.ts"

// Places to start from. What a character leaves out stays as in every new song.
export const characters: readonly { name: string; sound: string; master: Master }[] = [
  { name: "Natural", sound: "Balanced and open. Nothing is pushed.", master: {} },
  {
    name: "Warm",
    sound: "Fuller lows, softer highs and a touch of tape.",
    master: { low: 0.62, high: 0.4, glue: 0.45, warmth: 0.55 },
  },
  {
    name: "Bright",
    sound: "Air and detail on top, lighter lows.",
    master: { low: 0.48, mid: 0.52, high: 0.68, glue: 0.35, warmth: 0.2, width: 0.55 },
  },
  {
    name: "Punchy",
    sound: "Firm lows, and a band that hits as one.",
    master: { low: 0.58, mid: 0.46, high: 0.56, glue: 0.65, warmth: 0.35, loudness: 0.5 },
  },
  {
    name: "Wide",
    sound: "The sides open up, the lows stay in the middle.",
    master: { low: 0.52, mid: 0.47, high: 0.58, glue: 0.35, width: 0.78 },
  },
  {
    name: "Loud",
    sound: "Dense and up front, for a loud playlist.",
    master: { low: 0.54, high: 0.55, glue: 0.6, warmth: 0.45, width: 0.55, loudness: 0.75 },
  },
]

// The character a song has, or none if its settings are somebody's own.
export function characterOf(song: Song) {
  const own = masterOf(song)
  return characters.find(({ master }) => {
    const all = masterOf({ ...song, master })
    return masterParams.every((param) => Math.abs(all[param] - own[param]) < 0.005)
  })
}

// All seven settings, so that nothing of the last character remains.
export const complete = (master: Master): Master =>
  Object.fromEntries(masterParams.map((param) => [param, master[param]]))
