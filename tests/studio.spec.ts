import { test, expect, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { ALL_FORMATS, BufferSource, Input } from "mediabunny"
import { parseProject, projectText } from "../src/music/project.ts"
import { exampleSong } from "../src/music/examples.ts"
import { roleOf, session, styleInfo, trackIds } from "../src/music/session.ts"

const control = (page: Page, name: string) => page.getByRole("button", { name, exact: true })
async function demo(page: Page) {
  await page.getByRole("button", { name: "Project menu", exact: true }).click()
  await page.getByRole("button", { name: /^Example songs/ }).click()
  await page.getByRole("button", { name: /^Disco/ }).click()
}
async function download(page: Page, name: RegExp) {
  await page.mouse.move(42, 85)
  await control(page, "Export").click()
  const file = page.waitForEvent("download")
  await page.getByRole("button", { name }).click()
  return readFile(await (await file).path())
}
test("suona la demo, modifica timbro e note, annulla e ricarica il progetto salvato", async ({ page }) => {
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  await page.goto("/")
  const press = (name: string) => control(page, name).click()
  await demo(page)
  await expect(control(page, "Pause · Space")).toBeVisible()
  await page.keyboard.press("Space")
  await expect(control(page, "Play · Space")).toBeVisible()
  await press("Mixer")
  await press("Edit Piano")
  await press("Synthesis")
  const touch = page.getByLabel("Piano touch", { exact: true })
  await expect(touch).toHaveValue("55")
  await touch.press("End")
  await expect(touch).toHaveValue("100")
  await press("Undo")
  await expect(touch).toHaveValue("55")
  await press("Redo")
  await expect(touch).toHaveValue("100")
  await press("Notes")
  await page.getByLabel("New note length").selectOption("2")
  await page.getByLabel("New note velocity").press("Home")
  await page.getByLabel("New note velocity").press("PageUp")
  const velocity = +(await page.getByLabel("New note velocity").inputValue())
  const key = control(page, "E4 · 2")
  await expect(key).toHaveAttribute("aria-pressed", "false")
  await key.click()
  await expect(key).toHaveAttribute("aria-pressed", "true")
  await press("Close")
  const bytes = await download(page, /^Project\s*Tracks/)
  const project = parseProject(bytes.toString())
  expect(project.song.tracks.piano.touch).toBe(1)
  expect(project.song.tracks.piano.pattern).toBeUndefined()
  expect(project.song.tracks.piano.notes).toContainEqual({
    pitch: 64,
    at: 0.25,
    length: 0.5,
    velocity: velocity / 127,
  })
  // IndexedDB must be sufficient even after the app is torn down.
  await expect
    .poll(async () =>
      page.evaluate(async () => {
        const { loadProject } = await import("/src/music/project.ts")
        return (await loadProject())?.song.tracks.piano.notes?.length
      }),
    )
    .toBe(project.song.tracks.piano.notes!.length)
  await page.reload()
  expect(parseProject((await download(page, /^Project\s*Tracks/)).toString())).toEqual(project)
  await press("Project menu")
  await press("New song")
  await expect(control(page, "Start with your voice")).toBeVisible()
  await press("Project menu")
  await page
    .locator('input[accept*="helium"]')
    .setInputFiles({ name: "Brano.helium", mimeType: "application/json", buffer: bytes })
  await expect(page.getByText("Project opened")).toBeVisible()
  expect(parseProject((await download(page, /^Project\s*Tracks/)).toString())).toEqual(project)
  expect(errors).toEqual([])
})

test("tempo e accordi manuali, esportazioni MIDI, WAV stereo a 24 bit e annullamento del video", async ({
  page,
}) => {
  await page.goto("/")
  const press = (name: string) => control(page, name).click()
  await press("Mixer")
  await press("Turn on Bass")
  await press("Tempo, chords and style")
  await page.getByLabel("BPM", { exact: true }).fill("100")
  await page.getByLabel("BPM", { exact: true }).press("Enter")
  await page.locator("#chords").fill("xxx")
  await press("Apply chords")
  await expect(page.getByRole("alert")).toBeVisible()
  await page.locator("#chords").fill("Dm7 G7")
  await press("Apply chords")
  await expect(page.locator(".bpm")).toContainText("100")
  const midi = await download(page, /^Multitrack MIDI/)
  expect(midi.subarray(0, 4).toString()).toBe("MThd")
  const wave = await download(page, /^Audio WAV/)
  expect(wave.toString("ascii", 0, 4)).toBe("RIFF")
  expect(wave.readUInt16LE(22)).toBe(2)
  expect(wave.readUInt32LE(24)).toBe(44100)
  expect(wave.readUInt16LE(34)).toBe(24)
  expect(wave.readUInt32LE(40)).toBe(44100 * 4.8 * 6)
  expect(wave.subarray(44).some(Boolean)).toBeTruthy()
  let cancelled = 0
  page.on("download", () => cancelled++)
  await press("Export")
  await page.getByRole("button", { name: /^Video with audio/ }).click()
  await press("Cancel export")
  await expect(page.locator(".progress-pill")).toHaveCount(0, { timeout: 12000 })
  await expect(page.getByRole("alert")).toHaveCount(0)
  expect(cancelled).toBe(0)
})

test("i comandi si nascondono in proiezione e restano accessibili su schermi stretti", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 })
  await page.goto("/")
  await demo(page)
  await expect(control(page, "Pause · Space")).toBeVisible()
  await page.keyboard.press("f")
  await expect(page.locator("main")).toHaveClass(/projection/)
  await expect(page.locator("header.top")).toHaveAttribute("inert", "")
  await page.keyboard.press("f")
  await expect(page.locator("main")).not.toHaveClass(/projection/)
  const fits = async (sheet: string) => {
    for (const [width, height] of [
      [320, 680],
      [390, 844],
      [852, 393],
      [1280, 720],
    ]) {
      await page.setViewportSize({ width, height })
      const overflow = await page
        .locator("main,.command,.contents,.contents *:not(input, select, option, optgroup, .channel-title *)")
        .evaluateAll((elements) =>
          elements
            .filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== "inline")
            .map((e) => [e.className, e.scrollWidth, e.clientWidth]),
        )
      expect(overflow, sheet + " " + width).toEqual([])
    }
  }
  await control(page, "Mixer").click()
  const reachable = async () => {
    for (const [width, height] of [
      [320, 680],
      [375, 667],
      [852, 393],
      [1280, 800],
    ]) {
      await page.setViewportSize({ width, height })
      const list = page.getByRole("dialog").locator(".contents")
      await list.evaluate((e) => e.scrollTo(0, 0))
      await expect(control(page, "Add instrument")).toBeInViewport({ ratio: 1 })
      // The list ends above the button, so its last row is never covered.
      const [rows, button] = await Promise.all([
        list.boundingBox(),
        control(page, "Add instrument").boundingBox(),
      ])
      expect(rows!.y + rows!.height).toBeLessThanOrEqual(button!.y)
      expect(rows!.height, "rows at " + width).toBeGreaterThan(90)
    }
  }
  await reachable()
  await control(page, "Edit Chords").click()
  await control(page, "Synthesis").click()
  await control(page, "Notes").click()
  await fits("settings")
  await control(page, "Edit Drums").click()
  await control(page, "Notes").click()
  await control(page, "All pieces").click()
  await fits("drums")
  await control(page, "Add instrument").click()
  await fits("picker")
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await page.setViewportSize({ width: 360, height: 780 })
  await page.getByLabel("Tempo, chords and style").click()
  await page.locator("#chords").fill("Dbmaj7 ".repeat(32))
  await fits("transport")
  await page.keyboard.press("Escape")
  await page.getByLabel("Music request").fill("Un violoncello lento sopra una marimba. ".repeat(50))
  await fits("request")
})

