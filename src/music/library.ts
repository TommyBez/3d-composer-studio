// The songs kept in this browser. Each one has a record that is written after
// every edit. A take weighs megabytes and never changes: it has its own record,
// written only when the store does not hold it yet.
import { named, validateSong, validateTake } from "./project.ts"
import type { Project, Song, Take } from "./session.ts"
import { tellApart, titleOf, type Titled } from "./title.ts"

type Row = {
  song: Song
  takeId?: string
  name?: string
  changed: number
  // Opened, but not touched: an empty song, or an example. It comes back when
  // the page is opened again, and is not worth a place among the songs.
  draft?: boolean
}
export type Saved = Titled & { song: Song; changed: number; voice: boolean }

// It starts with the time: songs are sorted by when they were begun.
export const newId = () => Date.now().toString(36) + "-" + crypto.randomUUID()

// An earlier version, open in another tab, keeps the songs to itself.
export class Held extends Error {
  message =
    "An earlier version of the studio is open in another tab. Close it to find your songs and to save."
}

const stores = ["session", "songs", "takes"]
type Connection = { db: Promise<IDBDatabase>; blocked: Promise<never> }
let connection: Connection | undefined
const forget = () => {
  connection = undefined
}
function connect(): Connection {
  const request = indexedDB.open("helium-3d-composer", 2)
  request.onupgradeneeded = ({ oldVersion }) => {
    const db = request.result
    for (const name of oldVersion ? ["songs", "takes"] : stores) db.createObjectStore(name)
    if (oldVersion) adopt(request.transaction!)
  }
  const blocked = new Promise<never>((_, reject) => {
    request.onblocked = () => reject(new Held())
  })
  const db = new Promise<IDBDatabase>((resolve, reject) => {
    request.onsuccess = () => {
      const db = request.result
      // Do not stand in the way of a later version in another tab.
      db.onversionchange = () => {
        db.close()
        forget()
      }
      // The browser closes it too, when its data are cleared for example.
      db.onclose = forget
      resolve(db)
    }
    request.onerror = () => reject(request.error)
  })
  blocked.catch(() => {})
  db.catch(forget)
  return { db, blocked }
}
// Whoever waits is answered as soon as the other tab is closed.
async function begin(names: string | string[], mode: IDBTransactionMode, wait = false) {
  const { db, blocked } = (connection ??= connect())
  const ready = await (wait ? db : Promise.race([db, blocked]))
  try {
    return ready.transaction(names, mode)
  } catch {
    // It was closed without a word.
    forget()
    connection = connect()
    return (await connection.db).transaction(names, mode)
  }
}

// Earlier versions kept a single song, with its take inside or beside it.
function adopt(tx: IDBTransaction) {
  const session = tx.objectStore("session")
  const current = session.get("current")
  const take = session.get("take")
  take.onsuccess = () => {
    const data = current.result
    session.clear()
    if (!data) return
    const id = crypto.randomUUID()
    const recording: Take | undefined = data.takeId ? take.result : data.take
    const takeId: string | undefined = data.takeId ?? (recording && crypto.randomUUID())
    const row: Row = { song: data.song, name: data.name, takeId, changed: Date.now() }
    tx.objectStore("songs").put(row, id)
    if (recording) tx.objectStore("takes").put(recording, takeId)
    session.put(id, "current")
  }
}

const answer = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
const settled = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
  })

const takeIds = new WeakMap<Take, string>()
// What this tab has last seen of each song, to know what the others write.
const seen = new Map<string, number>()
// The last record that this tab has seen: when another one takes its place,
// there may be something to throw away.
let last = ""

let channel: BroadcastChannel | undefined
const tabs = () => (channel ??= new BroadcastChannel("helium-3d-composer"))
const watchers = new Set<() => void>()
// Another tab has written a song, or this one is looked at again. A song that is
// not the open one may also have changed here.
export function watchSongs(changed: () => void) {
  const channel = tabs()
  const shown = () => {
    if (document.visibilityState === "visible") changed()
  }
  channel.addEventListener("message", changed)
  document.addEventListener("visibilitychange", shown)
  watchers.add(changed)
  return () => {
    channel.removeEventListener("message", changed)
    document.removeEventListener("visibilitychange", shown)
    watchers.delete(changed)
  }
}
function tell(id: string) {
  tabs().postMessage(id)
  watchers.forEach((changed) => changed())
}

