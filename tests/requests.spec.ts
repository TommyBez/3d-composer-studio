import { test, expect, type Page } from "@playwright/test"
import { session, setTrack, type Take } from "../src/music/session.ts"
import { openStudio } from "./page.ts"

const project = { song: { ...session(true), bpm: 120 } }
const undo = (page: Page) => page.keyboard.press("ControlOrMeta+z")
const bpm = (page: Page) => page.getByRole("spinbutton", { name: "BPM" })

// Answers each request with the edits of its words, when it is told to.
async function composer(page: Page, answers: Record<string, string[]>) {
  const held: Record<string, () => void> = {}
  await page.route("**/studio-api/compose", async (route) => {
    const { prompt: text } = route.request().postDataJSON()
    if (text.startsWith("wait")) await new Promise<void>((resolve) => (held[text] = resolve))
    await route
      .fulfill({ json: { model: "test", edits: answers[text], device: "test", elapsedMs: 1 } })
      .catch(() => {})
  })
  const ask = async (text: string) => {
    const request = page.getByRole("textbox", { name: "Music request" })
    await request.fill(text)
    await request.press("Enter")
  }
  return { ask, answer: (text: string) => held[text]() }
}
const microphone = (page: Page) =>
  page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      value: async () => {
        const context = new AudioContext()
        await context.resume()
        const stream = context.createMediaStreamDestination()
        const tone = new OscillatorNode(context, { frequency: 220 })
        tone.connect(new GainNode(context, { gain: 0.3 })).connect(stream)
        tone.start()
        return stream.stream
      },
    })
  })

test("“annulla e rallenta” è una risposta sola, e un solo passo indietro la toglie", async ({ page }) => {
  const { errors } = await openStudio(page, { project })
  const { ask } = await composer(page, {
    faster: ["bpm 140"],
    "undo that, and slower": ["undo", "bpm 96"],
    "undo that": ["undo"],
    again: ["redo"],
  })
  await ask("faster")
  await expect(bpm(page)).toHaveValue("140")
  await ask("undo that, and slower")
  await expect(bpm(page)).toHaveValue("96")
  await expect(page.getByText("Undone: Tempo 120 to 140 BPM")).toBeVisible()
  await undo(page)
  await expect(bpm(page)).toHaveValue("120")
  await undo(page)
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveAttribute(
    "aria-disabled",
    "true",
  )
  await ask("again")
  await expect(bpm(page)).toHaveValue("96")
  await ask("again")
  await expect(page.getByText("Nothing to redo")).toBeVisible()
  await expect(bpm(page)).toHaveValue("96")
  await ask("undo that")
  await expect(bpm(page)).toHaveValue("120")
  expect(errors).toEqual([])
})

test("la risposta che arriva durante una registrazione ne aspetta la fine", async ({ page }) => {
  await microphone(page)
  // Long enough to be still recording when the answer comes.
  const progression = Array.from({ length: 32 }, () => "Am")
  const { errors } = await openStudio(page, { project: { song: { ...project.song, progression } } })
  const { ask, answer } = await composer(page, { "wait slower": ["bpm 90"] })
  await ask("wait slower")
  await expect(page.getByRole("button", { name: "Cancel request" })).toBeVisible()
  await page.keyboard.press("v")
  await expect(page.locator(".recording")).toBeVisible()
  answer("wait slower")
  await expect(page.getByText("Waiting for the recording…")).toBeVisible()
  await expect(bpm(page)).toHaveValue("120")
  await page.getByRole("button", { name: "Discard recording" }).click()
  await expect(bpm(page)).toHaveValue("90")
  expect(errors).toEqual([])
})

test("un nome si scrive mentre lo si batte, ed è un passo solo", async ({ page }) => {
  const { errors, saved } = await openStudio(page, { project: { ...project, name: "Prima" } })
  const name = page.getByLabel("Song name")
  await name.click()
  await page.keyboard.type("Una notte ")
  await page.waitForTimeout(700)
  await page.keyboard.type("lunga")
  // Not yet confirmed, and already safe.
  expect((await saved()).name).toBe("Una notte lunga")
  await page.keyboard.press("Enter")
  // In the field it would take back only the last letter.
  await expect(name).not.toBeFocused()
  await undo(page)
  await expect(name).toHaveValue("Prima")
  await name.click()
  await page.keyboard.type("Ripensata")
  await page.keyboard.press("Escape")
  await expect(name).toHaveValue("Prima")
  expect((await saved()).name).toBe("Prima")
  expect(errors).toEqual([])
})

