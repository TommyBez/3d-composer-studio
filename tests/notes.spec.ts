import { expect, test, type Page } from "@playwright/test"
import { restBars } from "../src/music/bars.ts"
import { hitNames } from "../src/music/catalog.ts"
import { exampleSong } from "../src/music/examples.ts"
import { projectText } from "../src/music/project.ts"
import { wholePart } from "../src/music/score.ts"
import { session, trackName, type Note, type Project, type Song, type TrackId } from "../src/music/session.ts"
import { openStudio } from "./page.ts"

const note = (at: number, pitch: number, length = 1, velocity = 0.8): Note => ({
  at,
  length,
  pitch,
  velocity,
})
const brief = (notes?: Note[]) => notes?.map(({ at, pitch, length }) => [at, pitch, length])

// A song with one track, whose notes are known.
function songWith(id: TrackId, notes?: Note[]): Song {
  const song = session()
  song.tracks[id] = { ...song.tracks[id], enabled: true, notes }
  return song
}

let errors: string[] = []
test.afterEach(() => expect(errors).toEqual([]))

async function openNotes(page: Page, song: Song, id: TrackId) {
  const studio = await openStudio(page, { project: { song } })
  errors = studio.errors
  // Sullo schermo piccolo l'editor è una delle parti fra cui scegliere.
  const tab = page.getByRole("button", { name: "Notes", exact: true })
  if (await tab.count()) await tab.click()
  const name = trackName(id, song)
  await page.getByLabel("Track to edit").selectOption(id)
  const roll = page.getByRole("application", { name: name + " notes" })
  await expect(roll).toBeVisible()
  const { mouse } = page
  // Where a beat of a pitch is now on the screen.
  async function at(beat: number, pitch: number) {
    const { x, y, bar, row } = await roll.evaluate((node) => {
      const { left, top } = node.getBoundingClientRect()
      const style = getComputedStyle(node)
      const read = (name: string) => parseFloat(style.getPropertyValue(name))
      return { x: left - node.scrollLeft, y: top - node.scrollTop, bar: read("--bar"), row: read("--row") }
    })
    const pieces = page.locator(".notes-side button")
    const names = await pieces.allTextContents()
    const index = names.length ? names.indexOf(pieceName(pitch)) : 119 - pitch
    expect(index).toBeGreaterThanOrEqual(0)
    return { x: x + (beat * bar) / 4, y: y + (index + 0.5) * row }
  }
  type Place = [beat: number, pitch: number]
  async function click(beat: number, pitch: number, options?: Parameters<typeof mouse.click>[2]) {
    const { x, y } = await at(beat, pitch)
    await mouse.click(x, y, options)
  }
  async function press(...[beat, pitch]: Place) {
    const { x, y } = await at(beat, pitch)
    await mouse.move(x, y)
    await mouse.down()
  }
  async function go(...[beat, pitch]: Place) {
    const { x, y } = await at(beat, pitch)
    await mouse.move(x, y, { steps: 6 })
  }
  async function drag(from: Place, ...to: Place[]) {
    await press(...from)
    for (const place of to) await go(...place)
    await mouse.up()
  }
  const notes = async () => (await studio.saved()).song.tracks[id].notes
  const says = (text: string | RegExp) =>
    expect(page.getByRole("region", { name: "Editor" }).getByRole("status")).toHaveText(text)
  return { roll, at, click, press, go, drag, notes, says }
}
const openProject = (page: Page, project: Project) =>
  page.getByLabel("Open a project file").setInputFiles({
    name: "Altro.composer",
    mimeType: "application/json",
    buffer: Buffer.from(projectText(project)),
  })
const pieceName = (pitch: number) =>
  ({ 44: "Pedal hat", 46: "Open hat", 54: "Tambourine" })[pitch] ?? hitNames[pitch]
const undo = (page: Page) => page.getByRole("button", { name: "Undo", exact: true }).click()
// The panel of the chosen track has the same menu.
const options = (page: Page, track: string) =>
  page.getByRole("region", { name: track, exact: true }).getByRole("button", { name: track + " options" })
const redo = (page: Page) => page.getByRole("button", { name: "Redo", exact: true }).click()

test("Una melodia si scrive a clic, si allunga trascinando e ogni nota è un passo di annulla", async ({
  page,
}) => {
  const { click, drag, notes } = await openNotes(page, songWith("lead", []), "lead")
  await expect(page.getByText("Click anywhere to write the first note")).toBeVisible()
  await click(0.05, 60)
  expect(brief(await notes())).toEqual([[0, 60, 0.5]])
  await click(1.1, 64)
  // Tenendo premuto e andando a destra la nota nuova si allunga fino alla linea dopo il puntatore.
  await drag([2.05, 67], [3.4, 67])
  await click(4.01, 65)
  expect(brief(await notes())).toEqual([
    [0, 60, 0.5],
    [1, 64, 0.5],
    [2, 67, 1.5],
    // La nota nuova è lunga come l'ultima usata.
    [4, 65, 1.5],
  ])
  await expect(page.getByText("Written by hand").first()).toBeVisible()
  await undo(page)
  await undo(page)
  expect(await notes()).toHaveLength(2)
  await redo(page)
  expect(brief(await notes())).toContainEqual([2, 67, 1.5])
})

