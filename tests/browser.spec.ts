import { readFile } from "node:fs/promises"
import { expect, test, type Page } from "@playwright/test"
import { exampleSong } from "../src/music/examples.ts"
import { parseProject } from "../src/music/project.ts"
import { roleOf, session, styleInfo, styles, trackIds, type Project } from "../src/music/session.ts"
import { openStudio } from "./page.ts"

const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true })
const search = (page: Page) => page.getByLabel("Search instruments")
// The rows of the browser: the menus of the top bar have options as well.
const sounds = (page: Page) => page.locator("dialog").getByRole("listbox").getByRole("option")
const names = (page: Page) =>
  sounds(page).evaluateAll((rows) => rows.map((row) => row.getAttribute("aria-label")!.split(", ")[0]))
const track = (page: Page, name: string) => button(page, name)
// The panel of the chosen track has the same menu.
const options = (page: Page, track: string) =>
  page.getByRole("region", { name: track, exact: true }).getByRole("button", { name: track + " options" })
async function addInstrument(page: Page) {
  await button(page, "Add instrument").first().click()
  await expect(search(page)).toBeFocused()
}
async function pick(page: Page, text: string, part?: string) {
  await addInstrument(page)
  if (part) await page.getByLabel("Plays", { exact: true }).selectOption({ label: part })
  await search(page).fill(text)
  await sounds(page).first().dblclick()
}
async function replaceSound(page: Page, track: string) {
  await options(page, track).click()
  await page.getByRole("menuitem", { name: "Replace instrument…" }).click()
  await expect(page.getByRole("dialog", { name: "Sound of " + track })).toBeVisible()
  await expect(search(page)).toBeFocused()
}
const emptyStudio = (page: Page) => button(page, "Empty studio").click()

// The loudest sample that has just gone to the speakers, whoever plays it.
async function ears(page: Page) {
  await page.addInitScript(() => {
    const connect = AudioNode.prototype.connect as (...to: unknown[]) => unknown
    const taps: AnalyserNode[] = []
    AudioNode.prototype.connect = function (this: AudioNode, ...to: unknown[]) {
      const [node] = to
      if (node instanceof AudioDestinationNode && node.context instanceof AudioContext) {
        const tap = new AnalyserNode(node.context, { fftSize: 8192 })
        connect.call(this, tap)
        taps.push(tap)
      }
      return connect.apply(this, to)
    } as typeof AudioNode.prototype.connect
    const samples = new Float32Array(8192)
    Object.assign(window, {
      loudness: () =>
        Math.max(
          0,
          ...taps.map((tap) => {
            tap.getFloatTimeDomainData(samples)
            return samples.reduce((top, n) => Math.max(top, Math.abs(n)), 0)
          }),
        ),
    })
  })
  const loudness = () => page.evaluate(() => (window as unknown as { loudness(): number }).loudness())
  return {
    sound: () => expect.poll(loudness, { intervals: [40] }).toBeGreaterThan(0.004),
    silence: () => expect.poll(loudness).toBeLessThan(0.0005),
  }
}

// No model answers, and nobody may ask one.
async function withoutModels(page: Page) {
  const asked: string[] = []
  await page.route("**/studio-api/*", (route) => {
    if (route.request().url().endsWith("/status")) return route.fulfill({ json: { speech: false } })
    asked.push(route.request().url())
    return route.abort()
  })
  return asked
}

