// The songs kept in this browser. Each one has a record that is written after
// every edit. A take weighs megabytes and never changes: it has its own record,
// written only when the store does not hold it yet.
import { named, validateSong, validateTake } from "./project.ts"
import type { Project, Song, Take } from "./session.ts"

type Row = {
  song: Song
  takeId?: string
  name?: string
  changed: number
  // Opened, but not touched: an empty song, or an example. It comes back when
  // the page is opened again, and is not worth a place among the songs.
  draft?: boolean
}
export type Saved = { id: string; name?: string; song: Song; changed: number; voice: boolean }

const stores = ["session", "songs", "takes"]
let open: Promise<IDBDatabase> | undefined
function database() {
  open ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("helium-3d-composer", 2)
    request.onupgradeneeded = ({ oldVersion }) => {
      const db = request.result
      for (const name of oldVersion ? ["songs", "takes"] : stores) db.createObjectStore(name)
      if (oldVersion) adopt(request.transaction!)
    }
    request.onsuccess = () => {
      const db = request.result
      // Do not stand in the way of a later version in another tab.
      db.onversionchange = () => {
        db.close()
        open = undefined
      }
      resolve(db)
    }
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error("Close the other tabs of 3D Composer."))
  })
  open.catch(() => {
    open = undefined
  })
  return open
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
// The last record that this tab has seen: when another one takes its place,
// there may be something to throw away.
let last = ""

// The song that is written becomes the one to open again, unless it only goes
// back to its place among the others.
export async function saveProject(
  { id = crypto.randomUUID(), song, take, name }: Project,
  { draft = false, current = true } = {},
) {
  const db = await database()
  const fresh = !!take && !takeIds.has(take)
  const takeId = take && (takeIds.get(take) ?? crypto.randomUUID())
  if (take) takeIds.set(take, takeId!)
  const tx = db.transaction(stores, "readwrite")
  const done = settled(tx)
  const row: Row = { song, takeId, name, changed: Date.now(), draft }
  tx.objectStore("songs").put(row, id)
  if (current) tx.objectStore("session").put(id, "current")
  const takes = tx.objectStore("takes")
  if (fresh) {
    // Often the last save of a page that is closing: queue everything now, as
    // the answer to a question would come too late.
    takes.put(take, takeId)
    tx.commit()
  } else if (take) {
    // Another tab may have put its own there and thrown this one away.
    const stored = takes.count(takeId)
    stored.onsuccess = () => {
      if (stored.result) return
      takes.put(take, takeId)
      last = ""
    }
  }
  await done
  if (current && last !== id + takeId) {
    last = id + takeId
    await tidy(db)
  }
}

// Forget the songs that were only looked at, and the takes that no song plays.
async function tidy(db: IDBDatabase) {
  const tx = db.transaction(stores, "readwrite")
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

// A song by its identifier, or the one that was open when the page was closed.
export async function loadProject(id?: string): Promise<Project | undefined> {
  const db = await database()
  const tx = db.transaction(stores)
  const key: string | undefined = id ?? (await answer(tx.objectStore("session").get("current")))
  const row: Row | undefined = key && (await answer(tx.objectStore("songs").get(key)))
  if (!row) return
  const saved = row.takeId && (await answer(tx.objectStore("takes").get(row.takeId)))
  const song = validateSong(row.song)
  if (row.takeId && !saved) throw new Error("Invalid recording.")
  const take = saved ? validateTake(saved) : undefined
  if (take) takeIds.set(take, row.takeId!)
  return { id: key, song, take, ...named(row.name) }
}

// The latest first. What cannot be read stays in the store, for the version
// that wrote it.
export async function savedSongs(): Promise<Saved[]> {
  const db = await database()
  const songs = db.transaction("songs").objectStore("songs")
  const [ids, rows] = await Promise.all([
    answer(songs.getAllKeys()),
    answer(songs.getAll() as IDBRequest<Row[]>),
  ])
  return rows
    .flatMap((row, i): Saved[] => {
      if (row.draft) return []
      try {
        const song = validateSong(row.song)
        return [{ id: String(ids[i]), song, changed: row.changed, voice: !!row.takeId, ...named(row.name) }]
      } catch {
        return []
      }
    })
    .sort((a, b) => b.changed - a.changed)
}

export async function deleteSong(id: string) {
  const db = await database()
  const tx = db.transaction("songs", "readwrite")
  const done = settled(tx)
  tx.objectStore("songs").delete(id)
  await done
  await tidy(db)
}