test("Una nota si sposta nel tempo e in altezza, e il trascinamento si annulla in un colpo", async ({
  page,
}) => {
  const start = [note(0, 60), note(4, 64), note(4, 67), note(20, 40)]
  const { drag, notes, press, go } = await openNotes(page, songWith("piano", start), "piano")
  await drag([0.5, 60], [1.1, 61], [2.55, 63], [3.6, 65])
  expect(brief(await notes())).toEqual([
    [3, 65, 1],
    [4, 64, 1],
    [4, 67, 1],
    [20, 40, 1],
  ])
  await undo(page)
  expect(await notes()).toEqual(start)
  await redo(page)
  expect(brief(await notes())![0]).toEqual([3, 65, 1])
  await undo(page)
  // Tornando al punto di partenza prima di lasciare non è cambiato niente.
  await press(0.5, 60)
  await go(2.5, 66)
  await go(0.5, 60)
  await page.mouse.up()
  expect(await notes()).toEqual(start)
})

test("I bordi cambiano la durata, Alt ignora la griglia", async ({ page }) => {
  const { drag, notes, at } = await openNotes(
    page,
    songWith("lead", [note(2, 67, 2), note(8, 67, 1)]),
    "lead",
  )
  const { x } = await at(4, 67)
  const { y } = await at(4, 67)
  await page.mouse.move(x - 3, y)
  await page.mouse.down()
  await page.mouse.move(x + 30, y, { steps: 5 })
  const end = await at(5.02, 67)
  await page.mouse.move(end.x, end.y, { steps: 5 })
  await page.mouse.up()
  expect(brief(await notes())).toEqual([
    [2, 67, 3],
    [8, 67, 1],
  ])
  const left = await at(8, 67)
  await page.mouse.move(left.x + 2, left.y)
  await page.mouse.down()
  const to = await at(7.27, 67)
  await page.mouse.move(to.x + 2, to.y, { steps: 6 })
  await page.mouse.up()
  expect(brief(await notes())![1]).toEqual([7.25, 67, 1.75])
  await page.keyboard.down("Alt")
  await drag([2.5, 67], [2.8, 66], [3.14, 65])
  await page.keyboard.up("Alt")
  const [free] = (await notes())!
  expect(free.pitch).toBe(65)
  expect(free.at).toBeGreaterThan(2.55)
  expect(free.at).toBeLessThan(2.72)
  expect(free.at % 0.25).not.toBe(0)
})

test("Con Ctrl si trascinano copie, un clic sceglie e dal vuoto parte il rettangolo", async ({ page }) => {
  const start = [note(0, 60), note(1, 64), note(4, 66)]
  const { drag, press, go, click, notes, roll, says } = await openNotes(page, songWith("lead", start), "lead")
  await click(0.5, 60)
  await page.keyboard.down("Control")
  await click(1.5, 64)
  await says(/2 selected/)
  await expect(roll).toHaveCSS("cursor", "copy")
  await drag([0.5, 60], [2.5, 61], [8.5, 60])
  await page.keyboard.up("Control")
  await says(/2 selected/)
  const copied = [...start, note(8, 60), note(9, 64)]
  expect(await notes()).toEqual(copied)
  await undo(page)
  expect(await notes()).toEqual(start)
  // Anche a metà strada: lasciando il tasto si torna a spostare.
  await press(4.5, 66)
  await go(12.5, 65)
  await page.keyboard.down("Control")
  await expect.poll(notes).toEqual([...start, note(12, 65)])
  await page.keyboard.up("Control")
  await expect.poll(notes).toEqual([...start.slice(0, 2), note(12, 65)])
  await page.mouse.up()
  await page.keyboard.down("Control")
  await drag([2.4, 59], [0.4, 65])
  await page.keyboard.up("Control")
  await says(/3 selected/)
  expect(await notes()).toHaveLength(3)
})

