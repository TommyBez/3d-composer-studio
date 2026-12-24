import { useEffect, useSyncExternalStore } from "react"
import { deleteSong, loadProject, savedSongs, type Saved } from "../../music/library.ts"
import { projectText } from "../../music/project.ts"
import { loopBeats, type Project, type Song } from "../../music/session.ts"
import { keyName, plural } from "../../music/theory.ts"
import type { Studio } from "../../studio.ts"
import { useApp, useStore, type Workspace } from "../workspace.ts"

export function keyOf({ progression }: Song) {
  const key = keyName(progression[0])
  return key.endsWith("m") ? key.slice(0, -1) + " minor" : key + " major"
}

// "House in A minor": what a song is, whatever its name.
export const kindOf = (song: Song) =>
  song.style === "Free" ? keyOf(song) : song.style + " in " + keyOf(song)

// A song without a name is called after its style and key.
export const titleOf = ({ name, song }: Pick<Project, "name" | "song">) =>
  name ?? (song.style === "Free" ? "Song in " : "") + kindOf(song)

const time = (song: Song) => {
  const seconds = Math.round((loopBeats(song) * 60) / song.bpm)
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0")
}
export const describe = ({ name, song, voice }: Saved) =>
  [
    name && kindOf(song),
    song.bpm + " BPM",
    plural(song.progression.length, "bar"),
    time(song),
    voice && "with a voice",
  ]
    .filter(Boolean)
    .join(" · ")

const minute = 60_000
const day = 24 * 60 * minute
export function ago(time: number, now = Date.now()) {
  const passed = now - time
  if (passed < minute) return "Just now"
  if (passed < 60 * minute) return Math.floor(passed / minute) + " min ago"
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(time).setHours(0, 0, 0, 0)) / day)
  if (days < 1) return Math.floor(passed / minute / 60) + " h ago"
  if (days < 2) return "Yesterday"
  if (days < 7) return days + " days ago"
  const sameYear = new Date(now).getFullYear() === new Date(time).getFullYear()
  return new Date(time).toLocaleDateString("en", {
    day: "numeric",
    month: "short",
    year: sameYear ? undefined : "numeric",
  })
}

// The songs of this browser as the page shows them, the latest first, and
// undefined until the store has answered.
let all: Saved[] | undefined
let aside: string[] = []
let view: { songs?: Saved[]; failed: boolean } = { failed: false }
const readers = new Set<() => void>()
function show(failed = view.failed) {
  view = { songs: all?.filter(({ id }) => !aside.includes(id)), failed }
  readers.forEach((changed) => changed())
}
function subscribe(changed: () => void) {
  readers.add(changed)
  return () => void readers.delete(changed)
}
async function read() {
  try {
    const songs = await savedSongs()
    // What has not changed stays the same object, and is not drawn again.
    all = songs.map((song) => all?.find((b) => b.id === song.id && b.changed === song.changed) ?? song)
    show(false)
  } catch {
    all = []
    show(true)
  }
}
export function useSongs() {
  const { studio: s } = useApp()
  const { saved, open } = useStore(s, (s) => ({ saved: s.saved, open: s.project.id }))
  useEffect(() => void read(), [saved, open])
  return useSyncExternalStore(subscribe, () => view)
}

// A song that is deleted disappears at once and leaves the store later: if
// somebody wants it back, it is where it was, with the date that it had.
export function putAside(id: string) {
  aside = [...aside, id]
  show()
}
export function putBack(ids: string[]) {
  aside = aside.filter((id) => !ids.includes(id))
  show()
}
export async function throwAway(ids: string[]) {
  remember(ids)
  const results = await Promise.allSettled(ids.map(deleteSong))
  remember([])
  const gone = ids.filter((_, i) => results[i].status === "fulfilled")
  all = all?.filter(({ id }) => !gone.includes(id))
  putBack(ids)
  if (gone.length < ids.length) throw new Error("A song could not be deleted.")
}

// A page that is being closed has no time to wait for the store: the next one
// finishes what it has left.
const place = "3d-composer-deleted"
function remember(ids: string[]) {
  try {
    if (ids.length) localStorage.setItem(place, JSON.stringify(ids))
    else localStorage.removeItem(place)
  } catch {
    // Storage may be blocked: a page that stays open does not need it.
  }
}
function remembered(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(place) ?? "[]")
    return Array.isArray(ids) ? ids.map(String) : []
  } catch {
    return []
  }
}
aside = remembered()
if (aside.length) void throwAway(aside).catch(() => {})

// A song that is still empty would lead back to the start page.
export async function openSong(s: Studio, ui: Workspace, id: string) {
  await s.open(id)
  if (s.project.id === id) ui.set({ begun: true })
}

// A song as a file, without opening it. File systems refuse some characters.
export async function saveCopy(s: Studio, id: string) {
  const project = id === s.project.id ? s.project : await loadProject(id).catch(() => undefined)
  if (!project) return s.error("This song could not be read.")
  const link = document.createElement("a")
  link.href = URL.createObjectURL(new Blob([projectText(project)], { type: "application/json" }))
  link.download =
    titleOf(project)
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ")
      .trim() + ".composer"
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 4000)
}
