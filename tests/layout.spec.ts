import { test, expect, type Page } from "@playwright/test"
import { session } from "../src/music/session.ts"
import { openStudio } from "./page.ts"

const demo = session(true)
const long = { ...demo, bpm: 120, progression: Array.from({ length: 16 }, (_, i) => demo.progression[i % 4]) }

// The controls of the bar at the top that cover one another or leave the page.
const collisions = (page: Page) =>
  page.evaluate(() => {
    const parts = "button, input, select, .readout b, .readout small, .save-light"
    const all = [...document.querySelectorAll(".topbar :is(" + parts + ")")]
      .filter((e) => e.checkVisibility() && !e.closest("[popover]") && !e.matches("[type=file]"))
      .map((e) => ({ name: e.getAttribute("aria-label") ?? e.className, box: e.getBoundingClientRect(), e }))
    return all.flatMap((a, i) => {
      const outside = a.box.left < -0.5 || a.box.right > innerWidth + 0.5
      const over = all.slice(i + 1).filter(({ e, box }) => {
        const width = Math.min(a.box.right, box.right) - Math.max(a.box.left, box.left)
        const height = Math.min(a.box.bottom, box.bottom) - Math.max(a.box.top, box.top)
        return width > 0.5 && height > 0.5 && !a.e.contains(e) && !e.contains(a.e)
      })
      return [...(outside ? [a.name + " outside"] : []), ...over.map(({ name }) => a.name + " on " + name)]
    })
  })

test("la barra in alto non si accavalla a nessuna larghezza", async ({ page }) => {
  await openStudio(page, { project: { song: demo, name: "A very long name for a song without an end" } })
  for (const view of ["Studio", "Stage"]) {
    await page.setViewportSize({ width: 1500, height: 900 })
    await page.getByRole("radio", { name: view }).click()
    for (const width of [
      1500, 1372, 1361, 1290, 1161, 1100, 1080, 1079, 940, 861, 860, 760, 700, 699, 430, 360, 320,
    ]) {
      await page.setViewportSize({ width, height: 900 })
      await expect.poll(() => collisions(page), { message: view + " " + width }).toEqual([])
    }
  }
})

test("quando arriva il resto dell’interfaccia la prima pagina resta com’era", async ({ page }) => {
  await openStudio(page)
  const pictures = page.locator(".start .song-sketch")
  await expect(pictures).toHaveCount(11)
  // The mixer comes by itself, and its styles hold for the whole page.
  const arrived = () =>
    [...document.querySelectorAll("style")].some((e) => /\.strip-level/.test(e.textContent))
  await expect.poll(() => page.evaluate(arrived)).toBe(true)
  const parts = await pictures.evaluateAll((all) =>
    all.map((e) => e.clientWidth / e.parentElement!.clientWidth),
  )
  expect(Math.min(...parts)).toBeGreaterThan(0.8)
})

test("chi scorre mentre la musica va resta dov’è, e ritrova il punto quando torna", async ({ page }) => {
  const { errors } = await openStudio(page, { project: { song: long } })
  const scroller = page.locator(".arranger-scroll")
  const left = () => scroller.evaluate((element) => Math.round(element.scrollLeft))
  await page.getByRole("button", { name: "Zoom in" }).click()
  await page.getByRole("button", { name: "Zoom in" }).click()
  await page.getByRole("button", { name: "Back to start" }).click()
  await page.keyboard.press(" ")
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible()
  await expect.poll(left).toBe(0)
  await scroller.hover()
  await page.mouse.wheel(900, 0)
  await expect.poll(left).toBeGreaterThan(800)
  const chosen = await left()
  await page.waitForTimeout(700)
  expect(await left()).toBe(chosen)
  await page.getByRole("radio", { name: "Stage" }).click()
  await expect(scroller).toHaveCount(0)
  await page.mouse.move(700, 20)
  await page.getByRole("radio", { name: "Studio" }).click()
  await expect.poll(left).toBe(chosen)
  // The page turns again as soon as the music is in it.
  await page.getByRole("button", { name: "Back to start" }).click()
  await scroller.evaluate((element) => (element.scrollLeft = 0))
  const width = await scroller.evaluate((element) => element.clientWidth)
  await page.getByRole("slider", { name: "Position" }).click({ position: { x: width - 330, y: 20 } })
  await expect.poll(left, { timeout: 8000 }).toBeGreaterThan(200)
  expect(errors).toEqual([])
})

