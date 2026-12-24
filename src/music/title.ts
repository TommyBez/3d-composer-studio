import { isNewProject, type Project, type Song } from "./session.ts"
import { keyName } from "./theory.ts"

function keyOf({ progression }: Song) {
  const key = keyName(progression[0])
  return key.endsWith("m") ? key.slice(0, -1) + " minor" : key + " major"
}

// "House in A minor": what a song is, whatever its name.
export const kindOf = (song: Song) =>
  song.style === "Free" ? keyOf(song) : song.style + " in " + keyOf(song)

// A song without a name is called after its style and key, once it has some.
export function titleOf({ name, song }: Pick<Project, "name" | "song">) {
  if (name) return name
  if (isNewProject({ song })) return "Untitled song"
  return (song.style === "Free" ? "Song in " : "") + kindOf(song)
}

export type Titled = { id: string; name?: string; title: string }
// Songs without a name may be called the same: from the second on they get a
// number, in the order in which they were begun.
export function tellApart(songs: Titled[]) {
  const taken = new Set(songs.flatMap(({ name }) => name ?? []))
  const titles = new Map<string, string>()
  for (const { id, name, title } of songs.toSorted((a, b) => (a.id < b.id ? -1 : 1))) {
    let own = title
    for (let n = 2; !name && taken.has(own); n++) own = title + " " + n
    taken.add(own)
    titles.set(id, own)
  }
  return titles
}

// File systems refuse some characters.
export const fileTitle = (title: string, otherwise = "Untitled song") =>
  title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").trim() || otherwise