test("Doppio clic, tasto destro e Canc tolgono le note", async ({ page }) => {
  const start = [note(0, 60), note(1, 62), note(2, 64), note(3, 65), note(4, 67)]
  const { click, drag, notes, at } = await openNotes(page, songWith("lead", start), "lead")
  const first = await at(0.5, 60)
  await page.mouse.dblclick(first.x, first.y)
  expect(brief(await notes())).toEqual(brief(start.slice(1)))
  await click(1.5, 62, { button: "right" })
  expect(brief(await notes())).toEqual(brief(start.slice(2)))
  await click(2.5, 64)
  await page.keyboard.press("Delete")
  expect(brief(await notes())).toEqual(brief(start.slice(3)))
  // Chi la tocca e la trascina subito la sposta, non la cancella.
  await click(3.5, 65)
  await drag([3.5, 65], [3.5, 60], [3.5, 65])
  expect(await notes()).toHaveLength(2)
  // Un doppio clic su un posto vuoto scrive una nota sola, senza toglierla.
  const empty = await at(8.1, 60)
  await page.mouse.dblclick(empty.x, empty.y)
  expect(await notes()).toHaveLength(3)
  // Il tasto destro continua a togliere le note su cui passa.
  const [from, to] = [await at(3.2, 65), await at(4.6, 67)]
  await page.mouse.move(from.x, from.y)
  await page.mouse.down({ button: "right" })
  await page.mouse.move(to.x, to.y, { steps: 4 })
  await page.mouse.up({ button: "right" })
  // La nota scritta è lunga come l'ultima toccata.
  expect(brief(await notes())).toEqual([[8, 60, 1]])
  await undo(page)
  expect(await notes()).toHaveLength(3)
})

test("Il rettangolo sceglie più note, che si spostano e si scalano insieme", async ({ page }) => {
  const start = [note(0, 60, 1, 0.4), note(1, 62, 1, 0.8), note(2, 64, 1, 0.6), note(3, 72, 1, 0.5)]
  const { drag, notes, press, go, at, roll, click } = await openNotes(page, songWith("lead", start), "lead")
  const { x, y: under } = await at(2.9, 58.6)
  await page.mouse.move(x, under)
  // Il puntatore dice che cosa farà il clic appena si tiene Maiusc, anche da fermo.
  await expect(roll).toHaveCSS("cursor", /^url/)
  await page.keyboard.down("Shift")
  await expect(roll).toHaveCSS("cursor", "crosshair")
  await drag([2.9, 58.6], [1.4, 63], [0.2, 65.4])
  await page.keyboard.up("Shift")
  await expect(page.getByRole("status").filter({ hasText: "3 selected" })).toHaveCount(1)
  await drag([1.5, 62], [5.55, 64])
  expect(brief(await notes())).toEqual([
    [3, 72, 1],
    [4, 62, 1],
    [5, 64, 1],
    [6, 66, 1],
  ])
  // Nella corsia della dinamica le note scelte conservano le proporzioni.
  const { y, height } = (await roll.boundingBox())!
  const stem = await at(5, 64)
  const top = y + height - 1 - 0.8 * 39
  await page.mouse.move(stem.x + 3, top)
  await page.mouse.down()
  await page.mouse.move(stem.x + 3, top + 15.6, { steps: 5 })
  await page.mouse.up()
  const soft = (await notes())!.map((n) => n.velocity)
  for (const [i, expected] of [0.5, 0.2, 0.4, 0.3].entries()) expect(soft[i]).toBeCloseTo(expected, 1)
  // Con lo strumento di selezione un clic nel vuoto non scrive niente.
  await page.getByRole("radio", { name: "Select" }).click()
  await click(9, 60)
  expect(await notes()).toHaveLength(4)
  await press(2.5, 73.4)
  await go(6.9, 61)
  await page.mouse.up()
  await expect(page.getByRole("status").filter({ hasText: "4 selected" })).toHaveCount(1)
  await page.keyboard.press("Control+d")
  expect(await notes()).toHaveLength(8)
})

test("Le note fuori griglia e quelle oltre la fine del loop restano com'erano", async ({ page }) => {
  const start = [
    note(0.09, 64, 0.2, 0.5),
    note(1 / 3, 64, 0.3, 0.6),
    note(15.95, 60, 0.05, 0.7),
    note(18, 62, 1, 0.9),
  ]
  const { click, notes, drag } = await openNotes(page, songWith("piano", start), "piano")
  await click(8, 65)
  const after = (await notes())!
  expect(after).toHaveLength(5)
  expect(after).toEqual(expect.arrayContaining(start))
  // Una nota tra le linee va sulla griglia solo quando la si sposta.
  await drag([0.42, 64], [0.42, 62])
  expect((await notes())!.find((n) => n.pitch === 62 && n.at < 1)?.at).toBe(1 / 3)
  await page.getByRole("button", { name: "Quantize" }).click()
  const last = (await notes())!
  expect(last.find((n) => n.pitch === 62 && n.at < 1)?.at).toBe(0.25)
  expect(last.find((n) => n.pitch === 64)?.at).toBe(0.09)
  expect(last.at(-1)).toEqual(start[3])
})

