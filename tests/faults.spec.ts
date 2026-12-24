import { readFile } from "node:fs/promises"
import { expect, test, type Page } from "@playwright/test"
import { exampleSong } from "../src/music/examples.ts"
import { openStudio } from "./page.ts"

// Al posto di una parte della pagina, una che si rompe quando appare.
const breaks = (page: Page, file: string, name: string) =>
  page.route("**/src/ui/" + file + "*", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `export function ${name}() { if (!window.repaired) throw new Error("Broken on purpose"); return "Repaired" }
export const SoundPanel = ${name}
export default ${name}`,
    }),
  )
const project = { song: exampleSong("Disco"), name: "Prova" }

test("una finestra che non arriva dalla rete lo dice, e la volta dopo si apre", async ({ page }) => {
  const help = "**/src/ui/dialogs/Help.tsx*"
  await page.route(help, (route) => route.abort())
  await openStudio(page, { project })
  await page.keyboard.press("?")
  await expect(page.getByRole("alert")).toContainText("This window did not open")
  await expect(page.getByRole("region", { name: "Arrangement" })).toBeVisible()
  await page.unroute(help)
  await page.keyboard.press("?")
  await expect(page.locator("dialog[open]")).toBeVisible()
})

test("un pannello che si rompe non porta via il resto, e si riapre", async ({ page }) => {
  await breaks(page, "inspector/Inspector.tsx", "Inspector")
  await openStudio(page, { project })
  const fault = page.locator(".inspector")
  await expect(fault).toContainText("This panel ran into a problem")
  await expect(page.getByRole("region", { name: "Arrangement" })).toBeVisible()
  await page.evaluate(() => Object.assign(window, { repaired: true }))
  await fault.getByRole("button", { name: "Open it again" }).click()
  await expect(page.getByText("Repaired")).toBeVisible()
})

test("se si rompe la pagina il brano si può ancora salvare", async ({ page }) => {
  const { saved } = await openStudio(page, { project })
  await saved()
  // Il guasto arriva con la barra dei tasti, che si apre con K.
  await breaks(page, "shell/CommandBar.tsx", "CommandBar")
  await page.reload()
  await expect(page.getByRole("heading", { name: "The studio ran into a problem" })).toBeVisible()
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Save a copy to disk" }).click(),
  ])
  const file = JSON.parse(await readFile(await download.path(), "utf8"))
  expect(file.name).toBe("Prova")
  expect(file.song.progression).toEqual(project.song.progression)
})