test("il video termina sul campione del WAV anche per un numero non intero di fotogrammi", async ({
  page,
}) => {
  test.setTimeout(80000)
  const requests: string[] = []
  page.on("request", (r) => requests.push(new URL(r.url()).pathname))
  await page.goto("/")
  const press = (name: string) => control(page, name).click()
  await press("Mixer")
  await press("Turn on Piano")
  await press("Tempo, chords and style")
  await page.getByLabel("BPM", { exact: true }).fill("122")
  await page.getByLabel("BPM", { exact: true }).press("Enter")
  await page.locator("#chords").fill("C7alt")
  await press("Apply chords")
  const wave = await download(page, /^Audio WAV/)
  const frames = wave.readUInt32LE(40) / 6
  const rate = wave.readUInt32LE(24)
  expect(frames).toBe(Math.round(((4 * 60) / 122) * rate))
  const video = await download(page, /^Video with audio/)
  const input = new Input({ source: new BufferSource(video), formats: ALL_FORMATS })
  try {
    const audio = await input.getPrimaryAudioTrack()
    const picture = await input.getPrimaryVideoTrack()
    expect(await audio!.getNumberOfChannels()).toBe(2)
    expect(await picture!.getDisplayHeight()).toBe(1080)
    expect(await picture!.getDisplayWidth()).toBe(1920)
    const duration = frames / rate
    const a = await audio!.computeDuration(),
      v = await picture!.computeDuration()
    const mp4 = video.toString("ascii", 4, 8) === "ftyp"
    expect(Math.abs(a - duration)).toBeLessThan(mp4 ? 1 / rate : 0.022)
    expect(Math.abs(v - duration)).toBeLessThan(mp4 ? 1 / rate : 0.002)
  } finally {
    input.dispose()
  }
  expect(requests).toContain("/instruments.wasm")
  expect(requests.some((r) => /\.(flac|sf2|wav|mp3|aif|ogg|m4a)$/i.test(r))).toBe(false)
  expect(requests.some((r) => r.endsWith("/compose"))).toBe(false)
})