// Songs already in the library, the first one the latest.
async function keep(page: Page, projects: Project[]) {
  await page.evaluate(async (projects) => {
    const { saveProject } = await import("/src/music/library.ts")
    for (const project of projects.reverse()) {
      await saveProject(project, { current: false })
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }, projects)
}
async function openLibrary(page: Page) {
  await button(page, "Project menu").click()
  await page.getByRole("menuitem", { name: "Songs and examples…" }).click()
  await expect(page.getByRole("dialog", { name: "Songs" })).toBeVisible()
}
const songs = (page: Page) => page.getByRole("list", { name: "Your songs" }).getByRole("listitem")

test("un suono prende il posto libero della sua parte, il secondo una traccia sua, e tutto si annulla", async ({
  page,
}) => {
  const { errors, saved } = await openStudio(page)
  await emptyStudio(page)
  await pick(page, "violin")
  await expect(track(page, "Melody")).toHaveAttribute("aria-pressed", "true")
  await expect(track(page, "Melody")).toBeInViewport()
  // The second one gets a track of its own, from the keyboard alone.
  await button(page, "Add instrument").press("Enter")
  await expect(search(page)).toBeFocused()
  await page.keyboard.type("trumpet")
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("ArrowDown")
  await expect(sounds(page).nth(1)).toHaveAttribute("aria-selected", "true")
  await expect(sounds(page).nth(1)).toHaveAccessibleName(/^Muted trumpet/)
  await page.keyboard.press("Enter")
  await expect(track(page, "Melody 2")).toHaveAttribute("aria-pressed", "true")
  // The same instrument can do another job.
  await pick(page, "violin", "Chords")
  await expect(track(page, "Chords")).toHaveAttribute("aria-pressed", "true")
  const { tracks } = (await saved()).song
  expect(tracks.lead).toMatchObject({ enabled: true, instrument: "violin" })
  expect(tracks.lead2).toMatchObject({ enabled: true, instrument: "mutedtrumpet" })
  expect(tracks.harmony).toMatchObject({ enabled: true, instrument: "violin" })
  await button(page, "Undo").click()
  await button(page, "Undo").click()
  await expect(track(page, "Melody 2")).toHaveCount(0)
  await button(page, "Redo").click()
  await expect(track(page, "Melody 2")).toBeVisible()
  expect(errors).toEqual([])
})

test("gli ultimi suoni scelti vengono per primi, anche se la loro traccia non c'è più", async ({ page }) => {
  const { errors } = await openStudio(page)
  await emptyStudio(page)
  await pick(page, "trumpet")
  await pick(page, "marimba")
  await options(page, "Melody").click()
  await page.getByRole("menuitem", { name: "Remove Melody" }).click()
  await expect(track(page, "Melody")).toHaveCount(0)
  await addInstrument(page)
  await page.getByRole("tab", { name: /^Recent/ }).click()
  expect(await names(page)).toEqual(["Marimba", "Trumpet"])
  expect(errors).toEqual([])
})

test("la ricerca trova nomi, famiglie, parti e stili senza badare agli accenti, e da un testo senza lettere non sceglie nulla", async ({
  page,
}) => {
  const { saved } = await openStudio(page)
  await emptyStudio(page)
  await addInstrument(page)
  for (const text of ["鼓", "!?", "  "]) {
    await search(page).fill(text)
    await search(page).press("Enter")
    await expect(page.getByRole("dialog", { name: "Add instrument" })).toBeVisible()
  }
  await search(page).fill("鼓")
  await expect(page.getByText("No instrument matches.")).toBeVisible()
  await expect(button(page, "Add")).toBeDisabled()
  await search(page).fill("PIANO")
  expect((await names(page)).slice(0, 6)).toContain("Grand piano")
  await search(page).fill("woodwinds")
  expect(await names(page)).toEqual(expect.arrayContaining(["Flute", "Oboe", "Clarinet"]))
  // The band of a style, each one with its part.
  await search(page).fill("bossa")
  const band = await sounds(page).evaluateAll((rows) => rows.map((row) => row.id.split("-").slice(1)))
  expect(band.slice(0, styleInfo["Bossa nova"].band.length)).toEqual(styleInfo["Bossa nova"].band)
  // Escape goes back to the families first, and only then to the song.
  await search(page).press("Escape")
  await expect(search(page)).toHaveValue("")
  await search(page).fill("cuíca")
  await search(page).press("Enter")
  await expect(track(page, "Percussion")).toHaveAttribute("aria-pressed", "true")
  expect((await saved()).song.tracks.percussion).toMatchObject({ enabled: true, instrument: "cuica" })
})

test("a 32 tracce i suoni riempiono ancora i posti liberi e si fermano solo quando servirebbe un’altra traccia", async ({
  page,
}) => {
  const song = session()
  for (let i = 2; i < 26; i++)
    song.tracks[`lead${i}`] = { ...song.tracks.lead, enabled: true, instrument: "violin" }
  await openStudio(page, { project: { song } })
  const pick = async (text: string) => {
    if (!(await search(page).isVisible())) await addInstrument(page)
    await search(page).fill(text)
    await search(page).press("Enter")
  }
  await pick("808 kit")
  await expect(track(page, "Drums")).toBeInViewport()
  // This one has no place left.
  await pick("909 kit")
  await expect(page.locator("dialog").getByRole("alert")).toContainText("up to 32 tracks")
  await expect(button(page, "Add")).toBeDisabled()
  for (const name of ["organ", "upright bass", "grand piano", "kalimba", "congas", "oboe"]) await pick(name)
  await expect(button(page, "Add instrument")).toBeDisabled()
  await options(page, "Melody 2").click()
  await page.getByRole("menuitem", { name: "Remove Melody 2" }).click()
  await expect(button(page, "Add instrument")).toBeEnabled()
})

test("frecce, clic e tasti fanno sentire ogni suono senza cambiare il brano", async ({ page }) => {
  const { sound, silence } = await ears(page)
  const { errors, saved } = await openStudio(page, { project: { song: session(true), name: "Disco" } })
  const before = (await saved()).song
  await addInstrument(page)
  await page.keyboard.press("ArrowDown")
  await sound()
  // Another family, a click on a sound, a key of the small piano.
  await page.keyboard.press("ArrowRight")
  await sounds(page).filter({ hasText: "Harpsichord" }).click()
  await expect(sounds(page).filter({ hasText: "Harpsichord" })).toHaveAttribute("aria-selected", "true")
  await sound()
  const piano = page.getByRole("slider", { name: "Try a note" })
  await piano.focus()
  await silence()
  await page.keyboard.press("ArrowRight")
  await sound()
  // A best match is only pointed at, until one asks to hear it.
  await silence()
  await search(page).fill("marimba")
  await expect(sounds(page).first()).toHaveAttribute("aria-selected", "true")
  await silence()
  await page.keyboard.press("ArrowDown")
  await sound()
  await page.keyboard.press("Escape")
  await page.keyboard.press("Escape")
  await expect(page.locator("dialog")).toHaveCount(0)
  await silence()
  expect((await saved()).song).toEqual(before)
  expect(errors).toEqual([])
})

test("il suono di una traccia si prova dentro il brano che suona, e andarsene non è scegliere", async ({
  page,
}) => {
  const { sound } = await ears(page)
  const { errors, saved } = await openStudio(page, { project: { song: session(true), name: "Disco" } })
  const before = (await saved()).song
  await button(page, "Play").click()
  await sound()
  await replaceSound(page, "Chords")
  const now = sounds(page).filter({ hasText: "Organ" }).first()
  await expect(now).toHaveAttribute("aria-selected", "true")
  await expect(now).toHaveAccessibleName(/Now$/)
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("ArrowDown")
  await sound()
  await page.keyboard.press("Escape")
  await expect(page.locator("dialog")).toHaveCount(0)
  expect((await saved()).song).toEqual(before)
  expect(errors).toEqual([])
})

test("il suono di una traccia si sostituisce in un solo passo mentre il brano suona", async ({ page }) => {
  const { errors, saved } = await openStudio(page, { project: { song: session(true), name: "Disco" } })
  const before = (await saved()).song
  await replaceSound(page, "Chords")
  // A button that is clicked gives up the focus: the letters are still a
  // search, and not the shortcuts of the song behind.
  await button(page, "Hear it in the song").click()
  await page.keyboard.type("choir")
  await expect(search(page)).toHaveValue("choir")
  await page.keyboard.press("Enter")
  await expect(page.locator("dialog")).toHaveCount(0)
  await expect(button(page, "Pause")).toBeVisible()
  expect((await saved()).song.tracks.harmony.instrument).toBe("aahs")
  await page.keyboard.press("Control+z")
  expect((await saved()).song).toEqual(before)
  expect(errors).toEqual([])
})

test("si inizia da uno stile o da un esempio, senza microfono e senza modelli", async ({ page }) => {
  const asked = await withoutModels(page)
  const { sound } = await ears(page)
  const { errors, saved } = await openStudio(page)
  await expect(page.getByRole("heading", { name: "What do you want to hear?" })).toBeVisible()
  await page
    .getByRole("region", { name: "Start with a style" })
    .getByRole("button", { name: /^Funk/ })
    .click()
  await sound()
  const { song } = await saved()
  expect(song).toMatchObject({ style: "Funk", bpm: styleInfo.Funk.bpm })
  for (const [role, instrument] of styleInfo.Funk.band)
    expect(
      trackIds(song).some((id) => {
        const { enabled, instrument: played } = song.tracks[id]
        return roleOf(id) === role && enabled && played === instrument
      }),
      instrument,
    ).toBe(true)
  for (const name of ["Vespers", "Nocturne", "Disco"] as const) {
    await openLibrary(page)
    await page.getByRole("region", { name: "Examples" }).getByRole("button", { name }).click()
    await expect(button(page, "Pause")).toBeVisible()
    await expect(page.getByLabel("Song name")).toHaveValue(name)
    const example = await saved()
    expect(example.song).toEqual(exampleSong(name))
    expect(example.take).toBeUndefined()
  }
  expect(asked).toEqual([])
  expect(errors).toEqual([])
})

test("tutti gli stili si aprono sul posto, si cercano e suonano con un clic", async ({ page }) => {
  const { sound } = await ears(page)
  const { errors, saved } = await openStudio(page)
  const shelf = page.getByRole("region", { name: "Start with a style" })
  const tiles = shelf.getByRole("listitem")
  await expect(tiles).toHaveCount(8)
  await button(page, "All styles").click()
  await expect(tiles).toHaveCount(styles.length - 1)
  await page.getByLabel("Find a style").fill("blues")
  await shelf.getByRole("button", { name: /^Blues/ }).click()
  await sound()
  const { song } = await saved()
  expect(song).toMatchObject({ style: "Blues", bpm: styleInfo.Blues.bpm })
  expect(song.progression).toHaveLength(12)
  await expect(page.getByLabel("Song name")).toHaveAttribute("placeholder", "Blues in E major")
  expect(errors).toEqual([])
})

test("il secondo clic di chi ne fa due non preme quello che viene dopo", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  const { errors } = await openStudio(page)
  await page
    .getByRole("region", { name: "Start with a style" })
    .getByRole("button", { name: /^Epic/ })
    .dblclick()
  await expect(button(page, "Pause")).toBeVisible()
  // The song begins with its band: there is nothing before it.
  await expect(button(page, "Undo")).toBeDisabled()
  await openLibrary(page)
  await button(page, "New song").dblclick()
  await expect(page.getByRole("heading", { name: "What do you want to hear?" })).toBeVisible()
  await expect(button(page, "Play")).toBeVisible()
  expect(errors).toEqual([])
})