test("ciò che è appena successo si legge nella barra in basso, e sul telefono lascia passare il dito", async ({
  page,
}) => {
  await openStudio(page, { project: { song: demo } })
  const undone = page.getByText("Undone: Bass off")
  const muteAndUndo = async () => {
    await page.getByRole("button", { name: "Mute Bass", exact: true }).click()
    await page.keyboard.press("ControlOrMeta+z")
    await expect(undone).toBeVisible()
  }
  await muteAndUndo()
  await expect(page.locator(".command")).toContainText("Undone: Bass off")
  await expect(page.locator(".notice")).toHaveCount(0)
  await expect(undone).toHaveCount(0)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole("button", { name: "Tracks", exact: true }).click()
  await muteAndUndo()
  const below = await undone.evaluate((e) => {
    const { left, top } = e.getBoundingClientRect()
    return document.elementFromPoint(left + 2, top + 2)!.closest(".notices, .arranger")!.className
  })
  expect(below).toContain("arranger")
})

test("l’editor non prende mai lo spazio di tutto il resto", async ({ page }) => {
  await openStudio(page, { project: { song: demo } })
  const edge = page.getByRole("separator", { name: "Height of the editor" })
  const { x, y, width } = (await edge.boundingBox())!
  await page.mouse.move(x + width / 2, y + 3)
  await page.mouse.down()
  await page.mouse.move(x + width / 2, -200, { steps: 5 })
  await page.mouse.up()
  const arranger = page.getByRole("region", { name: "Arrangement" })
  for (const height of [900, 620]) {
    await page.setViewportSize({ width: 1440, height })
    await expect.poll(async () => (await arranger.boundingBox())!.height).toBeGreaterThan(110)
    const request = (await page.getByRole("textbox", { name: "Music request" }).boundingBox())!
    expect(request.y + request.height).toBeLessThan(height)
  }
})

test.describe("sul tablet", () => {
  test.use({ viewport: { width: 1024, height: 768 }, hasTouch: true, isMobile: true })

  test("il suono e il master si aprono interi, senza scorrere", async ({ page }) => {
    const { errors } = await openStudio(page, { project: { song: long } })
    for (const [name, last] of [
      ["Sound", page.getByRole("button", { name: "Edit notes" })],
      ["Master", page.getByLabel("Duck under the kick")],
    ] as const) {
      await page.getByRole("tab", { name }).tap()
      await expect(last).toBeAttached()
      const hidden = (panel: Element) => panel.scrollHeight - panel.clientHeight
      expect(await page.getByRole("tabpanel", { name }).evaluate(hidden), name).toBe(0)
    }
    expect(errors).toEqual([])
  })
})

