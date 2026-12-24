import { readFile } from "node:fs/promises"
import { expect, test, type Page } from "@playwright/test"
import { encodeWav } from "../src/audio/encoding.ts"
import { exampleSong } from "../src/music/examples.ts"
import { parseProject, validateSong, validateTake } from "../src/music/project.ts"
import { barOf, wholePart } from "../src/music/score.ts"
import {
  addTrack,
  maxBars,
  roleOf,
  session,
  setTrack,
  styleInfo,
  trackIds,
  type Song,
  type Take,
  type TrackId,
} from "../src/music/session.ts"
import { playTwice } from "../src/ui/dialogs/song-sheet.ts"
import { openStudio } from "./page.ts"
import { melody, pitches } from "./sung-input.ts"

const dialog = (page: Page) => page.getByRole("dialog", { name: "Song", exact: true })
async function openSong(page: Page, song: Song = session(true)) {
  const studio = await openStudio(page, { project: { song } })
  await page.getByRole("button", { name: "Style, groove and chords" }).click()
  await expect(dialog(page)).toBeVisible()
  return { ...studio, song: async () => (await studio.saved()).song }
}
const bar = (page: Page, at: number) => dialog(page).getByLabel("Chord of bar " + at, { exact: true })
const sheet = (page: Page) =>
  dialog(page)
    .getByLabel(/^Chord of bar/)
    .evaluateAll((cells) => cells.map((cell) => (cell as HTMLInputElement).value).join(" "))

test("uno stile si applica subito, lascia le note scritte, e la sua band si annulla in un colpo", async ({
  page,
}) => {
  const notes = [
    { pitch: 64, at: 0.09, length: 0.2, velocity: 0.5 },
    { pitch: 64, at: 1 / 3, length: 0.3, velocity: 0.6 },
    { pitch: 60, at: 15.95, length: 0.05, velocity: 0.7 },
  ]
  const mine = session()
  mine.tracks.piano = { ...mine.tracks.piano, enabled: true, notes }
  const { errors, song } = await openSong(page, mine)
  const panel = dialog(page)
  await expect(panel.getByText("Every part here is written")).toBeVisible()
  await panel.getByRole("option", { name: /^Bossa nova/ }).click()
  await expect(panel.getByRole("heading", { name: "Bossa nova" })).toBeVisible()
  await expect(panel.getByText("Your notes stay as they are.")).toBeVisible()
  const preset = await song()
  expect(preset).toMatchObject({ style: "Bossa nova", bpm: mine.bpm })
  expect(preset.tracks.piano.notes).toEqual(notes)

  await panel.getByRole("button", { name: "Switch to its band" }).click()
  await expect(panel.getByRole("button", { name: "The band plays" })).toBeDisabled()
  const arrived = panel.getByText("Upright bass, Electric piano, Shaker, Flute and Brushes joined.")
  await expect(arrived).toBeVisible()
  await panel.getByRole("radio", { name: "1/16" }).click()
  await panel.getByRole("radio", { name: "On the grid" }).click()
  const full = await song()
  for (const [role, sound] of styleInfo["Bossa nova"].band)
    expect(
      trackIds(full).some((id) => roleOf(id) === role && full.tracks[id].instrument === sound),
      sound,
    ).toBe(true)
  expect(full).toMatchObject({ swings: 16, feel: "grid" })
  expect(full.tracks.piano.notes).toEqual(notes)
  for (let i = 0; i < 3; i++) await panel.getByRole("button", { name: "Undo" }).click()
  await expect(arrived).toHaveCount(0)
  expect(await song()).toEqual(preset)
  expect(errors).toEqual([])
})

