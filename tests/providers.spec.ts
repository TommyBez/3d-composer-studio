import { test, expect } from "@playwright/test"

test("l’API rifiuta le richieste da altri siti", async ({ request }) => {
  const headers = { "X-Studio": "1" }
  for (const extra of [{ Origin: "https://other.invalid" }, { "sec-fetch-site": "cross-site" }] as Record<
    string,
    string
  >[]) {
    const res = await request.post("/studio-api/compose", { headers: { ...headers, ...extra }, data: {} })
    expect(res.status()).toBe(403)
  }
  const invalid = await request.post("/studio-api/compose", { data: {} })
  expect(invalid.status()).toBe(400)
})

test("un errore del modello non fa partire musica sostitutiva", async ({ page }) => {
  const calls: unknown[] = []
  await page.route("**/studio-api/status", (route) => route.fulfill({ json: { speech: true } }))
  await page.route("**/studio-api/compose", (route) => {
    calls.push(route.request().postDataJSON())
    return route.fulfill({ status: 503, json: { error: "Compositore disconnesso" } })
  })
  await page.goto("/")
  const prompt = "Fammi sentire un giro disco a 122 BPM con un organo e batteria"
  await page.getByLabel("Music request").fill(prompt)
  await page.getByLabel("Music request").press("Enter")
  await expect(page.getByRole("alert")).toHaveText("Compositore disconnesso")
  expect(calls).toEqual([{ prompt, state: expect.any(String) }])
  await expect(page.getByRole("button", { name: "Undo" })).toBeDisabled()
  await expect(page.getByRole("button", { name: "Play · Space" })).toBeVisible()
  await expect(page.locator(".bpm")).toContainText("120")
  await page.getByRole("button", { name: "Activity", exact: true }).click()
  await expect(page.locator(".history")).toContainText(prompt)
  await expect(page.locator(".history")).toContainText("Compositore disconnesso")
})

test("una sequenza non valida non avvia mai un altro giro o una melodia automatica", async ({ page }) => {
  const invalid = ["bpm 92", "chords Fm9 NonValido C7", "sound piano piano", "play"]
  const partial = ["bpm 94", "sound piano piano", "pitch piano high"]
  let i = 0
  await page.route("**/studio-api/status", (route) => route.fulfill({ json: { speech: true } }))
  await page.route("**/studio-api/compose", (route) =>
    route.fulfill({
      json: { model: "test", edits: i++ ? partial : invalid, device: "test", elapsedMs: 1 },
    }),
  )
  await page.goto("/")
  const input = page.getByLabel("Music request")
  await input.fill("Un notturno sul piano")
  await input.press("Enter")
  await expect(page.getByText("Song unchanged · See activity")).toBeVisible()
  await expect(page.locator(".bpm")).toContainText("120")
  await expect(page.getByRole("button", { name: "Undo" })).toBeDisabled()
  await expect(page.getByRole("button", { name: "Play · Space" })).toBeVisible()
  await input.fill("Accendi il piano e alzalo")
  await input.press("Enter")
  await expect(page.getByText("One change rejected · See activity")).toBeVisible()
  await expect(page.locator(".bpm")).toContainText("94")
  await page.getByRole("button", { name: "Activity", exact: true }).click()
  await expect(page.locator(".history")).toContainText("Unrecognized chord · NonValido")
  await page.locator(".history summary").first().click()
  await expect(page.locator(".history pre").first()).toContainText("pitch piano high")
  expect(i).toBe(2)
})