test("Alla batteria si dipinge e si cancella trascinando sulla riga", async ({ page }) => {
  const { drag, click, notes } = await openNotes(page, songWith("drums", []), "drums")
  await expect(page.getByText("Click a cell to place the first hit")).toBeVisible()
  await drag([0.1, 42], [1.6, 42], [3.9, 42])
  let hits = (await notes())!
  expect(hits.map((n) => n.at)).toEqual(Array.from({ length: 16 }, (_, i) => i / 4))
  expect(hits.every((n) => n.pitch === 42)).toBe(true)
  // Una riga sola: il puntatore può uscirne senza sporcare le altre.
  await drag([0.1, 36], [1.1, 38], [2.1, 36])
  hits = (await notes())!
  expect(hits.filter((n) => n.pitch === 36)).toHaveLength(9)
  expect(hits.filter((n) => n.pitch === 38)).toHaveLength(0)
  await drag([1.1, 42], [2.6, 42])
  hits = (await notes())!
  expect(hits.filter((n) => n.pitch === 42).map((n) => n.at)).toEqual([
    0, 0.25, 0.5, 0.75, 2.75, 3, 3.25, 3.5, 3.75,
  ])
  await undo(page)
  expect((await notes())!.filter((n) => n.pitch === 42)).toHaveLength(16)
  await page.keyboard.down("Control")
  await drag([2.1, 36], [6.1, 38])
  await page.keyboard.up("Control")
  hits = (await notes())!
  expect(hits.filter((n) => n.pitch === 36)).toHaveLength(9)
  expect(hits.filter((n) => n.pitch === 38).map((n) => n.at)).toEqual([6])
  await expect(page.getByRole("button", { name: "Cowbell" })).toHaveCount(0)
  await page.getByRole("button", { name: "All pieces" }).click()
  await click(5.1, 56)
  await page.getByRole("button", { name: "Fewer pieces" }).click()
  // Un pezzo che suona resta sempre in vista.
  await expect(page.getByRole("button", { name: "Cowbell" })).toBeVisible()
})

test("Il canto di Vespers si apre a metà delle sue note e la parte torna automatica", async ({ page }) => {
  const song = exampleSong("Vespers")
  const { notes, roll } = await openNotes(page, song, "lead")
  expect(await roll.evaluate((node) => node.scrollTop)).toBeGreaterThan(0)
  await page.getByRole("button", { name: "Melody back to automatic" }).click()
  await expect(page.getByText(/^Follows/).first()).toBeVisible()
  expect(await notes()).toBeUndefined()
})

test("Con la sola tastiera si scrive, si sposta, si cammina fra le note e si esce", async ({ page }) => {
  const { roll, notes, says } = await openNotes(page, songWith("lead", []), "lead")
  const { keyboard } = page
  // Una sola fermata di Tab, prima e dopo.
  await page.getByRole("button", { name: "Close the editor" }).focus()
  await keyboard.press("Tab")
  await expect(roll).toBeFocused()
  await keyboard.press("Tab")
  await expect(roll).not.toBeFocused()
  await keyboard.press("Shift+Tab")
  await expect(roll).toBeFocused()

  for (const key of ["ArrowRight", "ArrowRight", "ArrowRight", "ArrowRight", "ArrowUp"])
    await keyboard.press(key)
  await says("C#4, bar 1 beat 2")
  await keyboard.press("ArrowUp")
  await keyboard.press("Enter")
  await says("Added D4, bar 1 beat 2")
  // Il cursore aspetta alla fine della nota, pronto per la prossima.
  await keyboard.press("Escape")
  await keyboard.press("Enter")
  expect(brief(await notes())).toEqual([
    [1, 62, 0.5],
    [1.5, 62, 0.5],
  ])
  await keyboard.press("Shift+ArrowUp")
  await keyboard.press("ArrowRight")
  await keyboard.press("Shift+ArrowRight")
  await keyboard.press("Shift+ArrowRight")
  expect(brief(await notes())).toEqual([
    [1, 62, 0.5],
    [1.75, 74, 1],
  ])
  await keyboard.press(",")
  await says("D4, bar 1 beat 2")
  await keyboard.press("Delete")
  await says("1 note deleted")
  await keyboard.press(".")
  await says(/^D5, bar 1 beat 2/)
  await keyboard.press("Control+a")
  await says("1 note selected")
  await keyboard.press("Escape")
  await says("Nothing selected")
  expect(brief(await notes())).toEqual([[1.75, 74, 1]])
  // La barra spaziatrice resta quella della musica.
  await keyboard.press("Space")
  await expect(page.getByRole("button", { name: /^Pause/ })).toBeVisible()
  await keyboard.press("Space")
})