test("annullare non esce dal brano, che ritrova i suoi passi quando si torna", async ({ page }) => {
  const { errors } = await openStudio(page, { project: { song: exampleSong("Vespers"), name: "Uno" } })
  const name = page.getByLabel("Song name")
  const undo = button(page, "Undo")
  await expect(undo).toBeDisabled()
  await name.fill("Due")
  await name.press("Enter")
  await button(page, "Project menu").click()
  await page.getByRole("menuitem", { name: "New song" }).click()
  await expect(name).toHaveValue("")
  await expect(undo).toBeDisabled()
  await button(page, "Back to Due").click()
  await expect(name).toHaveValue("Due")
  await undo.click()
  await expect(name).toHaveValue("Uno")
  await expect(undo).toBeDisabled()
  await page.keyboard.press("ControlOrMeta+z")
  await expect(name).toHaveValue("Uno")
  expect(errors).toEqual([])
})

test("un brano senza nome si chiama allo stesso modo ovunque, e due uguali hanno un numero", async ({
  page,
}) => {
  await openStudio(page)
  const name = page.getByLabel("Song name")
  const styles = page.getByRole("region", { name: "Start with a style" })
  await styles.getByRole("button", { name: /^House/ }).click()
  await expect(name).toHaveAttribute("placeholder", "House in A minor")
  await button(page, "Project menu").click()
  await page.getByRole("menuitem", { name: "New song" }).click()
  await styles.getByRole("button", { name: /^House/ }).click()
  await expect(name).toHaveAttribute("placeholder", "House in A minor 2")
  await expect(page).toHaveTitle("House in A minor 2 · 3D Composer Studio")
  await openLibrary(page)
  await expect(songs(page).locator("b")).toHaveText(["House in A minor 2", "House in A minor"])
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    button(page, "Save a copy of House in A minor 2").click(),
  ])
  expect(file.suggestedFilename()).toBe("House in A minor 2.composer")
})

