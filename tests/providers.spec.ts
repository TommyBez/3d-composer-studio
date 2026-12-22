import { test, expect } from "@playwright/test"
import { fullModel, fastModel } from "../src/music/models.ts"

const retired = ["typesafe-ai/jev-1.16.0", "liquid/d1.3-ultra"]

test("le vecchie selezioni automatiche ripartono da Helium, una scelta diretta rimane salvata", async ({
  page,
}) => {
  await page.route("**/studio-api/status", (route) =>
    route.fulfill({ json: { speech: true, composer: true, cloud: fullModel } }),
  )
  await page.addInitScript((id) => {
    if (!sessionStorage.getItem("tested")) {
      localStorage.setItem("studio.composer", id)
      sessionStorage.setItem("tested", "1")
    }
  }, retired[0])
  const button = page.getByRole("button", { name: "Scegli modello e lingua" })
  await page.goto("/")
  await expect(button).toHaveText("Gemini Helium")
  expect(await page.evaluate(() => localStorage.getItem("studio.composer"))).toBeNull()
  await button.click()
  const picker = page.getByRole("combobox", { name: "Compositore" })
  await expect(picker).toHaveValue(fullModel)
  for (const id of retired) await expect(picker.locator('option[value="' + id + '"]')).toHaveCount(0)
  await picker.selectOption(fastModel)
  await page.reload()
  await expect(button).toContainText("Muse Glimmer")
})

test("l’API rifiuta i router dismessi e le richieste da altri siti", async ({ request }) => {
  const headers = { "X-Studio": "1" }
  for (const provider of retired) {
    const res = await request.post("/studio-api/compose", {
      headers,
      data: { provider, prompt: "test", state: "" },
    })
    expect(res.status()).toBe(400)
    expect(await res.json()).toEqual({ error: "Modello non disponibile." })
  }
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
  await page.route("**/studio-api/status", (route) =>
    route.fulfill({ json: { speech: true, composer: true, cloud: fullModel } }),
  )
  await page.route("**/studio-api/compose", (route) => {
    calls.push(route.request().postDataJSON())
    return route.fulfill({ status: 503, json: { error: "Compositore disconnesso" } })
  })
  await page.goto("/")
  await expect(page.locator(".model-label")).toHaveText("Gemini Helium")
  const prompt = "Fammi sentire un giro disco a 122 BPM con un organo e batteria"
  await page.getByLabel("Richiesta musicale").fill(prompt)
  await page.getByLabel("Richiesta musicale").press("Enter")
  await expect(page.getByRole("alert")).toHaveText("Compositore disconnesso")
  expect(calls).toEqual([{ provider: fullModel, prompt, state: expect.any(String) }])
  await expect(page.getByRole("button", { name: "Annulla modifica" })).toBeDisabled()
  await expect(page.getByRole("button", { name: "Riproduci · Spazio" })).toBeVisible()
  await expect(page.locator(".bpm")).toContainText("120")
  await page.getByRole("button", { name: "Attività", exact: true }).click()
  await expect(page.locator(".history")).toContainText(prompt)
  await expect(page.locator(".history")).toContainText("Compositore disconnesso")
})

test("una sequenza non valida non avvia mai un altro giro o una melodia automatica", async ({ page }) => {
  const invalid = ["bpm 92", "chords Fm9 NonValido C7", "sound piano piano", "play"]
  const partial = ["bpm 94", "sound piano piano", "pitch piano high"]
  let i = 0
  await page.route("**/studio-api/status", (route) =>
    route.fulfill({ json: { speech: true, composer: true, cloud: fullModel } }),
  )
  await page.route("**/studio-api/compose", (route) =>
    route.fulfill({
      json: { model: fullModel, edits: i++ ? partial : invalid, device: "test", elapsedMs: 1 },
    }),
  )
  await page.goto("/")
  await expect(page.locator(".model-label")).toHaveText("Gemini Helium")
  const input = page.getByLabel("Richiesta musicale")
  await input.fill("Un notturno sul piano")
  await input.press("Enter")
  await expect(page.getByText("Brano invariato · Vedi attività")).toBeVisible()
  await expect(page.locator(".bpm")).toContainText("120")
  await expect(page.getByRole("button", { name: "Annulla modifica" })).toBeDisabled()
  await expect(page.getByRole("button", { name: "Riproduci · Spazio" })).toBeVisible()
  await input.fill("Accendi il piano e alzalo")
  await input.press("Enter")
  await expect(page.getByText("Una modifica scartata · Vedi attività")).toBeVisible()
  await expect(page.locator(".bpm")).toContainText("94")
  await page.getByRole("button", { name: "Attività", exact: true }).click()
  await expect(page.locator(".history")).toContainText("Accordo non riconosciuto · NonValido")
  await page.locator(".history summary").first().click()
  await expect(page.locator(".history pre").first()).toContainText("pitch piano high")
  expect(i).toBe(2)
})

test("la preparazione dei modelli locali accetta solo richieste dello studio", async ({ request }) => {
  const send = (headers: Record<string, string>, data: unknown) =>
    request.post("/studio-api/warm", { headers, data })
  const studio = { "X-Studio": "1" }
  expect((await send({ ...studio, Origin: "https://other.invalid" }, { model: "speech" })).status()).toBe(403)
  expect((await send({ ...studio, "sec-fetch-site": "cross-site" }, { model: "speech" })).status()).toBe(403)
  expect((await send({}, { model: "speech" })).status()).toBe(400)
  expect((await request.get("/studio-api/warm", { headers: studio })).status()).toBe(400)
  for (const data of [{}, { model: "../speech" }, { model: "composer", state: 1 }])
    expect((await send(studio, data)).status()).toBe(400)
  const long = await send(studio, { model: "composer", state: "x".repeat(4001) })
  expect(long.status()).toBe(400)
})