test("Copiare, incollare, duplicare e i comandi del menu", async ({ page }) => {
  const start = [note(0, 60, 1, 0.5), note(1, 64, 0.5, 0.7), note(8, 67, 1, 0.6)]
  const { click, notes, says, drag } = await openNotes(page, songWith("lead", start), "lead")
  const { keyboard } = page
  const menu = async (name: string) => {
    await page.getByRole("button", { name: "More for the notes" }).click()
    await page.getByRole("menuitem", { name }).click()
  }
  await click(0.5, 60)
  // Con Maiuscole un clic aggiunge e toglie, e trascinando non si sposta niente.
  await keyboard.down("Shift")
  await click(1.2, 64)
  await says("C4, bar 1 beat 1, 2 selected")
  await drag([0.5, 60], [1.3, 66])
  await keyboard.up("Shift")
  expect(await notes()).toEqual(start)
  await says("C4, bar 1 beat 1, 2 selected")
  await keyboard.press("Control+c")
  await says("2 notes copied")
  // Incollare continua da dove finiva ciò che è stato copiato, a battute intere di quarti.
  await keyboard.press("Control+v")
  await keyboard.press("Control+v")
  expect(brief(await notes())).toEqual([
    [0, 60, 1],
    [1, 64, 0.5],
    [2, 60, 1],
    [3, 64, 0.5],
    [4, 60, 1],
    [5, 64, 0.5],
    [8, 67, 1],
  ])
  await keyboard.press("Control+x")
  expect(await notes()).toHaveLength(5)
  await menu("Octave up")
  expect((await notes())!.map((n) => n.pitch)).toEqual([72, 76, 72, 76, 79])
  await menu("Select all")
  await says("5 notes selected")
  await menu("Octave down")
  await menu("Humanize velocities")
  const human = (await notes())!
  expect(human.map((n) => n.pitch)).toEqual([60, 64, 60, 64, 67])
  expect(human.some((n) => ![0.5, 0.7, 0.6].includes(n.velocity))).toBe(true)
  await menu("Clear the part")
  expect(await notes()).toEqual([])
  await expect(page.getByText("Click anywhere to write the first note")).toBeVisible()
  await undo(page)
  expect(await notes()).toEqual(human)
  await menu("Back to automatic")
  expect(await notes()).toBeUndefined()
})

test("chi scrive in una traccia che in certe battute riposa non perde le note di quelle battute", async ({
  page,
}) => {
  const song = restBars(session(true), "bass", [0, 2])
  const { roll, notes } = await openNotes(page, song, "bass")
  await roll.focus()
  await page.keyboard.press("Control+a")
  await page.keyboard.press("ArrowUp")
  expect((await notes())!.map((n) => [n.at, n.pitch])).toEqual(
    wholePart(song, "bass").map((n) => [n.at, n.pitch + 1]),
  )
})

test("Annulla, Esc, un altro brano o la traccia tolta nel mezzo di un trascinamento", async ({ page }) => {
  const start = [note(0, 60), note(4, 64)]
  const { press, go, drag, notes, roll } = await openNotes(page, songWith("lead", start), "lead")
  await drag([4.5, 64], [6.5, 64])
  const before = brief(await notes())
  expect(before).toEqual([
    [0, 60, 1],
    [6, 64, 1],
  ])
  // Il gesto è finito: il resto del movimento non cambia più niente.
  await press(0.5, 60)
  await go(2.5, 62)
  await page.keyboard.press("Control+z")
  await go(3.5, 66)
  await page.mouse.up()
  expect(brief(await notes())).toEqual(before)
  // Il Ctrl di Ctrl+Z ne aveva appena fatto una copia.
  await page.keyboard.press("Control+Shift+z")
  expect(brief(await notes())![1]).toEqual([2, 62, 1])
  await undo(page)
  // Esc rimette a posto solo ciò che il trascinamento ha cambiato, non ciò che è venuto prima.
  await press(0.5, 60)
  await go(2.5, 62)
  await page.keyboard.press("Escape")
  await go(3.5, 66)
  await page.mouse.up()
  expect(brief(await notes())).toEqual(before)
  await press(0.5, 60)
  await page.keyboard.press("Escape")
  await page.mouse.up()
  expect(brief(await notes())).toEqual(before)
  // Un altro brano arriva mentre il dito è ancora sul mouse.
  await press(0.5, 60)
  await go(2.5, 62)
  const other = [note(1, 61), note(3, 65), note(9, 58)]
  await openProject(page, { song: songWith("lead", other) })
  await expect(roll).toHaveAccessibleDescription(/^3 notes/)
  await go(3.5, 66)
  await page.mouse.up()
  expect(await notes()).toEqual(other)
  // Subito dopo si scrive come sempre.
  await drag([1.5, 61], [1.5, 63])
  expect(brief(await notes())![0]).toEqual([1, 63, 1])
  await press(3.5, 65)
  await go(5.5, 67)
  await options(page, "Melody").dispatchEvent("click")
  await page.getByRole("menuitem", { name: /^(Delete|Remove)/ }).dispatchEvent("click")
  await expect(roll).toHaveCount(0)
  await page.mouse.move(400, 700)
  await page.mouse.up()
})

