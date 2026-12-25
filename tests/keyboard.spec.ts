import { test, expect, type Page } from "@playwright/test"
import { session } from "../src/music/session.ts"
import { openStudio } from "./page.ts"

const project = { song: { ...session(true), bpm: 120 } }
const focused = (page: Page) =>
  page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null
    return element?.getAttribute("aria-label") ?? element?.textContent ?? element?.tagName
  })
const playing = (page: Page) => page.getByRole("button", { name: "Pause", exact: true })

test("un menu chiuso non è nella pagina, uno aperto si percorre e si lascia con la tastiera", async ({
  page,
}) => {
  const { errors } = await openStudio(page, { project })
  const popovers = page.locator(".popover")
  const shown = () =>
    popovers.evaluateAll((all) => all.filter((one) => getComputedStyle(one).display !== "none").length)
  expect(await popovers.count()).toBeGreaterThan(8)
  await expect.poll(shown).toBe(0)

  const options = page.getByRole("button", { name: "Piano options" })
  await options.focus()
  await page.keyboard.press("Enter")
  const menu = page.getByRole("menu", { name: "Piano options" })
  await expect(menu.getByRole("menuitem", { name: "Edit notes" })).toBeFocused()
  await page.keyboard.press("ArrowDown")
  await expect(menu.getByRole("menuitem", { name: "Rename" })).toBeFocused()
  await page.keyboard.press("End")
  await expect(menu.getByRole("menuitem", { name: "Remove Piano" })).toBeFocused()
  // Tab leaves the menu for what comes after its button.
  await page.keyboard.press("Tab")
  await expect(menu).toBeHidden()
  expect(await focused(page)).toBe("Mute Piano")

  await options.focus()
  await page.keyboard.press("Enter")
  await expect(menu).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(menu).toBeHidden()
  await expect(options).toBeFocused()

  // A window opened from a menu gives the focus back to the button of the menu.
  await page.keyboard.press("Enter")
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  const dialog = page.getByRole("dialog")
  await expect(dialog).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
  await expect(options).toBeFocused()

  // The keyboard goes on from the track that takes the place of a removed one.
  const names = page.locator(".track-name")
  const all = await names.evaluateAll((buttons) => buttons.map((b) => b.getAttribute("aria-label")))
  await page.keyboard.press("Enter")
  await expect(menu).toBeVisible()
  await page.keyboard.press("End")
  await page.keyboard.press("Enter")
  await expect(names).toHaveCount(all.length - 1)
  await expect.poll(() => focused(page)).toBe(all[all.indexOf("Piano") + 1])
  await expect.poll(shown).toBe(0)
  expect(errors).toEqual([])
})

test("lo spazio e l’annullamento valgono anche mentre si regola qualcosa, non dietro una finestra", async ({
  page,
}) => {
  const { errors } = await openStudio(page, { project })
  const volume = page.getByRole("slider", { name: "Piano volume" })
  const before = await volume.inputValue()
  await volume.focus()
  await page.keyboard.press("ArrowLeft")
  await expect(volume).not.toHaveValue(before)
  await page.keyboard.press(" ")
  await expect(playing(page)).toBeVisible()
  await page.keyboard.press(" ")
  await expect(playing(page)).toBeHidden()
  await page.keyboard.press("ControlOrMeta+z")
  await expect(volume).toHaveValue(before)

  // Whoever clicks a button and then plays does not press it twice.
  const mute = page.getByRole("button", { name: "Mute Bass" })
  await mute.click()
  await expect(mute).toHaveAttribute("aria-pressed", "true")
  await page.keyboard.press(" ")
  await expect(playing(page)).toBeVisible()
  await expect(mute).toHaveAttribute("aria-pressed", "true")
  // Who gets there with the keyboard does.
  await page.keyboard.press("Tab")
  await page.keyboard.press("Shift+Tab")
  await expect(mute).toBeFocused()
  await page.keyboard.press(" ")
  await expect(mute).toHaveAttribute("aria-pressed", "false")
  await expect(playing(page)).toBeVisible()
  await page.getByRole("button", { name: "Pause", exact: true }).click()

  // A knob that has been touched listens to the arrows.
  const pan = page.getByRole("slider", { name: / pan$/ })
  const place = await pan.inputValue()
  await page.locator(".knob", { has: pan }).click()
  await expect(pan).toBeFocused()
  await page.keyboard.press("ArrowRight")
  await expect(pan).not.toHaveValue(place)
  await page.keyboard.press("ControlOrMeta+z")
  await expect(pan).toHaveValue(place)

  // A choice made with the pointer leaves the letters to the shortcuts.
  const key = page.getByRole("combobox", { name: "Key" })
  const tonic = await key.inputValue()
  await key.dispatchEvent("pointerdown")
  await key.focus()
  await key.selectOption({ index: 3 })
  await expect(key).not.toBeFocused()
  await page.keyboard.press("ControlOrMeta+z")
  await expect(key).toHaveValue(tonic)

  const metronome = page.getByRole("button", { name: "Metronome" })
  await page.keyboard.press("c")
  await expect(metronome).toHaveAttribute("aria-pressed", "true")
  await page.keyboard.press("?")
  await expect(page.getByRole("dialog")).toBeVisible()
  for (const letter of ["c", "k", "h", "f"]) await page.keyboard.press(letter)
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await expect(metronome).toHaveAttribute("aria-pressed", "true")
  await expect(page.getByRole("region", { name: "Play by hand" })).toBeHidden()
  await expect(page.locator("main")).not.toHaveClass(/armed|projection/)
  expect(errors).toEqual([])
})