test("gli esempi sono partiture modificabili e si ascoltano senza microfono o modello", async ({ page }) => {
  const paid: string[] = []
  await page.route("**/studio-api/*", async (route) => {
    const url = route.request().url()
    if (url.endsWith("/status")) return route.fulfill({ json: { speech: false } })
    paid.push(url)
    return route.abort()
  })
  await page.goto("/")
  for (const name of ["Vespers", "Nocturne", "Disco"] as const) {
    await control(page, "Project menu").click()
    await page.getByRole("button", { name: /^Example songs/ }).click()
    await page.getByRole("button", { name: new RegExp("^" + name) }).click()
    await expect(control(page, "Pause · Space")).toBeVisible()
    await control(page, "Pause · Space").click()
    const saved = parseProject((await download(page, /^Project\s*Tracks/)).toString())
    expect(saved.song).toEqual(exampleSong(name))
    expect(saved.take).toBeUndefined()
    await control(page, "Undo").click()
    await expect(control(page, "Start with your voice")).toBeVisible()
  }
  expect(paid).toEqual([])
})

test("l’anteprima nel mixer suona una sola frase e si spegne alla chiusura senza salvare modifiche", async ({
  page,
}) => {
  await page.goto("/")
  const press = (name: string) => control(page, name).click()
  await press("Mixer")
  await press("Edit Piano")
  await press("Preview Piano")
  await expect(control(page, "Stop previewing Piano")).toBeVisible()
  await expect(control(page, "Turn on Piano")).toHaveAttribute("aria-pressed", "false")
  await expect(control(page, "Preview Piano")).toBeVisible({ timeout: 4000 })
  await press("Preview Piano")
  await press("Close")
  await expect(control(page, "Undo")).toBeDisabled()
  await expect(control(page, "Start with your voice")).toBeVisible()
  await expect(control(page, "Play · Space")).toBeVisible()
})

test("WebM mantiene l’attacco e la durata del giro quando il codec MP4 non è disponibile", async ({
  page,
}) => {
  test.setTimeout(80000)
  await page.addInitScript(() => {
    const supported = VideoEncoder.isConfigSupported.bind(VideoEncoder)
    VideoEncoder.isConfigSupported = (config) =>
      config.codec.startsWith("avc") ? Promise.resolve({ supported: false, config }) : supported(config)
  })
  await page.goto("/")
  const press = (name: string) => control(page, name).click()
  await press("Mixer")
  await press("Turn on Drums")
  await press("Tempo, chords and style")
  await page.getByLabel("BPM", { exact: true }).fill("128")
  await page.getByLabel("BPM", { exact: true }).press("Enter")
  await page.locator("#chords").fill("Dm7")
  await press("Apply chords")
  const data = await download(page, /^Video with audio/)
  const duration = Math.round((240 / 128) * 44100) / 44100
  const input = new Input({ source: new BufferSource(data), formats: ALL_FORMATS })
  try {
    const audio = await input.getPrimaryAudioTrack()
    const picture = await input.getPrimaryVideoTrack()
    expect(await audio!.getCodec()).toBe("opus")
    expect(await picture!.getCodec()).toBe("vp9")
    expect(Math.abs((await audio!.computeDuration()) - duration)).toBeLessThan(0.001)
    expect(Math.abs((await picture!.computeDuration()) - duration)).toBeLessThan(0.001)
    const headerDuration = await input.getDurationFromMetadata()
    expect(headerDuration).not.toBeNull()
    expect(Math.abs(headerDuration! - duration)).toBeLessThan(1 / 44100)
    const decoded = await page.evaluate(async (base64) => {
      const binary = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
      const context = new OfflineAudioContext(2, 1, 48000)
      const pcm = await context.decodeAudioData(binary.buffer)
      const signal = pcm.getChannelData(0)
      const onset = signal.findIndex((s) => Math.abs(s) > 0.05)
      return { duration: pcm.duration, onset }
    }, data.toString("base64"))
    expect(Math.abs(decoded.duration - duration)).toBeLessThan(0.001)
    expect(decoded.onset).toBeGreaterThanOrEqual(0)
    expect(decoded.onset).toBeLessThan(0.012 * 48000)
  } finally {
    input.dispose()
  }
})

