import { expect, type Page } from "@playwright/test"
import { projectText } from "../src/music/project.ts"
import type { Project } from "../src/music/session.ts"

// Opens the studio, with a song if one is given. The picture of the score is
// left out unless a test is about it: here software draws it, and it would take
// the time of everything else.
export async function openStudio(page: Page, { project, scene = false }: Opening = {}) {
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  if (!scene)
    await page.route(/\/src\/scene\/view\.ts/, (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: "export const startScene = () => () => {}",
      }),
    )
  await page.goto("/")
  await expect(page.getByRole("main")).toBeVisible()
  if (project) {
    await page.getByLabel("Open a project file").setInputFiles({
      name: "Test.composer",
      mimeType: "application/json",
      buffer: Buffer.from(projectText(project)),
    })
    await expect(page.getByText("Project opened")).toBeVisible()
  }
  return { errors, saved: () => saved(page) }
}
type Opening = { project?: Project; scene?: boolean }

// The song as this browser keeps it, once every edit has been written.
async function saved(page: Page) {
  const light = page.locator(".save-light")
  if (await light.count()) await expect(light).toHaveAttribute("aria-label", "Saved in this browser")
  // An empty song has no light, and is written after a moment all the same.
  else await page.waitForTimeout(500)
  return page.evaluate(async () => {
    const { loadProject } = await import("/src/music/library.ts")
    return (await loadProject())!
  })
}