test("la ricerca trova uno stile per nome, famiglia, strumento e tempo, e le frecce li provano", async ({
  page,
}) => {
  const { errors, song } = await openSong(page)
  const panel = dialog(page)
  const search = panel.getByLabel("Find a style")
  const list = panel.getByRole("listbox", { name: "Styles" })
  const found = async (query: string) => {
    await search.fill(query)
    return list.getByRole("option").evaluateAll((all) => all.map((one) => one.firstElementChild!.textContent))
  }
  expect(await found("")).toHaveLength(80)
  expect(await found("drum and bass")).toEqual(["Drum & bass"])
  expect(await found("rnb")).toEqual(["R&B"])
  expect(await found("jazz blues")).toHaveLength(7)
  const sitar = await found("sitar")
  expect(sitar.length).toBeGreaterThan(0)
  expect(sitar.length).toBeLessThan(10)
  for (const name of await found("174")) {
    const [slowest, fastest] = styleInfo[name as "Disco"].range
    expect(slowest <= 174 && fastest >= 174, name!).toBe(true)
  }
  expect(await found("qwerty")).toEqual([])
  await expect(panel.getByText("Nothing by that name")).toBeVisible()

  await search.fill("house")
  await search.press("Enter")
  await expect(list.getByRole("option", { selected: true })).toHaveText(/^House/)
  await search.press("ArrowDown")
  await expect(list.getByRole("option", { selected: true })).toHaveText(/^Deep house/)
  expect((await song()).style).toBe("Deep house")
  // Escape empties the search, leaves it, and only then closes the window.
  await search.press("Escape")
  await expect(search).toHaveValue("")
  await search.press("Escape")
  await expect(panel).toBeVisible()

  // Space plays while the arrows move through the list.
  await list.focus()
  await page.keyboard.press("Space")
  await expect(panel.getByRole("button", { name: "Pause" })).toBeVisible()
  await page.keyboard.press("ArrowUp")
  await expect(list.getByRole("option", { selected: true })).toHaveText(/^House/)
  await page.keyboard.press("Space")
  await expect(panel.getByRole("button", { name: "Play" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(panel).toBeHidden()
  expect(errors).toEqual([])
})

test("il tempo si scrive, si muove, si trascina, si batte e torna quello dello stile", async ({ page }) => {
  const { song } = await openSong(page)
  const panel = dialog(page)
  const tempo = panel.getByLabel("Tempo", { exact: true })
  await tempo.fill("100")
  await tempo.press("Enter")
  await panel.getByRole("button", { name: "Faster" }).click()
  await panel.getByRole("button", { name: "Faster" }).click()
  await panel.getByRole("button", { name: "Slower" }).click()
  await expect(tempo).toHaveValue("101")
  await tempo.fill("999")
  await tempo.press("Escape")
  await expect(tempo).toHaveValue("101")
  await expect(panel).toBeVisible()
  await tempo.fill("20")
  await tempo.press("Enter")
  await expect(tempo).toHaveValue("55")
  await expect(panel.getByRole("button", { name: "Slower" })).toBeDisabled()
  // Changes to the same number in half a second are one, and so is a drag.
  await page.waitForTimeout(600)
  const box = (await tempo.boundingBox())!
  await page.mouse.move(box.x + 5, box.y + 8)
  await page.mouse.down()
  await page.mouse.move(box.x + 5, box.y - 82, { steps: 6 })
  await page.mouse.up()
  const dragged = +(await tempo.inputValue())
  expect(dragged).toBeGreaterThan(75)
  await panel.getByRole("button", { name: "Undo" }).click()
  await expect(tempo).toHaveValue("55")

  // Four taps by the clock of the page, as a loaded machine is late.
  const times = await panel.getByRole("button", { name: "Tap" }).evaluate(async (button) => {
    const times: number[] = []
    for (let i = 0; i < 4; i++) {
      times.push(performance.now())
      for (const type of ["pointerdown", "pointerup"])
        button.dispatchEvent(new PointerEvent(type, { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 430))
    }
    return times
  })
  const tapped = +(await tempo.inputValue())
  expect(Math.abs(tapped - 180000 / (times[3] - times[0]))).toBeLessThan(2)
  await panel.getByRole("button", { name: "Use its 120 BPM" }).click()
  await expect(panel.getByRole("button", { name: "Use its 120 BPM" })).toHaveCount(0)
  expect((await song()).bpm).toBe(120)
})

test("gli accordi si scrivono uno per battuta e un errore si spiega sul posto", async ({ page }) => {
  const { errors, song } = await openSong(page)
  const panel = dialog(page)
  const start = await sheet(page)
  await bar(page, 1).click()
  // Space and Enter go to the next bar, and after the last one they add bars.
  await page.keyboard.type("am7 d7 ", { delay: 15 })
  await page.keyboard.type("Gmaj7")
  await page.keyboard.press("Enter")
  await page.keyboard.type("C F#m7b5 B7 ", { delay: 15 })
  await expect.poll(() => sheet(page)).toBe("Am7 D7 Gmaj7 C F#m7b5 B7")
  await expect(panel.getByLabel("Add a bar")).toBeFocused()
  expect((await song()).progression).toEqual(["Am7", "D7", "Gmaj7", "C", "F#m7b5", "B7"])
  // One undo takes away one chord, without leaving the sheet.
  await page.keyboard.press("ControlOrMeta+z")
  await expect.poll(() => sheet(page)).toBe("Am7 D7 Gmaj7 C F#m7b5")
  await expect(panel.getByLabel("Add a bar")).toBeFocused()
  await page.keyboard.press("ControlOrMeta+Shift+z")
  await expect.poll(() => sheet(page)).toBe("Am7 D7 Gmaj7 C F#m7b5 B7")

  await bar(page, 3).fill("Hm7")
  await page.keyboard.press("Enter")
  await expect(panel.getByRole("alert")).toContainText("written B")
  await expect(bar(page, 3)).toBeFocused()
  await bar(page, 3).fill("Gxy")
  await page.keyboard.press("Tab")
  await expect(panel.getByRole("alert")).toContainText("Try Gm, G7, Gmaj7")
  await expect(bar(page, 3)).toHaveAttribute("aria-invalid", "true")
  expect((await song()).progression[2]).toBe("Gmaj7")
  await bar(page, 3).fill("G6")
  await page.keyboard.press("Tab")
  await expect(panel.getByRole("alert")).toHaveCount(0)
  // An empty bar repeats the one before, Escape gives it back its chord.
  await bar(page, 4).fill("")
  await page.keyboard.press("Tab")
  await expect(bar(page, 4)).toHaveValue("G6")
  await bar(page, 1).fill("zz")
  await page.keyboard.press("Escape")
  await expect(bar(page, 1)).toHaveValue("Am7")
  await expect(panel).toBeVisible()

  // A whole list fills the bars it needs. What does not fit is said.
  await bar(page, 2).evaluate(
    (cell, text) => {
      const data = new DataTransfer()
      data.setData("text", text)
      cell.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      )
    },
    "| Dm7 | G7 % Nope | " + "Cmaj7 ".repeat(140),
  )
  await expect(panel.getByLabel(/^Chord of bar/)).toHaveCount(maxBars)
  await expect(panel.getByRole("alert")).toContainText("Nope")
  await expect(panel.getByText("17 chords left out")).toBeVisible()
  await expect(panel.getByLabel("Add a bar")).toHaveCount(0)
  const long = (await song()).progression
  expect(long.slice(0, 6)).toEqual(["Am7", "Dm7", "G7", "G7", "F#m7b5", "Cmaj7"])
  expect(long).toHaveLength(maxBars)
  await panel.getByRole("button", { name: "Undo" }).click()
  await expect.poll(() => sheet(page)).toBe("Am7 D7 G6 G6 F#m7b5 B7")
  await expect(panel.getByText("chords left out")).toHaveCount(0)
  for (let i = 0; i < 20 && (await sheet(page)) !== start; i++)
    await panel.getByRole("button", { name: "Undo" }).click()
  expect(await sheet(page)).toBe(start)
  expect(errors).toEqual([])
})

test("le idee della tonalità, le battute ripetute e tolte, e un'altra tonalità per tutta la canzone", async ({
  page,
}) => {
  const { errors, song } = await openSong(page)
  const panel = dialog(page)
  const before = await song()
  await bar(page, 2).click()
  await panel.getByRole("button", { name: "Bbmaj7", exact: true }).click()
  expect((await song()).progression[1]).toBe("Bbmaj7")
  await panel.getByRole("button", { name: "Repeat", exact: true }).click()
  await expect(panel.getByLabel(/^Chord of bar/)).toHaveCount(5)
  await panel.getByRole("button", { name: "Delete" }).click()
  await expect(panel.getByLabel(/^Chord of bar/)).toHaveCount(4)
  await panel.getByRole("button", { name: /^Repeat all/ }).click()
  const twice = await song()
  expect(twice.progression).toEqual([...twice.progression.slice(0, 4), ...twice.progression.slice(0, 4)])
  const [lead, was] = [twice.tracks.lead.notes!, before.tracks.lead.notes!.filter((n) => n.at < 16)]
  expect(lead).toHaveLength(was.length * 2)
  expect(lead.slice(was.length)).toEqual(was.map((n) => ({ ...n, at: n.at + 16 })))
  await panel.getByLabel("Song key").selectOption("Em")
  await expect(bar(page, 1)).toHaveValue("Em7")
  await expect(panel.getByRole("button", { name: "Cmaj7", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  for (let bars = 8; bars < maxBars; bars *= 2)
    await panel.getByRole("button", { name: /^Repeat all/ }).click()
  await expect(panel.getByRole("button", { name: /^Repeat all/ })).toBeDisabled()
  await expect(panel.getByRole("button", { name: "Repeat", exact: true })).toBeDisabled()
  expect((await song()).progression).toHaveLength(maxBars)
  expect(errors).toEqual([])
})

test("dalle tracce “Edit all” apre gli accordi dove si è, e il bottone dello stile apre lo stile", async ({
  page,
}) => {
  await openStudio(page, { project: { song: { ...session(true), progression: Array(32).fill("Am") } } })
  const ruler = page.locator(".ruler")
  const { width } = (await ruler.boundingBox())!
  await ruler.click({ position: { x: (width * 29.5) / 32, y: 12 } })
  await page.getByRole("button", { name: "Edit all" }).click()
  await expect(dialog(page).getByText("Bar 30", { exact: true })).toBeVisible()
  await expect(bar(page, 30)).toBeInViewport()
  await page.keyboard.press("Escape")
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole("button", { name: "Tracks", exact: true }).click()
  for (const [button, part] of [
    ["Edit all", "Harmony"],
    ["Style, groove and chords", "Style"],
  ]) {
    await page.getByRole("button", { name: button }).click()
    await expect(dialog(page).getByRole("radio", { name: part, exact: true })).toBeChecked()
    await page.keyboard.press("Escape")
  }
})

test("la canzone ripetuta per intero suona due volte uguale, anche con ritmi e voci di un'altra lunghezza", () => {
  const strikes = (song: Song, id: TrackId) =>
    song.progression.map((_, bar) =>
      wholePart(song, id)
        .filter((n) => barOf(n.at) === bar)
        .map((n) => [Math.round((n.at - bar * 4) * 100) / 100, n.pitch].join(":"))
        .join(" "),
    )
  let song: Song = { ...session(), progression: ["Am", "Am", "Am"] }
  const strokes = [0, 5, 6, 10, 15].map((at) => ({ at, length: 0.5, velocity: 0.8 }))
  const notes = [1, 6, 11].map((at) => ({ at, length: 0.5, pitch: 57 + at, velocity: 0.8 }))
  // Two bars of figure and four of piano under three chords.
  song = setTrack(song, "bass", {
    enabled: true,
    figure: "1...5...1...5..." + "1.1.1.1.3.3.5.5.",
    rests: [1],
  })
  song = setTrack(song, "piano", { enabled: true, pattern: { period: 16, strokes } })
  song = setTrack(song, "lead", { enabled: true, notes: [...notes, { ...notes[0], at: 13 }] })
  const sung = (bars: number): Take => ({
    samples: Float32Array.from({ length: bars * 16000 }, (_, i) => (Math.floor(i / 16000) + 1) / 10),
    sampleRate: 8000,
    bpm: 120,
    beats: bars * 4,
  })
  const levels = (take?: Take) =>
    Array.from({ length: take!.beats / 4 }, (_, bar) => Math.round(take!.samples[(bar + 0.5) * 16000] * 10))
  const twice = playTwice({ song, take: sung(2), name: "Night" })
  validateSong(twice.song)
  expect(twice.name).toBe("Night")
  expect(twice.song.progression).toHaveLength(6)
  for (const id of ["bass", "piano", "lead"] as const) {
    const once = strikes(song, id)
    expect(new Set(once).size, id).toBeGreaterThan(1)
    expect(strikes(twice.song, id), id).toEqual([...once, ...once])
  }
  expect(twice.song.tracks.bass.rests).toEqual([1, 4])
  // A voice as long as the song goes round by itself, another one is cut or repeated to it.
  expect(levels(validateTake(twice.take!))).toEqual([1, 2, 1])
  expect(levels(validateTake(playTwice({ song, take: sung(4) }).take!))).toEqual([1, 2, 3])
  const own = sung(3)
  expect(playTwice({ song, take: own }).take).toBe(own)
  expect(() => playTwice({ song: { ...song, progression: Array(65).fill("C") } })).toThrow("up to 128 bars")
})

test("la finestra segue la canzone che cambia, come se si aprisse in quel momento", async ({ page }) => {
  const { errors } = await openSong(page, exampleSong("Vespers"))
  const panel = dialog(page)
  await bar(page, 1).fill("wrong")
  await bar(page, 1).blur()
  await expect(panel.getByRole("alert")).toBeVisible()
  await panel.getByRole("option", { name: /^Techno/ }).click()
  await panel.getByLabel("Song key").selectOption({ index: 7 })
  await panel.getByRole("slider", { name: "Swing" }).fill("40")
  await panel.getByRole("radio", { name: "Laid back" }).click()
  await panel.getByRole("button", { name: "Switch to its band" }).click()
  await panel.getByRole("button", { name: "Faster" }).click()
  await panel.getByRole("button", { name: "Undo" }).click()
  await panel.getByRole("button", { name: "Undo" }).click()
  await expect(panel.getByRole("alert")).toHaveCount(0)
  const state = () =>
    panel.evaluate((element) => ({
      text: (element.querySelector(".song-settings") as HTMLElement).innerText,
      values: [...element.querySelectorAll<HTMLInputElement>(".song-settings :is(input, select)")].map(
        ({ value }) => value,
      ),
      on: [...element.querySelectorAll("[aria-checked=true], [aria-selected=true]")].map(
        (one) => one.textContent,
      ),
    }))
  const open = await state()
  await panel.getByRole("button", { name: "Done" }).click()
  await page.getByRole("button", { name: "Style, groove and chords" }).click()
  await expect(panel).toBeVisible()
  expect(await state()).toEqual(open)
  expect(errors).toEqual([])
})

test("con trentadue accordi e trentadue tracce la finestra resta nello schermo e dice che cosa non ci sta", async ({
  page,
}) => {
  let song: Song = { ...session(true), progression: Array(32).fill("Dbmaj7") }
  while (trackIds(song).length < 32) ({ song } = addTrack(song, "harmony"))
  await openSong(page, song)
  await expect(dialog(page).getByRole("button", { name: "Switch to its band" })).toBeDisabled()
  await expect(
    dialog(page).getByText("No room for this band. A song can have up to 32 tracks."),
  ).toBeVisible()
  for (const [width, height] of [
    [1280, 720],
    [852, 393],
    [390, 844],
    [320, 680],
  ]) {
    await page.setViewportSize({ width, height })
    for (const part of ["Style", "Groove", "Harmony"]) {
      const tab = dialog(page).getByRole("radio", { name: part, exact: true })
      if (await tab.isVisible()) await tab.click()
      const outside = await dialog(page).evaluate((element) => {
        const { left, right, top, bottom } = element.getBoundingClientRect()
        const wide = [element, ...element.querySelectorAll<HTMLElement>("*")].filter(
          (e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX === "auto",
        )
        return [
          left < 0 || top < 0 || right > innerWidth || bottom > innerHeight ? "outside the screen" : "",
          ...wide.map((e) => e.className),
        ].filter(Boolean)
      })
      expect(outside, `${width} × ${height}, ${part}`).toEqual([])
    }
  }
})

const sung = () => ({
  name: "sung.wav",
  mimeType: "audio/wav",
  buffer: Buffer.from(encodeWav([melody(48000)], 48000)),
})
const record = (page: Page) => page.getByRole("dialog", { name: "Record", exact: true })
const activity = (page: Page) => page.getByRole("dialog", { name: "Activity", exact: true })
const menu = async (page: Page, item: RegExp) => {
  await page.getByRole("button", { name: "Project menu" }).click()
  await page.getByRole("menuitem", { name: item }).click()
}
const openRecord = async (page: Page) => {
  await page.getByRole("button", { name: "Record", exact: true }).click()
  await expect(record(page)).toBeVisible()
}

test("un file cantato diventa note o voce, e la finestra dice prima che cosa sostituisce", async ({
  page,
}) => {
  const { errors, saved } = await openStudio(page, { project: { song: session(true) } })
  const panel = record(page)
  // Of the bars that go round, only they are recorded.
  await page.keyboard.press("l")
  await openRecord(page)
  await expect(panel.getByText(/then bars 1–2 once, 3\.9\ss\. It ends by itself\./)).toBeVisible()
  await page.keyboard.press("Escape")
  await page.keyboard.press("l")
  await openRecord(page)
  await expect(panel.getByText(/one whole loop: 4 bars, 7\.9\ss\. It ends by itself\./)).toBeVisible()
  await expect(panel.getByRole("button", { name: "Record Voice" })).toHaveAccessibleDescription(
    /Nothing recorded yet/,
  )
  await panel.getByLabel("Import Melody").setInputFiles(sung())
  await expect(panel).toBeHidden()
  // Finding the pitches is the long part, on a busy machine more than ever.
  await expect(page.getByText("Melody · 12 notes")).toBeVisible({ timeout: 20_000 })
  const lead = (await saved()).song.tracks.lead.notes!
  expect(lead.map((n) => n.pitch)).toEqual(pitches.map((pitch) => pitch + 12))

  await openRecord(page)
  await expect(panel.getByRole("button", { name: "Record Melody" })).toHaveAccessibleDescription(
    /replaces its 12 notes/,
  )
  await panel.getByLabel("Import Voice").setInputFiles(sung())
  await expect(page.getByText("Voice recorded")).toBeVisible({ timeout: 20_000 })
  const project = await saved()
  expect(project.take?.beats).toBe(16)
  expect(project.song.tracks.lead.notes).toEqual(lead)
  await openRecord(page)
  await expect(panel.getByRole("button", { name: "Record Voice" })).toHaveAccessibleDescription(
    /Replaces the voice recorded before/,
  )
  await page.keyboard.press("Escape")
  await menu(page, /^Activity/)
  const entry = activity(page).locator("ol > li").filter({ hasText: "Singing · Melody" })
  await expect(entry.getByRole("list", { name: "Notes" }).getByRole("listitem")).toHaveCount(12)
  expect(errors).toEqual([])
})

// No physical microphone: a silent one, or one that the browser refuses.
const microphone = (page: Page, refused = false) =>
  page.addInitScript((refused) => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      value: async () => {
        if (refused) throw new DOMException("Blocked", "NotAllowedError")
        const { stream } = new AudioContext().createMediaStreamDestination()
        return stream
      },
    })
    const query = navigator.permissions.query.bind(navigator.permissions)
    navigator.permissions.query = async (wanted) =>
      wanted.name === ("microphone" as PermissionName)
        ? (Object.assign(new EventTarget(), { state: refused ? "denied" : "granted" }) as PermissionStatus)
        : query(wanted)
  }, refused)

test("la registrazione parte dalla finestra, che si chiude, e il brano aspetta che finisca", async ({
  page,
}) => {
  await microphone(page)
  const { errors, saved } = await openStudio(page, { project: { song: session(true) } })
  const before = await saved()
  const panel = record(page)
  for (const start of [
    () => panel.getByRole("button", { name: "Record Bass" }).click(),
    // The letters written beside the takes.
    () => page.keyboard.press("h"),
  ]) {
    await openRecord(page)
    await start()
    await expect(panel).toBeHidden()
    await expect(page.getByRole("button", { name: "Discard recording" })).toBeVisible()
    await page.getByRole("button", { name: "Discard recording" }).click()
    await expect(page.getByRole("button", { name: "Discard recording" })).toBeHidden()
  }
  await openRecord(page)
  const metronome = panel.getByRole("button", { name: "Metronome" })
  await metronome.click()
  await expect(metronome).toHaveAttribute("aria-pressed", "true")
  await page.keyboard.press("c")
  await expect(metronome).toHaveAttribute("aria-pressed", "false")
  expect(await saved()).toEqual(before)
  expect(errors).toEqual([])
})

test("un microfono negato si legge prima di provare, e l'errore si vede dopo", async ({ page }) => {
  await microphone(page, true)
  const { errors } = await openStudio(page)
  const panel = record(page)
  await openRecord(page)
  await expect(panel.getByText("The browser blocks the microphone on this page.")).toBeVisible()
  await expect(panel.getByText("Nothing plays yet")).toBeVisible()
  await panel.getByRole("button", { name: "Record Voice" }).click()
  await expect(panel).toBeHidden()
  await expect(page.getByRole("alert")).toContainText("Microphone blocked")
  expect(errors).toEqual([])
})

// A model that answers what the test decides, request by request.
type Answer = string[] | "fail" | "wait"
async function answers(page: Page, answer: (prompt: string) => Answer) {
  const prompts: string[] = []
  await page.route("**/studio-api/**", async (route) => {
    if (route.request().url().endsWith("/status")) return route.fulfill({ json: { speech: true } })
    const { prompt } = route.request().postDataJSON()
    prompts.push(prompt)
    const edits = answer(prompt)
    if (edits === "wait") return
    if (edits === "fail")
      return route.fulfill({ status: 503, json: { error: "The model did not answer in time." } })
    const usage = { input: 6120, output: 214, cost: 0.00431 }
    return route.fulfill({ json: { edits, model: "test/model", device: "cloud", elapsedMs: 2140, usage } })
  })
  return prompts
}
const ask = async (page: Page, text: string) => {
  await page.getByLabel("Music request").fill(text)
  await page.keyboard.press("Enter")
}

test("l'attività racconta richieste, comandi ed errori, dalla più recente", async ({ page }) => {
  await answers(page, (prompt) => {
    if (prompt === "Undo that") return ["undo"]
    if (prompt === "Darker") return "fail"
    return ["bpm 132", "volume drums 80", "warm everything up"]
  })
  const song = session(true)
  const { errors, saved } = await openStudio(page, { project: { song } })
  await ask(page, "Faster")
  await expect(page.getByText("132 BPM · Volume · Drums 80%")).toBeVisible()
  await ask(page, "Undo that")
  await expect.poll(async () => (await saved()).song.bpm).toBe(song.bpm)
  await ask(page, "Darker")
  await expect(page.getByRole("alert")).toContainText("did not answer")

  await menu(page, /^Activity/)
  const panel = activity(page)
  const entries = panel.locator("ol > li")
  await expect(entries).toHaveCount(3)
  await expect(entries.nth(0)).toContainText("The model did not answer in time.")
  await expect(entries.nth(1)).toContainText("Undone: Tempo " + song.bpm + " to 132 BPM · Volume of Drums")
  await expect(entries.nth(2).getByRole("list", { name: "What changed" })).toHaveText(
    "132 BPMVolume · Drums 80%",
  )
  await expect(entries.nth(2)).toContainText("1 instruction could not be followed.")
  await expect(panel.getByText("test/model").last()).toBeHidden()
  await entries.nth(2).getByText("Details of the model").click()
  await expect(entries.nth(2).getByText("6,120 and 214 tokens")).toBeVisible()
  await expect(entries.nth(2).locator("figure").filter({ hasText: "Not followed" })).toContainText(
    "warm everything up",
  )
  expect(errors).toEqual([])
})

test("dall'attività si scrive una richiesta, si riprova, si ferma quella in corso e si svuota l'elenco", async ({
  page,
}) => {
  let down = true
  const prompts = await answers(page, (prompt) => {
    if (prompt === "Wait") return "wait"
    return down ? "fail" : ["tone harmony 20"]
  })
  const { errors } = await openStudio(page, { project: { song: session(true) } })
  const panel = activity(page)
  const entries = panel.locator("ol > li")
  await menu(page, /^Activity/)
  await panel.getByRole("button", { name: "Write a request" }).click()
  await expect(page.getByLabel("Music request")).toBeFocused()
  await ask(page, "Darker")
  await expect(page.getByRole("alert")).toContainText("did not answer")
  await menu(page, /^Activity/)
  await expect(entries).toHaveCount(1)
  down = false
  await panel.getByRole("button", { name: "Try again" }).click()
  await expect(entries).toHaveCount(2)
  await expect(entries.first()).toContainText("Filter · Chords 20%")
  expect(prompts).toEqual(["Darker", "Darker"])

  await panel.getByRole("button", { name: "Clear activity" }).click()
  await expect(panel.getByText("Requests and recordings are listed here")).toBeVisible()
  await page.keyboard.press("Escape")
  await ask(page, "Wait")
  await menu(page, /^Activity/)
  await expect(panel.getByRole("status")).toContainText("Composing…")
  await panel.getByRole("button", { name: "Cancel" }).click()
  await expect(panel.getByText("Composing…")).toBeHidden()
  expect(errors).toEqual([])
})

test("l'aiuto manda una richiesta da provare, salva una copia e lascia suonare lo spazio", async ({
  page,
}) => {
  const prompts = await answers(page, () => ["bpm 84"])
  const { errors, saved } = await openStudio(page, { project: { song: session(true) } })
  const panel = page.getByRole("dialog", { name: "Help", exact: true })
  await page.keyboard.press("?")
  await expect(panel.getByText("Play or pause")).toBeVisible()
  await page.keyboard.press("Space")
  await expect(page.getByRole("button", { name: "Pause", includeHidden: true })).toHaveCount(1)
  await page.keyboard.press("Space")
  const file = page.waitForEvent("download")
  await panel.getByRole("button", { name: "Save a copy to disk" }).click()
  expect(parseProject(await readFile(await (await file).path(), "utf8")).song).toEqual((await saved()).song)
  await expect(panel.getByRole("status")).toHaveText("Saved in your downloads")
  await panel.getByRole("button", { name: /^Dark and sparse/ }).click()
  await expect(panel).toBeHidden()
  await expect(page.getByText("84 BPM", { exact: true })).toBeVisible()
  expect(prompts).toEqual(["Dark and sparse, 84 BPM: an 808 bass, a music box and hand claps"])
  expect(errors).toEqual([])
})