test.describe("sul telefono", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  test("un dito che scorre non sceglie e non gira niente, uno che tocca sì", async ({ page }) => {
    const { errors } = await openStudio(page, { project: { song: demo } })
    const client = await page.context().newCDPSession(page)
    async function swipe(x: number, y: number, dx: number, dy: number) {
      const point = (part: number) => ({ x: x + dx * part, y: y + dy * part })
      await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point(0)] })
      for (let i = 1; i <= 6; i++)
        await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [point(i / 6)] })
      await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
    }
    const chosen = page.locator(".track.selected")
    const before = await chosen.getAttribute("aria-label")
    const lane = (await page.locator(".lane").nth(4).boundingBox())!
    await swipe(lane.x + 60, lane.y + 30, 0, -120)
    await expect(chosen).toHaveAttribute("aria-label", before!)
    const third = page.locator(".track").nth(3)
    await third.locator(".lane").tap({ position: { x: 60, y: 20 } })
    await expect(chosen).toHaveAttribute("aria-label", (await third.getAttribute("aria-label"))!)

    // The way back is at hand here too, and so are the tools of a track.
    await expect(page.getByRole("button", { name: "Undo" })).toBeVisible()
    await page.getByRole("navigation", { name: "Studio" }).getByRole("button", { name: "Sound" }).tap()
    const pan = page.getByRole("slider", { name: / pan$/ })
    const value = await pan.inputValue()
    const knob = (await page.locator(".knob", { has: pan }).boundingBox())!
    const [x, y] = [knob.x + knob.width / 2, knob.y + 20]
    await swipe(x, y, 0, -90)
    await expect(pan).toHaveValue(value)
    await swipe(x, y, 60, 0)
    await expect(pan).not.toHaveValue(value)
    // The browser takes a tap that comes at once for the end of the swipe.
    await page.waitForTimeout(400)
    await page.getByRole("button", { name: / options$/ }).tap()
    await expect(page.getByRole("menuitem", { name: "Duplicate" })).toBeVisible()
    await page.keyboard.press("Escape")

    // The console scrolls to the sides: there a knob is turned up and down.
    await page.getByRole("navigation", { name: "Studio" }).getByRole("button", { name: "Mixer" }).tap()
    const send = page.locator(".strip.selected .knob", {
      has: page.getByRole("slider", { name: / reverb$/ }),
    })
    const reverb = send.getByRole("slider")
    const amount = await reverb.inputValue()
    const box = async () => (await send.boundingBox())!
    const { x: from, y: top } = await box()
    await swipe(from + 20, top + 14, -90, 0)
    await expect.poll(async () => (await box()).x).toBeLessThan(from - 20)
    await expect(reverb).toHaveValue(amount)
    await page.waitForTimeout(400)
    await swipe((await box()).x + 20, top + 14, 0, -60)
    await expect(reverb).not.toHaveValue(amount)
    expect(errors).toEqual([])
  })

  test("il nome della canzone si legge intero sullo Stage del telefono e sul tablet", async ({ page }) => {
    await openStudio(page, { project: { song: demo } })
    const name = page.getByRole("textbox", { name: "Song name" })
    await name.fill("House in A minor")
    await name.blur()
    const hidden = () => name.evaluate((field) => field.scrollWidth - field.clientWidth)
    await page.getByRole("navigation", { name: "Studio" }).getByRole("button", { name: "Stage" }).tap()
    await expect.poll(hidden).toBe(0)
    await page.setViewportSize({ width: 1024, height: 768 })
    await expect(page.getByRole("radio", { name: "Stage" })).toBeChecked()
    await expect.poll(hidden).toBe(0)
  })

  test("Mute risponde anche al dito che non lo prende in pieno, qui e sul tablet", async ({ page }) => {
    await openStudio(page, { project: { song: demo } })
    const [mute, solo] = ["Mute Bass", "Solo Bass"].map((name) => page.getByRole("button", { name }))
    for (const width of [390, 1024]) {
      await page.setViewportSize({ width, height: 844 })
      const box = (await mute.boundingBox())!
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
      for (const [i, [dx, dy]] of [
        [-17, 0],
        [17, 0],
        [0, -17],
        [0, 17],
      ].entries()) {
        await page.touchscreen.tap(x + dx, y + dy)
        await expect(mute).toHaveAttribute("aria-pressed", String(i % 2 === 0))
      }
      expect((await solo.boundingBox())!.x - box.x - box.width).toBeGreaterThanOrEqual(6)
    }
    await expect(solo).toHaveAttribute("aria-pressed", "false")
  })
})