test("la presa si scrive una volta sola e i progetti salvati nel formato precedente si aprono", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put
    const writes: string[] = ((window as any).writes = [])
    IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      writes.push(String(key))
      return put.call(this, value, key)
    }
  })
  await page.goto("/")
  const press = (name: string) => control(page, name).click()
  const writes = () => page.evaluate(() => (window as any).writes as string[])
  const stored = () =>
    page.evaluate(async () => {
      const { loadProject } = await import("/src/music/project.ts")
      const project = await loadProject()
      return project && { peak: project.take?.samples[100], volume: project.song.volume }
    })
  // The record written by earlier versions: song and take together.
  await page.evaluate(async () => {
    const { session } = await import("/src/music/session.ts")
    const song = session(true)
    song.tracks.vocal.enabled = true
    const samples = new Float32Array(8000 * 2).fill(0.25)
    const project = { song, take: { samples, sampleRate: 8000, bpm: 120, beats: 4 } }
    const db = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open("helium-3d-composer", 1)
      request.onsuccess = () => resolve(request.result)
    })
    await new Promise((resolve) => {
      const tx = db.transaction("session", "readwrite")
      tx.objectStore("session").put(project, "current")
      tx.oncomplete = resolve
    })
  })
  await page.reload()
  await press("Volume")
  const master = page.getByLabel("Main volume")
  const set = async (key: string, volume: number) => {
    await master.press(key)
    await expect.poll(stored).toEqual({ peak: 0.25, volume })
  }
  await set("End", 1)
  expect((await writes()).filter((key) => key === "take")).toHaveLength(1)
  await set("Home", 0)
  await set("End", 1)
  expect((await writes()).filter((key) => key === "take")).toHaveLength(1)
  await page.reload()
  await press("Volume")
  await set("Home", 0)
  expect((await writes()).filter((key) => key === "take")).toHaveLength(0)
  // Another tab replaces the take. The next save here must bring ours back.
  const other = await page.context().newPage()
  await other.goto("/")
  await other.evaluate(async () => {
    const { loadProject, saveProject } = await import("/src/music/project.ts")
    const { song, take } = (await loadProject())!
    await saveProject({ song, take: { ...take!, samples: take!.samples.map(() => 0.5) } })
  })
  expect((await stored())?.peak).toBe(0.5)
  await set("End", 1)
  await other.close()
  await press("Mixer")
  await press("Edit Voice")
  await press("Delete recording")
  await expect.poll(stored).toEqual({ peak: undefined, volume: 1 })
  await press("Undo")
  await expect.poll(stored).toEqual({ peak: 0.25, volume: 1 })
})

test("una presa nuova si salva senza attendere letture, perché la scheda può chiudersi", async ({ page }) => {
  await page.goto("/")
  const result = await page.evaluate(async () => {
    const { loadProject, saveProject } = await import("/src/music/project.ts")
    const { session } = await import("/src/music/session.ts")
    await loadProject()
    const { get } = IDBObjectStore.prototype
    let reads = 0
    IDBObjectStore.prototype.get = function (key) {
      reads++
      return get.call(this, key)
    }
    const take = { samples: new Float32Array(48000 * 8).fill(0.5), sampleRate: 48000, bpm: 120, beats: 16 }
    await saveProject({ song: session(true), take })
    IDBObjectStore.prototype.get = get
    return { reads, peak: (await loadProject())?.take?.samples[100] }
  })
  expect(result).toEqual({ reads: 0, peak: 0.5 })
})