test("Suonando, la pagina segue la musica e i tasti si accendono senza passare da React", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const seen = { commits: 0, heard: new Set<string>() }
    Object.assign(window, {
      seen,
      __REACT_DEVTOOLS_GLOBAL_HOOK__: {
        renderers: new Map(),
        supportsFiber: true,
        inject: () => 1,
        onCommitFiberRoot: () => seen.commits++,
        onCommitFiberUnmount() {},
        onPostCommitFiberRoot() {},
        onScheduleFiberRoot() {},
      },
    })
    new MutationObserver((changes) => {
      for (const { target } of changes) seen.heard.add((target as HTMLElement).dataset.pitch!)
    }).observe(document, { subtree: true, attributeFilter: ["data-lit"] })
  })
  const seen = () =>
    page.evaluate(() => {
      const { commits, heard } = (window as unknown as { seen: { commits: number; heard: Set<string> } }).seen
      return { commits, keys: heard.size }
    })
  const scale = Array.from({ length: 32 }, (_, i) => note(i / 2, 60 + (i % 8), 0.5))
  const { roll, at } = await openNotes(page, songWith("lead", scale), "lead")
  // Lo zoom tiene fermo il punto sotto il puntatore, che nella rotella è a pixel interi.
  const { x, y } = await at(5, 64)
  const pointer = Math.round(x)
  const beatAt = () =>
    roll.evaluate((node, x) => {
      const bar = parseFloat(getComputedStyle(node).getPropertyValue("--bar"))
      return ((x - node.getBoundingClientRect().left + node.scrollLeft) / bar) * 4
    }, pointer)
  const under = await beatAt()
  await page.mouse.move(pointer, y)
  await page.keyboard.down("Control")
  await page.mouse.wheel(0, -300)
  await page.keyboard.up("Control")
  await expect.poll(() => roll.evaluate((node) => node.scrollWidth / node.clientWidth)).toBeGreaterThan(3)
  expect(await beatAt()).toBeCloseTo(under, 2)
  await roll.evaluate((node) => node.scrollTo(0, node.scrollTop))
  await expect(page.getByText("Project opened")).toBeHidden()
  await page.getByRole("button", { name: "Play", exact: true }).click()
  await expect.poll(async () => (await seen()).keys).toBeGreaterThan(1)
  const before = await seen()
  await expect.poll(async () => (await seen()).keys).toBe(8)
  await expect.poll(() => roll.evaluate((node) => node.scrollLeft)).toBeGreaterThan(300)
  expect((await seen()).commits).toBe(before.commits)
  // Chi guarda altrove mentre suona non viene riportato indietro.
  await roll.evaluate((node) => node.scrollTo(node.scrollWidth, node.scrollTop))
  const away = await roll.evaluate((node) => node.scrollLeft)
  await page.waitForTimeout(600)
  expect(await roll.evaluate((node) => node.scrollLeft)).toBe(away)
  await page.getByRole("button", { name: /^Pause/ }).click()
  await expect(page.locator(".octave [data-lit]")).toHaveCount(0)
})

test("Dopo una pausa nell'editor non si muove più niente, e Home riporta la linea alla prima battuta", async ({
  page,
}) => {
  const { roll } = await openNotes(page, songWith("lead", [note(0, 60), note(2, 64)]), "lead")
  const moving = () => page.locator(".notes").evaluate((node) => node.getAnimations({ subtree: true }).length)
  const line = async () =>
    (await page.locator(".notes-heads > div").boundingBox())!.x - (await roll.boundingBox())!.x
  await page.getByRole("button", { name: "Play", exact: true }).click()
  await expect.poll(line).toBeGreaterThan(60)
  await page.getByRole("button", { name: /^Pause/ }).click()
  await expect.poll(moving).toBe(0)
  expect(await line()).toBeGreaterThan(60)
  await page.keyboard.press("Home")
  await expect.poll(line).toBe(0)
})

test("Home, un clic sul righello dell'arrangiamento e l'avvio portano l'editor dov'è la musica", async ({
  page,
}) => {
  const { roll } = await openNotes(page, songWith("lead", [note(0, 60)]), "lead")
  for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Zoom the notes in" }).click()
  const left = () => roll.evaluate((node) => Math.round(node.scrollLeft))
  const scroll = (left: number) => roll.evaluate((node, left) => node.scrollTo(left, node.scrollTop), left)
  expect(await left()).toBeGreaterThan(500)
  // La musica è già alla prima battuta.
  await page.keyboard.press("Home")
  await expect.poll(left).toBe(0)
  const ruler = (await page.getByRole("slider", { name: "Position" }).boundingBox())!
  await page.mouse.click(ruler.x + ruler.width * 0.6, ruler.y + ruler.height / 2)
  await expect.poll(left).toBeGreaterThan(1000)
  const there = await left()
  await scroll(0)
  await page.getByRole("button", { name: "Play", exact: true }).click()
  await expect.poll(left).toBeGreaterThanOrEqual(there)
  // Nel suo righello la musica segue il puntatore, e la pagina resta dov'è.
  await page.getByRole("button", { name: /^Pause/ }).click()
  await scroll(0)
  const { x, y } = (await page.locator(".notes-ruler").boundingBox())!
  await page.mouse.move(x + 5, y + 10)
  await page.mouse.down()
  await page.mouse.move(x + 500, y + 10, { steps: 5 })
  await page.mouse.up()
  const line = page.locator(".notes-heads > div").first()
  await expect.poll(async () => (await line.boundingBox())!.x - x).toBeGreaterThan(400)
  expect(await left()).toBe(0)
})

