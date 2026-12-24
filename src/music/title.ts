import type { Project, Song } from "./session.ts"
import { keyName } from "./theory.ts"

function keyOf({ progression }: Song) {
  const key = keyName(progression[0])
  return key.endsWith("m") ? key.slice(0, -1) + " minor" : key + " major"
}

// "House in A minor": what a song is, whatever its name.
export const kindOf = (song: Song) =>
  song.style === "Free" ? keyOf(song) : song.style + " in " + keyOf(song)

// A song without a name is called after its style and key.
export const titleOf = ({ name, song }: Pick<Project, "name" | "song">) =>
  name ?? (song.style === "Free" ? "Song in " : "") + kindOf(song)