test("ogni pannello aperto mostra lo stesso stato di uno appena creato", async ({ page }) => {
  await page.goto("/")
  const checked = await page.evaluate(async () => {
    // Use the very same React as the page.
    const source = await (await fetch("/src/main.tsx")).text()
    const { default: dom } = await import(/"([^"]*react-dom_client[^"]*)"/.exec(source)![1])
    const app = await (await fetch("/src/ui/Panels.tsx")).text()
    const { default: react } = await import(/"([^"]*\/react\.js[^"]*)"/.exec(app)![1])
    const { Studio } = await import("/src/studio.ts")
    const { Panels } = await import("/src/ui/Panels.tsx")
    const { Transport } = await import("/src/ui/Transport.tsx")
    const { CommandBar, Activity } = await import("/src/ui/Command.tsx")
    const { exampleSong } = await import("/src/music/examples.ts")
    const { roles, trackIds } = await import("/src/music/session.ts")
    const s = new Studio()
    const show = () => {}
    const panels = ["mixer", "download", "history", "volume", "record"] as const
    const views = [
      ...panels.map((active) => () => react.createElement(Panels, { studio: s, show, active })),
      ...[Transport, CommandBar, Activity].map(
        (view) => () => react.createElement(view, { studio: s, show }),
      ),
    ]
    const settle = () => new Promise((resolve) => setTimeout(resolve, 30))
    async function mount(view: () => unknown) {
      const box = document.createElement("div")
      const root = dom.createRoot(box)
      root.render(view())
      await settle()
      return { box, root }
    }
    async function expand(box: HTMLElement) {
      for (const label of ["Edit Drums", "Notes"]) {
        const buttons = [...box.querySelectorAll("button")]
        buttons.find((b) => (b.getAttribute("aria-label") ?? b.textContent!.trim()) === label)?.click()
        await settle()
      }
    }
    const read = (box: HTMLElement) => {
      // The frame loop owns the beat lights and the current chord.
      const copy = box.cloneNode(true) as HTMLElement
      copy.querySelectorAll(".current-chord").forEach((e) => e.remove())
      const values = [...box.querySelectorAll("input,select")].map((e) => (e as HTMLInputElement).value)
      return copy.innerHTML.replaceAll(' style=""', "") + values.join()
    }
    const open = await Promise.all(views.map(mount))
    await expand(open[0].box)
    const samples = new Float32Array(96000)
    const take = { samples, sampleRate: 48000, bpm: 120, beats: 4 }
    const steps: (() => void)[] = [
      () => s.commit({ song: exampleSong("Vespers") }),
      () => s.track("drums", { enabled: true, volume: 0.31, pan: -0.4 }),
      () => s.track("drums", { volume: 0 }),
      () => s.edit({ volume: 0 }),
      () => s.undo(),
      () => s.track("bass", { solo: true, enabled: true }),
      () => s.edit({ progression: ["Am7", "D7"], bpm: 91 }),
      () => s.track("drums", { variant: 3, instrument: "machine" }),
      () => s.edit({ style: "Funk" }),
      () => s.track("drums", { notes: [{ at: 1, length: 1, pitch: 38, velocity: 0.5 }] }),
      () => s.track("drums", { touch: 0.9 }),
      () => s.commit({ song: { ...s.song, leslie: true }, take }),
      () => s.track("vocal", { enabled: true }),
      () => {
        s.models = { speech: true }
        s.changed()
      },
      () => {
        s.history = [{ text: "Prova", changes: ["Uno"], at: 0, source: "text" }]
        s.working = "Transcribing…"
        s.changed()
      },
      () => s.abortCommands(),
      () => {
        s.exporting = true
        s.progress = 42
        s.changed()
      },
      () => {
        s.exporting = false
        s.progress = undefined
        s.recorder.listening = true
        s.changed()
      },
      () => s.removeTake(),
      () => s.undo(),
      () => s.undo(true),
      () => s.addTrack("lead", "violin"),
      () => s.addTrack("drums", "tr909"),
      () => s.track("lead2", { volume: 0.2, solo: true }),
      () => s.removeTrack("lead2"),
      () => s.undo(),
      () => s.applyStyle("Bossa nova"),
      () => {
        while (trackIds(s.song).length < 32) s.addTrack("percussion", "congas")
      },
      () => s.removeTrack("percussion5"),
      () => s.newSession(),
      ...roles.map((id) => () => s.track(id, id === "vocal" ? { reverb: 1 } : { enabled: true })),
    ]
    const stale: string[] = []
    for (const [i, step] of steps.entries()) {
      step()
      await settle()
      const fresh = await Promise.all(views.map(mount))
      await expand(fresh[0].box)
      for (const [j, { box, root }] of fresh.entries()) {
        if (read(box) !== read(open[j].box)) stale.push(i + "/" + j)
        root.unmount()
      }
    }
    for (const { root } of open) root.unmount()
    s.dispose()
    return { stale, steps: steps.length }
  })
  expect(checked).toEqual({ stale: [], steps: 38 })
})