test("Nella corsia si disegna un crescendo e un accordo si muove insieme", async ({ page }) => {
  const start = [note(0, 60, 1, 0.5), note(1, 62, 1, 0.5), note(2, 64, 1, 0.5), note(3, 60, 1, 0.4)]
  start.push(note(3, 64, 1, 0.8))
  const { at, notes, roll } = await openNotes(page, songWith("lead", start), "lead")
  const { y, height } = (await roll.boundingBox())!
  const level = (velocity: number) => y + height - 1 - velocity * 39
  const x = async (beat: number) => (await at(beat, 60)).x + 3
  await page.mouse.move(await x(0), level(0.25))
  await page.mouse.down()
  await page.mouse.move(await x(2), level(0.75), { steps: 7 })
  await page.mouse.up()
  const drawn = (await notes())!.map((n) => n.velocity)
  for (const [i, expected] of [0.25, 0.5, 0.75].entries()) expect(drawn[i]).toBeCloseTo(expected, 1)
  expect(drawn.slice(3)).toEqual([0.4, 0.8])
  // Preso il più forte, l'altro dell'accordo conserva la proporzione.
  await page.mouse.move(await x(3), level(0.8))
  await page.mouse.down()
  await page.mouse.move(await x(3), level(0.4), { steps: 5 })
  await page.mouse.up()
  const chord = (await notes())!.slice(3).map((n) => n.velocity)
  expect(chord[1]).toBeCloseTo(0.4, 1)
  expect(chord[0] / chord[1]).toBeCloseTo(0.5, 2)
  await undo(page)
  await undo(page)
  expect(await notes()).toEqual(start)
  // Con Maiusc tre pixel sono un gradino, e il numero delle note scelte si può scrivere.
  const loudness = async () => (await notes())!.map((n) => Math.round(n.velocity * 127))
  await page.mouse.move(await x(3), level(0.8))
  await page.keyboard.down("Shift")
  await page.mouse.down()
  await page.mouse.move((await x(3)) + 12, level(0.8) - 15, { steps: 5 })
  await page.mouse.up()
  await page.keyboard.up("Shift")
  expect(await loudness()).toEqual([64, 64, 64, 53, 107])
  await roll.focus()
  await page.keyboard.press("Control+a")
  const field = page.getByRole("spinbutton", { name: "Velocity" })
  await expect(field).toHaveValue("70")
  await field.fill("80")
  await field.press("Enter")
  await field.press("ArrowDown")
  await expect.poll(loudness).toEqual([72, 72, 72, 62, 116])
})

test("Mentre si registra le note si guardano e basta", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      value: async () => new AudioContext().createMediaStreamDestination().stream,
    })
  })
  const start = [note(0, 60), note(2, 64)]
  // Lento, perché la registrazione dura quanto il loop.
  const song = { ...songWith("piano", start), bpm: 60 }
  const { click, drag, notes, roll, says } = await openNotes(page, song, "piano")
  await page.keyboard.press("h")
  await expect(page.locator(".notes.locked")).toBeVisible()
  await click(6, 62)
  await says("Finish recording before changing the song")
  await drag([0.5, 60], [3.5, 66])
  await roll.focus()
  await page.keyboard.press("Enter")
  await expect(page.locator(".notes.locked")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.locator(".notes.locked")).toHaveCount(0)
  expect(await notes()).toEqual(start)
  await click(6, 62)
  expect(await notes()).toHaveLength(3)
})

