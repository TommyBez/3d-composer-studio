import { test, expect, type Page } from "@playwright/test"

// These are about the store: the picture would only slow them down.
test.beforeEach(({ context }) =>
  context.route(/\/src\/scene\/view\.ts/, (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: "export const startScene = () => () => {}",
    }),
  ),
)

// The database as the version that knew a single song left it.
async function writeOldFormat(page: Page, inside: boolean) {
  await page.evaluate(async (inside) => {
    const { session } = await import("/src/music/session.ts")
    const song = session(true)
    song.tracks.vocal.enabled = true
    const samples = new Float32Array(8000 * 2).fill(0.25)
    const take = { samples, sampleRate: 8000, bpm: 120, beats: 4 }
    const ask = <T>(request: IDBOpenDBRequest | IDBRequest<T>) =>
      new Promise<any>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
    await ask(indexedDB.deleteDatabase("helium-3d-composer"))
    const opening = indexedDB.open("helium-3d-composer", 1)
    opening.onupgradeneeded = () => opening.result.createObjectStore("session")
    const db: IDBDatabase = await ask(opening)
    const tx = db.transaction("session", "readwrite")
    const store = tx.objectStore("session")
    if (inside) store.put({ song, take }, "current")
    else {
      store.put({ song, takeId: "abc", name: "Prima" }, "current")
      store.put(take, "take")
      store.put("abc", "takeId")
    }
    await new Promise((resolve) => (tx.oncomplete = resolve))
    db.close()
  }, inside)
}
// The records of the library, without going through the code that writes them.
const records = (page: Page) =>
  page.evaluate(async () => {
    const opening = indexedDB.open("helium-3d-composer")
    const db = await new Promise<IDBDatabase>((resolve) => {
      opening.onsuccess = () => resolve(opening.result)
    })
    const tx = db.transaction(["session", "songs", "takes"])
    const all = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve) => (request.onsuccess = () => resolve(request.result)))
    const [current, session, ids, songs, takeIds, takes] = await Promise.all([
      all(tx.objectStore("session").get("current")),
      all(tx.objectStore("session").getAllKeys()),
      all(tx.objectStore("songs").getAllKeys()),
      all(tx.objectStore("songs").getAll()),
      all(tx.objectStore("takes").getAllKeys()),
      all(tx.objectStore("takes").getAll()),
    ])
    db.close()
    return {
      current,
      session,
      songs: songs.map(({ name, takeId, draft, song }, i) => ({
        id: ids[i],
        name,
        takeId,
        draft: !!draft,
        volume: song.volume,
      })),
      changed: songs.map(({ changed }) => changed),
      takes: takes.map((take, i) => ({ id: takeIds[i], peak: take.samples[100] })),
    }
  })

for (const inside of [true, false])
  test(
    "il brano salvato dalla versione precedente si apre, con la voce " + (inside ? "dentro" : "accanto"),
    async ({ page }) => {
      await page.goto("/")
      await page.waitForSelector("main")
      await writeOldFormat(page, inside)
      await page.reload()
      await expect(page.getByLabel("Song name")).toHaveValue(inside ? "" : "Prima")
      const { current, session, songs, takes } = await records(page)
      expect(session).toEqual(["current"])
      expect(songs).toEqual([
        {
          id: current,
          name: inside ? undefined : "Prima",
          takeId: takes[0].id,
          draft: false,
          volume: 0.8,
        },
      ])
      expect(takes).toEqual([{ id: inside ? expect.any(String) : "abc", peak: 0.25 }])
    },
  )

test("una presa si scrive una volta sola e senza attendere letture, perché la scheda può chiudersi", async ({
  page,
}) => {
  await page.goto("/")
  const result = await page.evaluate(async () => {
    const { loadProject, saveProject } = await import("/src/music/library.ts")
    const { session } = await import("/src/music/session.ts")
    await loadProject()
    const { put, get, count } = IDBObjectStore.prototype
    const events: string[] = []
    IDBObjectStore.prototype.put = function (value, key) {
      events.push("put " + this.name)
      return put.call(this, value, key)
    }
    IDBObjectStore.prototype.get = function (key) {
      events.push("get " + this.name)
      return get.call(this, key)
    }
    IDBObjectStore.prototype.count = function (key) {
      events.push("count " + this.name)
      return count.call(this, key)
    }
    const take = { samples: new Float32Array(48000 * 8).fill(0.5), sampleRate: 48000, bpm: 120, beats: 16 }
    const project = { id: "a", song: session(true), take }
    // The transaction is complete before anything is read.
    await saveProject(project)
    const first = events.splice(0)
    await saveProject({ ...project, song: session() })
    const second = events.splice(0)
    Object.assign(IDBObjectStore.prototype, { put, get, count })
    return { first, second, peak: (await loadProject())?.take?.samples[100] }
  })
  expect(result.first.slice(0, 3)).toEqual(["put songs", "put session", "put takes"])
  expect(result.second.slice(0, 3)).toEqual(["put songs", "put session", "count takes"])
  expect(result.peak).toBe(0.5)
})