type Saving = {
  draft?: boolean
  // The song that is written becomes the one to open again, unless it only goes
  // back to its place among the others.
  current?: boolean
  // The store holds it already as it is.
  stored?: boolean
}
export async function saveProject(
  { id = newId(), song, take, name }: Project,
  { draft = false, current = true, stored = false }: Saving = {},
) {
  // It may be the last save of a page that is closing: everything is queued
  // now, and nothing waits for the answer to a question.
  const tx = await begin(stores, "readwrite")
  const done = settled(tx)
  const fresh = !!take && !takeIds.has(take)
  const takeId = take && (takeIds.get(take) ?? crypto.randomUUID())
  if (fresh) takeIds.set(take, takeId!)
  const changed = Date.now()
  const row: Row = { song, takeId, name, changed, draft }
  if (!stored) tx.objectStore("songs").put(row, id)
  if (current) tx.objectStore("session").put(id, "current")
  if (fresh) tx.objectStore("takes").put(take, takeId)
  tx.commit()
  try {
    await done
  } catch (error) {
    if (fresh) takeIds.delete(take)
    throw error
  }
  if (!stored) {
    seen.set(id, changed)
    tabs().postMessage(id)
  }
  if (take && !fresh) await restore(take, takeId!)
  if (current && last !== id + takeId) {
    last = id + takeId
    await tidy()
  }
}
// Another tab may have put its own take there, and thrown this one away.
async function restore(take: Take, id: string) {
  if (await answer((await begin("takes", "readonly")).objectStore("takes").count(id))) return
  const tx = await begin("takes", "readwrite")
  const done = settled(tx)
  tx.objectStore("takes").put(take, id)
  await done
  last = ""
}

// Forget the songs that were only looked at, and the takes that no song plays.
async function tidy() {
  const tx = await begin(stores, "readwrite")
  const done = settled(tx)
  const songs = tx.objectStore("songs")
  const takes = tx.objectStore("takes")
  const [current, ids, rows, kept] = await Promise.all([
    answer(tx.objectStore("session").get("current")),
    answer(songs.getAllKeys()),
    answer(songs.getAll() as IDBRequest<Row[]>),
    answer(takes.getAllKeys()),
  ])
  const played = new Set<IDBValidKey | undefined>()
  rows.forEach(({ draft, takeId }, i) => {
    if (draft && ids[i] !== current) songs.delete(ids[i])
    else played.add(takeId)
  })
  for (const id of kept) if (!played.has(id)) takes.delete(id)
  await done
}

type Loading = {
  // Until an earlier version, in another tab, leaves the songs.
  wait?: boolean
  // Only what this tab has not seen yet. Its take is not read again.
  since?: Project
}
// A song by its identifier, or the one that was open when the page was closed.
export async function loadProject(id?: string, { wait, since }: Loading = {}): Promise<Project | undefined> {
  const tx = await begin(stores, "readonly", wait)
  const key: string | undefined = id ?? (await answer(tx.objectStore("session").get("current")))
  const row: Row | undefined = key && (await answer(tx.objectStore("songs").get(key)))
  if (!row || (since && row.changed === seen.get(key!))) return
  const known = since?.take && takeIds.get(since.take) === row.takeId ? since.take : undefined
  const saved = known ?? (row.takeId && (await answer(tx.objectStore("takes").get(row.takeId))))
  const song = validateSong(row.song)
  const take = known ?? (saved && readable(saved))
  if (take) takeIds.set(take, row.takeId!)
  seen.set(key!, row.changed)
  return { id: key, song, take, ...named(row.name) }
}

// A song is worth more than its recording: without it, the notes are left.
function readable(take: Take) {
  try {
    return validateTake(take)
  } catch {
    return undefined
  }
}

// What cannot be read stays in the store, for the version that wrote it.
async function songs<T>(read: (row: Row, id: string) => T): Promise<T[]> {
  const songs = (await begin("songs", "readonly")).objectStore("songs")
  const [ids, rows] = await Promise.all([
    answer(songs.getAllKeys()),
    answer(songs.getAll() as IDBRequest<Row[]>),
  ])
  return rows.flatMap((row, i): T[] => {
    if (row.draft) return []
    try {
      return [read(row, String(ids[i]))]
    } catch {
      return []
    }
  })
}
const titled = (id: string, { name, song }: Row): Titled => {
  const known = named(name)
  return { id, ...known, title: titleOf({ ...known, song }) }
}
// Only what the songs are called: it is asked while somebody works on one.
export const songTitles = () => songs((row, id) => titled(id, row))
// The latest first.
export async function savedSongs(): Promise<Saved[]> {
  const saved = await songs((row, id) => {
    const song = validateSong(row.song)
    return { ...titled(id, { ...row, song }), song, changed: row.changed, voice: !!row.takeId }
  })
  const titles = tellApart(saved)
  return saved.map((song) => ({ ...song, title: titles.get(song.id)! })).sort((a, b) => b.changed - a.changed)
}

// Only the row: the take is the same one. The date hardly moves, or the song
// would leave its place in the list. Other tabs see that it is not the one they know.
async function rewrite(id: string, change: (row: Row) => Row, to = id) {
  const tx = await begin("songs", "readwrite")
  const done = settled(tx)
  const songs = tx.objectStore("songs")
  const row = (await answer(songs.get(id))) as Row | undefined
  if (row) songs.put(change(row), to)
  await done
  tell(to)
}
export const renameSong = (id: string, name?: string) =>
  rewrite(id, (row) => ({ ...row, name, changed: row.changed + 1 }))
// Another one, right under it.
export const copySong = (id: string, to: string, name: string) =>
  rewrite(id, (row) => ({ ...row, name, changed: row.changed - 1 }), to)

export async function deleteSong(id: string) {
  const tx = await begin("songs", "readwrite")
  const done = settled(tx)
  tx.objectStore("songs").delete(id)
  await done
  tell(id)
  await tidy()
}
