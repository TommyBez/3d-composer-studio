import { test, expect, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { melody, pitches } from "./sung-input.ts"
import { encodeWav } from "../src/audio/encoding.ts"
import { parseProject } from "../src/music/project.ts"

async function save(page: Page) {
  await page.mouse.move(70, 50)
  await page.getByRole("button", { name: "Menu progetto" }).click()
  const file = page.waitForEvent("download")
  await page.getByRole("button", { name: /^Salva progetto/ }).click()
  return parseProject(await readFile(await (await file).path(), "utf8"))
}

test("lo stesso audio importato diventa note espressive o una presa vocale solo su scelta esplicita", async ({
  page,
}) => {
  const sent: string[] = []
  await page.route("**/studio-api/**", (route) => {
    if (route.request().method() === "POST") {
      sent.push(route.request().url())
      return route.abort()
    }
    return route.continue()
  })
  await page.goto("/")
  const samples = melody(48000)
  const buffer = Buffer.from(encodeWav([samples], 48000))
  for (const name of ["Melodia", "Voce"]) {
    await page.getByRole("button", { name: "Registra o importa" }).click()
    await page.getByRole("button", { name: "Importa un file audio" }).click()
    await page
      .getByLabel("Importa " + name, { exact: true })
      .setInputFiles({ name: "intonazione.wav", mimeType: "audio/wav", buffer })
    await expect(page.getByText(name === "Melodia" ? "Melodia · 12 note" : "Voce registrata")).toBeVisible()
    const project = await save(page)
    const lead = project.song.tracks.lead.notes!
    expect(lead.map((n) => n.pitch)).toEqual(pitches.map((p) => p + 12))
    expect(lead.every((n) => n.expression && n.expression.length > 3)).toBe(true)
    if (name === "Voce") {
      expect(project.take?.beats).toBe(16)
      expect(project.take?.samples.length).toBe(8 * project.take!.sampleRate)
      expect(project.take!.samples.some((x) => Math.abs(x) > 0.5)).toBe(true)
    } else {
      expect(project.take).toBeUndefined()
      expect(project.song.tracks.vocal.enabled).toBe(false)
    }
  }
  await page.getByRole("button", { name: "Annulla modifica" }).click()
  expect((await save(page)).take).toBeUndefined()
  expect(sent).toEqual([])
})

test("dal microfono iniettato al loop, il conteggio si conclude e il microfono viene rilasciato", async ({
  page,
}) => {
  // Only test code provides the input. No permission request and no physical mic.
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      value: async () => {
        const ctx = new AudioContext()
        await ctx.resume()
        const stream = ctx.createMediaStreamDestination()
        const source = ctx.createBufferSource()
        const rate = ctx.sampleRate
        const buffer = ctx.createBuffer(1, rate * 2, rate)
        const pcm = buffer.getChannelData(0)
        for (let i = 0; i < pcm.length; i++) {
          const f = [220, 261.63, 329.63, 293.66][Math.floor((i / rate) * 2)]
          const t = (i / rate) % 0.5
          pcm[i] =
            0.45 * Math.sin(2 * Math.PI * f * t) * Math.max(0, Math.min(1, t / 0.02, (0.39 - t) / 0.03))
        }
        source.buffer = buffer
        source.connect(stream)
        // A single bar played after the four 120 BPM count-in clicks.
        source.start(ctx.currentTime + 2.18)
        const track = stream.stream.getAudioTracks()[0]
        const stop = track.stop.bind(track)
        track.stop = () => {
          stop()
          document.documentElement.dataset.track = track.readyState
          void ctx.close()
        }
        document.documentElement.dataset.track = track.readyState
        return stream.stream
      },
    })
  })
  const unexpected: string[] = []
  await page.route("**/studio-api/**", (route) => {
    if (route.request().method() === "POST") {
      unexpected.push(route.request().url())
      return route.abort()
    }
    return route.continue()
  })
  await page.goto("/")
  await expect(page.locator("html")).not.toHaveAttribute("data-track", "live")
  await page.getByLabel("Tempo, accordi e stile").click()
  await page.locator("#chords").fill("Am")
  await page.getByRole("button", { name: "Applica accordi" }).click()
  await page.keyboard.press("h")
  await expect(page.locator(".countdown")).toContainText("Inizio fra")
  await expect(page.locator("html")).toHaveAttribute("data-track", "live")
  await expect(page.locator(".recording")).toHaveCount(0, { timeout: 8500 })
  await expect(page.locator("html")).toHaveAttribute("data-track", "ended")
  await expect(page.locator(".notice")).toContainText("Melodia")
  const project = await save(page)
  expect(project.take).toBeUndefined()
  const notes = project.song.tracks.lead.notes!
  expect(notes.map((note) => note.pitch % 12)).toEqual([9, 0, 4, 2])
  await page.keyboard.press("v")
  await expect(page.locator(".recording")).toBeVisible()
  await page.getByRole("button", { name: "Scarta registrazione" }).click()
  await expect(page.locator("html")).toHaveAttribute("data-track", "ended")
  expect((await save(page)).take).toBeUndefined()
  expect(unexpected).toEqual([])
})

test("un rifiuto del microfono lascia disponibili i controlli manuali", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      value: async () => {
        throw new DOMException("Bloccato", "NotAllowedError")
      },
    })
  })
  await page.goto("/")
  await page.keyboard.press("h")
  await expect(page.getByRole("alert")).toContainText("Microfono bloccato")
  await page.getByRole("button", { name: "Ascolta la demo" }).click()
  await expect(page.getByRole("button", { name: "Pausa · Spazio" })).toBeVisible()
})