test("dal catalogo si aggiungono strumenti senza limiti di ruolo, si tolgono, si annulla e si ricarica", async ({
  page,
}) => {
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  await page.goto("/")
  const press = (name: string) => control(page, name).click()
  const pick = async (search: string, name: RegExp, part?: string) => {
    await press("Add instrument")
    if (part) await page.getByLabel("Plays").selectOption({ label: part })
    await page.getByLabel("Search instruments").fill(search)
    await page.getByRole("button", { name }).click()
  }
  const song = async () => parseProject((await download(page, /^Project\s*Tracks/)).toString()).song
  await press("Mixer")
  // The melody is off and untouched, so the first solo instrument takes it.
  await pick("violin", /^Violin/)
  await expect(control(page, "Turn off Melody")).toBeVisible()
  await expect(page.getByLabel("Melody sound")).toHaveValue("violin")
  await expect(control(page, "Remove Melody")).toHaveCount(0)
  await expect(page.locator("#track-lead")).toBeFocused()
  // The second one gets a track of its own, from the keyboard alone.
  await control(page, "Add instrument").press("Enter")
  await expect(page.getByLabel("Search instruments")).toBeFocused()
  await page.keyboard.type("trumpet")
  await page.keyboard.press("ArrowDown")
  await expect(page.getByRole("button", { name: /^Trumpet/ })).toBeFocused()
  await page.keyboard.press("ArrowRight")
  await expect(page.getByRole("button", { name: /^Muted trumpet/ })).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(control(page, "Edit Melody 2")).toBeVisible()
  await expect(page.getByLabel("Melody 2 sound")).toHaveValue("mutedtrumpet")
  await expect(page.locator("#track-lead2")).toBeFocused()
  // The same instrument can do another job.
  await pick("violin", /^Violin/, "Chords")
  await expect(page.getByLabel("Chords sound")).toHaveValue("violin")
  await press("Edit Melody 2")
  await press("Remove Melody 2")
  await expect(control(page, "Edit Melody 2")).toHaveCount(0)
  await press("Undo")
  await expect(control(page, "Edit Melody 2")).toBeVisible()
  await press("Close")
  const before = await song()
  expect(before.tracks.lead2).toMatchObject({ enabled: true, instrument: "mutedtrumpet" })
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const { loadProject } = await import("/src/music/project.ts")
        return Object.keys((await loadProject())?.song.tracks ?? {}).length
      }),
    )
    .toBe(9)
  await page.reload()
  expect(await song()).toEqual(before)
  await press("Mixer")
  await expect(control(page, "Edit Melody 2")).toBeVisible()
  expect(errors).toEqual([])
})