test("Esc chiude ciò che è aperto, poi ferma la richiesta, poi lascia il palco", async ({ page }) => {
  let answer = () => {}
  await page.route("**/studio-api/compose", async (route) => {
    await new Promise<void>((resolve) => (answer = resolve))
    await route.fulfill({ json: { model: "test", edits: ["bpm 130"], device: "test", elapsedMs: 1 } })
  })
  const { errors } = await openStudio(page, { project })
  await page.getByRole("radio", { name: "Stage" }).click()
  const request = page.getByRole("textbox", { name: "Music request" })
  await request.fill("faster")
  await request.press("Enter")
  const cancel = page.getByRole("button", { name: "Cancel request" })
  await expect(cancel).toBeVisible()
  await page.getByRole("button", { name: "Project menu" }).click()
  await expect(page.getByRole("menu", { name: "Project" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("menu", { name: "Project" })).toBeHidden()
  await expect(cancel).toBeVisible()
  await page.locator("body").press("Escape")
  await expect(cancel).toBeHidden()
  await expect(page.locator("main")).toHaveClass(/stage/)
  await page.locator("body").press("Escape")
  await expect(page.locator("main")).toHaveClass(/studio/)

  // A number that changes under the cursor is not written over on leaving.
  await request.fill("faster")
  await request.press("Enter")
  await expect(cancel).toBeVisible()
  const bpm = page.getByRole("spinbutton", { name: "BPM" })
  await bpm.click()
  answer()
  await expect(bpm).toHaveValue("130")
  await bpm.blur()
  await expect(bpm).toHaveValue("130")
  await bpm.click()
  await page.keyboard.type("94")
  await page.keyboard.press("Enter")
  await expect(bpm).toHaveValue("94")
  // Up and back with the pointer ends where it began.
  const { x, y } = (await bpm.boundingBox())!
  await page.mouse.move(x + 8, y + 8)
  await page.mouse.down()
  await page.mouse.move(x + 8, y - 52, { steps: 4 })
  await expect(bpm).toHaveValue("114")
  await page.mouse.move(x + 8, y + 8, { steps: 4 })
  await page.mouse.up()
  await expect(bpm).toHaveValue("94")
  expect(errors).toEqual([])
})

test("sul palco la barra delle richieste non se ne va mentre qualcuno la usa", async ({ page }) => {
  const { errors } = await openStudio(page, { project })
  await page.getByRole("radio", { name: "Stage" }).click()
  await page.keyboard.press(" ")
  await expect(playing(page)).toBeVisible()
  const main = page.locator("main")
  await expect(main).toHaveClass(/clean/, { timeout: 6000 })
  // From the hidden bar straight to the words.
  await page.keyboard.press("ControlOrMeta+k")
  await page.keyboard.type("more c")
  const request = page.getByRole("textbox", { name: "Music request" })
  await expect(request).toHaveValue("more c")
  await page.waitForTimeout(3600)
  await expect(main).not.toHaveClass(/clean/)
  await request.fill("")
  await request.press("Escape")
  await expect(main).toHaveClass(/clean/, { timeout: 6000 })
  await page.keyboard.press("k")
  await expect(page.getByRole("region", { name: "Play by hand" })).toBeVisible()
  await page.waitForTimeout(3600)
  await expect(main).not.toHaveClass(/clean/)
  expect(errors).toEqual([])
})