test("un brano si duplica dal menu e dalla libreria, dove cambia anche nome", async ({ page }) => {
  const { errors } = await openStudio(page, { project: { song: exampleSong("Vespers"), name: "Uno" } })
  await button(page, "Project menu").click()
  await page.getByRole("menuitem", { name: "Duplicate song" }).click()
  await expect(page.getByLabel("Song name")).toHaveValue("Uno 2")
  await expect(button(page, "Back to Uno")).toBeVisible()
  await openLibrary(page)
  const names = songs(page).locator("b")
  await expect(names).toHaveText(["Uno 2", "Uno"])
  await button(page, "Duplicate Uno").click()
  await expect(names).toHaveText(["Uno 2", "Uno", "Uno 3"])
  await expect(page.locator("[aria-current=true]")).toContainText("Uno 2")
  await button(page, "Rename Uno 3").click()
  await page.keyboard.type("Sera")
  await page.keyboard.press("Enter")
  await expect(names).toHaveText(["Uno 2", "Uno", "Sera"])
  // Pressed once a name opens the song, pressed twice it can be written.
  await names.nth(1).dblclick()
  await page.keyboard.type("Nessuno")
  await page.keyboard.press("Escape")
  await expect(names).toHaveText(["Uno 2", "Uno", "Sera"])
  await page.reload()
  await openLibrary(page)
  await expect(names).toHaveText(["Uno 2", "Uno", "Sera"])
  await names.nth(2).click()
  await expect(page.getByLabel("Song name")).toHaveValue("Sera")
  expect(errors).toEqual([])
})