test("una presa resta finché un brano la suona e torna con l’annullamento", async ({ page }) => {
  await page.goto("/")
  await page.waitForSelector("main")
  await writeOldFormat(page, false)
  await page.reload()
  const volume = async (value: number) => {
    await page.evaluate(async (value) => {
      const { loadProject, saveProject } = await import("/src/music/library.ts")
      const project = (await loadProject())!
      await saveProject({ ...project, song: { ...project.song, volume: value } })
    }, value)
  }
  await volume(1)
  // Another tab replaces the take.
  const other = await page.context().newPage()
  await other.goto("/")
  await other.evaluate(async () => {
    const { loadProject, saveProject } = await import("/src/music/library.ts")
    const project = (await loadProject())!
    const samples = project.take!.samples.map(() => 0.5)
    await saveProject({ ...project, name: "Altra", take: { ...project.take!, samples } })
  })
  expect((await records(page)).takes).toEqual([{ id: expect.any(String), peak: 0.5 }])
  await other.close()
  // This page follows, and an undo brings back the one it had.
  await expect(page.getByLabel("Song name")).toHaveValue("Altra")
  await page.keyboard.press("ControlOrMeta+z")
  await expect.poll(async () => (await records(page)).takes).toEqual([{ id: "abc", peak: 0.25 }])
  await page.getByRole("button", { name: "Voice", exact: true }).click()
  await page.getByRole("button", { name: "Delete recording", exact: true }).click()
  await expect.poll(async () => (await records(page)).takes).toEqual([])
  await page.keyboard.press("ControlOrMeta+z")
  await expect.poll(async () => (await records(page)).takes).toEqual([{ id: "abc", peak: 0.25 }])
})

test("ogni brano ha il suo posto: gli esempi solo guardati no, le ultime modifiche sì", async ({ page }) => {
  await page.goto("/")
  const result = await page.evaluate(async () => {
    const { Studio } = await import("/src/studio.ts")
    const { savedSongs } = await import("/src/music/library.ts")
    const names = async () => (await savedSongs()).map((s) => s.name ?? "")
    const settle = (ms = 400) => new Promise((resolve) => setTimeout(resolve, ms))
    const s = new Studio()
    s.play = async () => {}
    const steps: Record<string, unknown> = {}
    s.track("bass", { enabled: true })
    s.rename("Primo")
    // Leaving at once must not lose what is still waiting to be written.
    s.example("Vespers")
    await settle()
    steps.example = await names()
    s.example("Disco")
    await settle()
    steps.another = await names()
    s.track("drums", { volume: 0.2 })
    await settle()
    steps.edited = await names()
    s.undo()
    await settle()
    steps.restored = await names()
    s.undo(true)
    s.newSession()
    await settle()
    steps.empty = await names()
    const first = (await savedSongs()).find((song) => song.name === "Primo")!
    await s.open(first.id)
    steps.opened = [s.project.name, s.song.tracks.bass.enabled, s.project.id === first.id]
    const back = await s.deleteSong(first.id)
    await settle()
    steps.deleted = [await names(), s.isNew]
    await back()
    steps.back = (await names()).sort()
    await s.open("missing")
    steps.missing = s.notice?.message
    s.dispose()
    return steps
  })
  expect(result).toEqual({
    example: ["Primo"],
    another: ["Primo"],
    edited: ["Disco", "Primo"],
    restored: ["Primo"],
    empty: ["Disco", "Primo"],
    opened: ["Primo", true, true],
    deleted: [["Disco"], true],
    back: ["Disco", "Primo"],
    missing: "This song could not be opened.",
  })
})

test("l’ultima modifica resta anche se la pagina si ricarica nello stesso istante", async ({ page }) => {
  await page.goto("/")
  await page.waitForSelector("main")
  await writeOldFormat(page, false)
  await page.reload()
  for (const name of ["Uno", "Due", "Tre", "Quattro"]) {
    await page.getByLabel("Song name").fill(name)
    await page.getByLabel("Song name").press("Enter")
    await expect(page).toHaveTitle(name + " · 3D Composer Studio")
    await page.reload()
    await expect(page.getByLabel("Song name")).toHaveValue(name)
  }
})