test("La voce mostra la presa, e uno studio vuoto offre da dove cominciare", async ({ page }) => {
  const sampleRate = 8000
  const song = songWith("lead", [])
  song.tracks.vocal = { ...song.tracks.vocal, enabled: true }
  const beats = 8
  const samples = new Float32Array((sampleRate * beats * 60) / song.bpm).map((_, i) => Math.sin(i / 9) / 2)
  const studio = await openStudio(page, {
    project: { song, take: { samples, sampleRate, bpm: song.bpm, beats } },
  })
  errors = studio.errors
  await page.getByLabel("Track to edit").selectOption("vocal")
  const wave = page.getByRole("img", { name: "Voice recording, 2 bars" })
  await expect(wave).toBeVisible()
  await expect(page.getByText("2 bars recorded · repeats until the end of the loop")).toBeVisible()
  await expect(page.getByRole("button", { name: "Record your voice again" })).toBeEnabled()
  // Un clic sull'onda porta lì la musica.
  const { x, y, width, height } = (await wave.boundingBox())!
  await page.mouse.click(x + width * 0.505, y + height / 2)
  await expect(page.getByRole("group", { name: "Song", exact: true })).toContainText("3.1.1")
  await options(page, "Voice").click()
  await page.getByRole("menuitem", { name: "Remove Voice" }).click()
  await expect(wave).toHaveCount(0)
  await options(page, "Melody").click()
  await page.getByRole("menuitem", { name: "Remove Melody" }).click()
  await expect(page.getByRole("heading", { name: "No notes yet" })).toBeVisible()
  await page.locator(".notes-start").getByRole("button", { name: "Add instrument" }).click()
  await expect(page.getByRole("dialog").first()).toBeVisible()
})

test.describe("Con le dita", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test("un tocco scrive, uno scorrimento no, e una nota scelta si trascina", async ({ page }) => {
    const start = [note(0, 72), note(2, 67)]
    const { at, notes, roll } = await openNotes(page, songWith("lead", start), "lead")
    const cdp = await page.context().newCDPSession(page)
    type Point = { x: number; y: number }
    const send = (type: "touchStart" | "touchMove" | "touchEnd", ...touchPoints: Point[]) =>
      cdp.send("Input.dispatchTouchEvent", { type, touchPoints })
    const between = (a: Point, b: Point, part: number) => ({
      x: a.x + (b.x - a.x) * part,
      y: a.y + (b.y - a.y) * part,
    })
    async function slide(from: Point, to: Point, rest = 0) {
      await send("touchStart", from)
      await page.waitForTimeout(rest)
      for (let i = 1; i <= 8; i++) await send("touchMove", between(from, to, i / 8))
      await send("touchEnd")
    }
    const { tap } = page.touchscreen
    const touch = async (beat: number, pitch: number) => {
      const { x, y } = await at(beat, pitch)
      await tap.call(page.touchscreen, x, y)
    }

    await touch(1.1, 69)
    expect(brief(await notes())).toContainEqual([1, 69, 0.5])
    // Il dito che scorre porta altrove la pagina senza scrivere né spostare niente.
    const place = () => roll.evaluate((node) => node.scrollTop)
    // Without the finger the page goes on by itself for a while.
    async function still() {
      let last: number | undefined
      for (let now = await place(); now !== last; now = await place()) {
        last = now
        await page.waitForTimeout(150)
      }
      return last!
    }
    const top = await place()
    await slide(await at(0.5, 72), await at(0.5, 69))
    await expect.poll(place).toBeLessThan(top - 55)
    const there = await still()
    expect(await notes()).toHaveLength(3)
    // Chi la ferma con un tocco mentre va da sola non scrive neanche lui.
    const { x, y } = await at(3.5, 70)
    await slide(await at(0.5, 66), await at(0.5, 73))
    await tap.call(page.touchscreen, x, y)
    expect(await still()).toBeGreaterThan(there + 100)
    expect(await notes()).toHaveLength(3)
    await roll.evaluate((node, top) => node.scrollTo(0, top), there)
    await still()
    // Una nota toccata è scelta: da lì in poi il dito la porta con sé.
    await touch(2.5, 67)
    await slide(await at(2.5, 67), await at(1.5, 70))
    expect(brief(await notes())).toContainEqual([1, 70, 1])
    // Chi tiene premuto non deve toccarla prima.
    await slide(await at(0.5, 72), await at(0.5, 74), 350)
    expect(brief(await notes())).toContainEqual([0, 74, 1])
    // Due dita ingrandiscono, senza scrivere.
    const [a, b] = [await at(1, 72), await at(2, 66)]
    const middle = between(a, b, 0.5)
    const before = await roll.evaluate((node) => node.scrollWidth)
    await send("touchStart", between(middle, a, 0.6))
    await send("touchStart", between(middle, a, 0.6), between(middle, b, 0.6))
    for (let i = 7; i <= 14; i++)
      await send("touchMove", between(middle, a, i / 10), between(middle, b, i / 10))
    await send("touchEnd")
    await expect.poll(() => roll.evaluate((node) => node.scrollWidth)).toBeGreaterThan(before * 1.5)
    expect(await notes()).toHaveLength(3)
    // Un doppio tocco toglie.
    await touch(1.2, 70)
    await touch(1.2, 70)
    expect(await notes()).toHaveLength(2)
    await undo(page)
    expect(await notes()).toHaveLength(3)
  })
})