test("un preset non tocca le note scritte, neppure quelle fuori griglia, e la sua band si annulla in un colpo", async ({
  page,
}) => {
  const notes = [
    { pitch: 64, at: 0.09, length: 0.2, velocity: 0.5 },
    { pitch: 64, at: 1 / 3, length: 0.3, velocity: 0.6 },
    { pitch: 60, at: 15.95, length: 0.05, velocity: 0.7 },
  ]
  const project = { song: session() }
  project.song.tracks.piano = { ...project.song.tracks.piano, enabled: true, notes }
  await page.goto("/")
  const press = (name: string) => control(page, name).click()
  const song = async () => parseProject((await download(page, /^Project\s*Tracks/)).toString()).song
  await press("Project menu")
  await page.locator('input[accept*="helium"]').setInputFiles({
    name: "Brano.composer",
    mimeType: "application/json",
    buffer: Buffer.from(projectText(project)),
  })
  await expect(page.getByText("Project opened")).toBeVisible()
  await press("Tempo, chords and style")
  await page.getByLabel("Style preset").selectOption("Bossa nova")
  await expect(page.getByLabel("Style preset")).toHaveValue("Bossa nova")
  const preset = await song()
  expect(preset).toMatchObject({ style: "Bossa nova", bpm: project.song.bpm })
  expect(preset.tracks.piano.notes).toEqual(notes)
  await press("Tempo, chords and style")
  await page.getByRole("button", { name: /^Add the band/ }).click()
  await page.getByLabel("Swing on").selectOption("8")
  await page.getByLabel("Feel").selectOption("laid-back")
  const full = await song()
  for (const [role, sound] of styleInfo["Bossa nova"].band)
    expect(
      trackIds(full).some((id) => roleOf(id) === role && full.tracks[id].instrument === sound),
      sound,
    ).toBe(true)
  expect(full).toMatchObject({ swings: 8, feel: "laid-back" })
  expect(full.tracks.piano.notes).toEqual(notes)
  for (let i = 0; i < 3; i++) await press("Undo")
  expect(await song()).toEqual(preset)
  // Every written note is shown, and editing a cell leaves the others alone.
  await press("Mixer")
  await press("Edit Piano")
  await press("Notes")
  await expect(control(page, "E4 · 1")).toHaveAttribute("aria-pressed", "true")
  await expect(control(page, "E4 · 2")).toHaveAttribute("aria-pressed", "true")
  await press("F4 · 9")
  await page.getByLabel("Bar", { exact: true }).selectOption("3")
  await expect(control(page, "C4 · 16")).toHaveAttribute("aria-pressed", "true")
  await press("Close")
  const edited = (await song()).tracks.piano.notes!
  expect(edited).toHaveLength(4)
  expect(edited).toEqual(expect.arrayContaining(notes))
})

test("a 32 tracce il catalogo riempie ancora i posti liberi e si ferma solo quando servirebbe un’altra traccia", async ({
  page,
}) => {
  const song = session()
  for (let i = 2; i < 26; i++)
    song.tracks[`lead${i}`] = { ...song.tracks.lead, enabled: true, instrument: "violin" }
  await page.goto("/")
  const press = (name: string) => control(page, name).click()
  const pick = async (search: string) => {
    await press("Add instrument")
    await page.getByLabel("Search instruments").fill(search)
    await page.getByLabel("Search instruments").press("Enter")
  }
  await press("Project menu")
  await page.locator('input[accept*="helium"]').setInputFiles({
    name: "Brano.composer",
    mimeType: "application/json",
    buffer: Buffer.from(projectText({ song })),
  })
  await expect(page.getByText("Project opened")).toBeVisible()
  await press("Mixer")
  await pick("808 kit")
  await expect(control(page, "Turn off Drums")).toBeVisible()
  // This one has no place left.
  await pick("909 kit")
  await expect(page.getByRole("alert")).toContainText("up to 32 tracks")
  for (const name of ["organ", "upright bass", "grand piano", "kalimba", "congas", "oboe"]) await pick(name)
  await expect(control(page, "Add instrument")).toBeDisabled()
  await expect(page.getByText("Remove one to add another")).toBeInViewport()
  await press("Edit Melody 2")
  await press("Remove Melody 2")
  await expect(control(page, "Add instrument")).toBeEnabled()
})

test("la ricerca nel catalogo ignora gli accenti e non sceglie nulla da un testo senza lettere", async ({
  page,
}) => {
  await page.goto("/")
  await control(page, "Mixer").click()
  await control(page, "Add instrument").click()
  const search = page.getByLabel("Search instruments")
  for (const text of ["鼓", "!?", "  "]) {
    await search.fill(text)
    await search.press("Enter")
    await expect(page.getByRole("dialog", { name: "Add instrument" })).toBeVisible()
  }
  await search.fill("鼓")
  await expect(page.getByText("No instrument matches.")).toBeVisible()
  await search.fill("cuíca")
  await search.press("Enter")
  await expect(page.getByLabel("Percussion sound")).toHaveValue("cuica")
})