test("annullare mentre la modifica si sta scrivendo riporta indietro anche l’archivio", async ({ page }) => {
  // Un disco lento: la risposta di ogni scrittura arriva dopo.
  await page.addInitScript(() => {
    const { set } = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, "oncomplete")!
    Object.defineProperty(IDBTransaction.prototype, "oncomplete", {
      set(run) {
        set!.call(this, () => setTimeout(run, 500))
      },
    })
  })
  await page.goto("/")
  await page.waitForSelector("main")
  await writeOldFormat(page, false)
  await page.reload()
  const name = page.getByLabel("Song name")
  await expect(name).toHaveValue("Prima")
  await name.fill("Dopo")
  await name.press("Enter")
  await expect.poll(async () => (await records(page)).songs[0].name).toBe("Dopo")
  await page.keyboard.press("ControlOrMeta+z")
  await expect(name).toHaveValue("Prima")
  await expect(page.getByRole("status", { name: "Saved in this browser" })).toBeVisible()
  expect((await records(page)).songs[0].name).toBe("Prima")
})

test("due schede sullo stesso brano si seguono, e aprirlo non lo riscrive", async ({ page, context }) => {
  await page.goto("/")
  await page.waitForSelector("main")
  await writeOldFormat(page, false)
  await page.reload()
  await expect(page.getByLabel("Song name")).toHaveValue("Prima")
  const { changed } = await records(page)
  const other = await context.newPage()
  await other.goto("/")
  await expect(other.getByLabel("Song name")).toHaveValue("Prima")
  await page.waitForTimeout(600)
  expect((await records(page)).changed).toEqual(changed)
  await page.getByLabel("Song name").fill("Dalla prima")
  await page.getByLabel("Song name").press("Enter")
  await expect(other.getByLabel("Song name")).toHaveValue("Dalla prima")
  await other.getByLabel("Song name").fill("Dalla seconda")
  await other.getByLabel("Song name").press("Enter")
  await expect(page.getByLabel("Song name")).toHaveValue("Dalla seconda")
  // Quello che arriva da un'altra scheda si annulla come ogni modifica.
  await page.keyboard.press("ControlOrMeta+z")
  await expect(other.getByLabel("Song name")).toHaveValue("Dalla prima")
})

test("una scheda rimasta alla versione precedente non lascia la pagina vuota", async ({ page, context }) => {
  await page.goto("/")
  await page.waitForSelector("main")
  await writeOldFormat(page, false)
  // La versione precedente: tiene il database e non lo cede a nessuno.
  await page.goto("/mark.svg")
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        const request = indexedDB.open("helium-3d-composer", 1)
        request.onsuccess = () => resolve(Object.assign(window, { held: request.result }) && 0)
      }),
  )
  const other = await context.newPage()
  await other.goto("/")
  await expect(other.getByRole("alert")).toContainText("open in another tab")
  await page.close()
  await expect(other.getByLabel("Song name")).toHaveValue("Prima")
})

test("se il browser chiude il database o finisce lo spazio, si riprova da soli", async ({ page }) => {
  await page.goto("/")
  const result = await page.evaluate(async () => {
    const open = IDBFactory.prototype.open
    const connections: IDBDatabase[] = []
    IDBFactory.prototype.open = function (...of) {
      const request = open.apply(this, of)
      request.addEventListener("success", () => connections.push(request.result))
      return request
    }
    const { Studio } = await import("/src/studio.ts")
    const { savedSongs } = await import("/src/music/library.ts")
    const { put } = IDBObjectStore.prototype
    const s = new Studio()
    const said: (string | undefined)[] = []
    const { notify } = s
    s.notify = (...of) => {
      said.push(of[0])
      notify(...of)
    }
    const until = async (state: string) => {
      const start = performance.now()
      while (s.saved !== state && performance.now() - start < 9000)
        await new Promise((r) => setTimeout(r, 50))
      return s.saved
    }
    connections.forEach((db) => db.close())
    s.rename("Chiuso")
    const reopened = await until("saved")
    IDBObjectStore.prototype.put = () => {
      throw new DOMException("Full", "QuotaExceededError")
    }
    s.rename("Pieno")
    const full = await until("failed")
    s.rename("Ancora pieno")
    await new Promise((r) => setTimeout(r, 600))
    IDBObjectStore.prototype.put = put
    const again = await until("saved")
    const names = (await savedSongs()).map(({ name }) => name)
    s.dispose()
    return { reopened, full, again, said, names }
  })
  expect(result.reopened).toBe("saved")
  expect(result.full).toBe("failed")
  expect(result.again).toBe("saved")
  expect(result.names).toContain("Ancora pieno")
  expect(result.said.filter((text) => text?.includes("no space left"))).toHaveLength(1)
})