test("la pagina iniziale riapre i brani più recenti, un file e lo studio vuoto", async ({ page }) => {
  const { errors, saved } = await openStudio(page)
  await keep(page, [
    { song: exampleSong("Vespers"), name: "Prima" },
    { song: { ...session(true), style: "House" } },
    { song: exampleSong("Nocturne"), name: "Terza" },
    { song: session(true), name: "Quarta" },
  ])
  await page.reload()
  const own = page.getByRole("region", { name: "Your songs" }).getByRole("listitem")
  await expect(own).toHaveCount(3)
  await expect(own.nth(1)).toContainText("House in D minor")
  await own.filter({ hasText: "Prima" }).click()
  await expect(page.getByLabel("Song name")).toHaveValue("Prima")
  expect((await saved()).song).toEqual(exampleSong("Vespers"))
  await button(page, "Project menu").click()
  await page.getByRole("menuitem", { name: "New song" }).click()
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), button(page, "Open a file").click()])
  await chooser.setFiles({
    name: "Rotto.composer",
    mimeType: "application/json",
    buffer: Buffer.from("{}"),
  })
  await expect(page.getByRole("alert")).toContainText("Choose a .composer project")
  await emptyStudio(page)
  await expect(page.locator(".arranger-empty").getByRole("button", { name: "Add instrument" })).toBeVisible()
  expect(errors).toEqual([])
})

test("la libreria cerca, apre, elimina e riporta i brani", async ({ page }) => {
  const { errors } = await openStudio(page, { project: { song: session(true), name: "Aperto" } })
  await openLibrary(page)
  await expect(songs(page)).toHaveCount(1)
  await expect(page.getByLabel("Search songs")).toHaveCount(0)
  await page.keyboard.press("Escape")
  const vespers = exampleSong("Vespers")
  await keep(page, [
    { song: vespers, name: "Caffè lungo" },
    ...Array.from({ length: 9 }, (_, i) => ({ song: session(true), name: "Prova " + (i + 1) })),
  ])
  await openLibrary(page)
  await expect(songs(page)).toHaveCount(11)
  await expect(page.locator("[aria-current=true]")).toContainText("Aperto")
  // By name without accents, by key and by instrument.
  const field = page.getByLabel("Search songs")
  await field.fill("caffe")
  await expect(songs(page)).toHaveCount(1)
  await field.fill("prova d minor")
  await expect(songs(page)).toHaveCount(9)
  await field.fill("nessuno")
  await expect(page.getByText("No song matches.")).toBeVisible()
  await field.press("Escape")
  // Two in a row, and both come back where they were.
  const order = await songs(page).locator("b").allTextContents()
  await button(page, "Delete Prova 1").click()
  await button(page, "Delete Prova 2").click()
  await expect(songs(page)).toHaveCount(9)
  await expect(page.getByText("2 songs deleted")).toBeVisible()
  await page.locator("dialog").getByRole("button", { name: "Undo" }).click()
  await expect(songs(page).locator("b")).toHaveText(order)
  // With the keyboard, and for good once the library is closed.
  await field.fill("prova 3")
  await field.press("ArrowDown")
  await page.keyboard.press("Delete")
  await expect(songs(page)).toHaveCount(0)
  await page.keyboard.press("Escape")
  await page.keyboard.press("Escape")
  await openLibrary(page)
  await expect(songs(page)).toHaveCount(10)
  await field.fill("caffe")
  await field.press("Enter")
  await expect(page.locator("dialog")).toHaveCount(0)
  await expect(page.getByLabel("Song name")).toHaveValue("Caffè lungo")
  expect(errors).toEqual([])
})