test("una traccia si chiama come si vuole, dalla sua riga e dal suo menu", async ({ page }) => {
  const { errors, saved } = await openStudio(page, { project })
  const row = (name: string) => page.getByRole("region", { name, exact: true })
  const field = page.getByRole("textbox", { name: /^Name of/ })
  await row("Bass").getByRole("button", { name: "Bass", exact: true }).dblclick()
  await page.keyboard.type("Low end")
  await page.keyboard.press("Enter")
  await expect(field).toBeHidden()
  await expect(row("Low end")).toBeVisible()
  await expect(page.getByRole("option", { name: /^Low end · / })).toHaveCount(1)
  expect((await saved()).song.tracks.bass.name).toBe("Low end")

  // The right button opens the menu, and nothing written is the usual name.
  await row("Low end").getByRole("button", { name: "Low end", exact: true }).click({ button: "right" })
  await page.getByRole("menuitem", { name: "Rename" }).click()
  await page.keyboard.press("Delete")
  await page.keyboard.press("Enter")
  await expect(row("Bass")).toBeVisible()
  await undo(page)
  await expect(row("Low end")).toBeVisible()

  await row("Low end").getByRole("button", { name: "Low end", exact: true }).dblclick()
  await page.keyboard.type("Ripensato")
  await page.keyboard.press("Escape")
  await expect(field).toBeHidden()
  await expect(row("Low end")).toBeVisible()
  expect(errors).toEqual([])
})

test("ripetere una battuta porta con sé la voce, e le luci dicono dove una traccia tace", async ({
  page,
}) => {
  const rate = 8000
  const levels = [0.1, 0.2, 0.3, 0.4]
  const take: Take = {
    samples: Float32Array.from({ length: rate * 8 }, (_, i) => levels[Math.floor(i / (rate * 2))]),
    sampleRate: rate,
    bpm: 120,
    beats: 16,
  }
  const demo = { ...project.song, progression: ["C", "Am", "F", "G"] }
  const song = setTrack(demo, "vocal", { enabled: true })
  const { errors, saved } = await openStudio(page, { project: { song, take } })
  const heard = async () => {
    const { take } = await saved()
    const bars = Array.from({ length: take!.beats / 4 }, (_, i) => take!.samples[(i + 0.5) * rate * 2])
    return bars.map((level) => Math.round(level * 10) / 10)
  }
  await page.getByRole("button", { name: "Bar 2, Am" }).click()
  await page.getByRole("button", { name: "Repeat bar" }).click()
  await expect(page.getByRole("button", { name: "Bar 5, G" })).toBeVisible()
  expect(await heard()).toEqual([0.1, 0.2, 0.2, 0.3, 0.4])
  await undo(page)
  expect(await heard()).toEqual(levels)

  await page.getByRole("button", { name: "Drums", exact: true }).click()
  const sound = page.getByRole("complementary", { name: "Sound" })
  const light = (bar: number) => sound.getByRole("button", { name: `Drums plays in bar ${bar}`, exact: true })
  const [from, to] = [(await light(1).boundingBox())!, (await light(3).boundingBox())!]
  await page.mouse.move(from.x + 4, from.y + 6)
  await page.mouse.down()
  await page.mouse.move(to.x + 4, to.y + 6, { steps: 8 })
  await page.mouse.up()
  for (const [bar, on] of [
    [1, "false"],
    [2, "false"],
    [3, "false"],
    [4, "true"],
  ] as const)
    await expect(light(bar)).toHaveAttribute("aria-pressed", on)
  expect((await saved()).song.tracks.drums.rests).toEqual([0, 1, 2])
  // With the keyboard, one by one.
  await light(2).focus()
  await page.keyboard.press("Enter")
  await expect(light(2)).toHaveAttribute("aria-pressed", "true")
  await undo(page)
  await undo(page)
  await expect(light(1)).toHaveAttribute("aria-pressed", "true")
  await expect(sound.getByRole("button", { name: "Every bar" })).toHaveCount(0)
  expect(errors).toEqual([])
})