test("l'elenco dei brani segue quello che accade in un'altra scheda", async ({ page, context }) => {
  const { errors, saved } = await openStudio(page, { project: { song: session(true), name: "Aperto" } })
  await saved()
  await openLibrary(page)
  const names = songs(page).locator("b")
  await expect(names).toHaveText(["Aperto"])
  const other = await context.newPage()
  await openStudio(other)
  await keep(other, [{ song: exampleSong("Vespers"), name: "Sera" }])
  await expect(names).toHaveText(["Sera", "Aperto"])
  await openLibrary(other)
  await button(other, "Rename Sera").click()
  await other.keyboard.type("Notte")
  await other.keyboard.press("Enter")
  await expect(names).toHaveText(["Notte", "Aperto"])
  await button(other, "Delete Notte").click()
  await other.keyboard.press("Escape")
  await expect(names).toHaveText(["Aperto"])
  // The start page has the same songs, the latest ones.
  await page.keyboard.press("Escape")
  await button(page, "Project menu").click()
  await page.getByRole("menuitem", { name: "New song" }).click()
  const own = page.getByRole("region", { name: "Your songs" }).getByRole("listitem")
  await expect(own).toHaveCount(1)
  await keep(other, [{ song: exampleSong("Nocturne"), name: "Alba" }])
  await expect(own.first()).toContainText("Alba")
  expect(errors).toEqual([])
})

test("il brano aperto si elimina e torna con la sua voce", async ({ page }) => {
  const song = session(true)
  song.tracks.vocal.enabled = true
  const take = { samples: new Float32Array(16000).fill(0.25), sampleRate: 8000, bpm: 120, beats: 4 }
  const { errors, saved } = await openStudio(page, { project: { song, take, name: "Con la voce" } })
  await saved()
  await openLibrary(page)
  await expect(songs(page)).toContainText("with a voice")
  await button(page, "Delete Con la voce").click()
  await expect(page.getByText("No songs yet.")).toBeVisible()
  await expect(page.getByLabel("Song name")).toHaveValue("")
  await page.locator("dialog").getByRole("button", { name: "Undo" }).click()
  await expect(songs(page)).toHaveCount(1)
  await expect(page.getByLabel("Song name")).toHaveValue("Con la voce")
  await page.keyboard.press("Escape")
  const back = await saved()
  expect(back.song).toEqual(song)
  expect(back.take).toMatchObject({ sampleRate: 8000, bpm: 120, beats: 4 })
  // Deleted and left: a new song begins from the start page.
  await openLibrary(page)
  await button(page, "Delete Con la voce").click()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("heading", { name: "What do you want to hear?" })).toBeVisible()
  expect(errors).toEqual([])
})

test("la copia di un brano chiuso è il file che lo riapre", async ({ page }) => {
  await openStudio(page, { project: { song: session(true) } })
  const song = exampleSong("Nocturne")
  await keep(page, [{ song, name: "Notte / 2" }])
  await openLibrary(page)
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    button(page, "Save a copy of Notte / 2").click(),
  ])
  expect(file.suggestedFilename()).toBe("Notte   2.composer")
  expect(parseProject(await readFile(await file.path(), "utf8"))).toEqual({ song, name: "Notte / 2" })
  // The open song has not moved.
  await expect(page.locator("[aria-current=true]")).toContainText("Test")
})
