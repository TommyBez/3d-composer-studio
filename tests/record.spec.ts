import { expect, test, type Page } from "@playwright/test"
import { melody, pitches } from "./sung-input.ts"
import { encodeWav } from "../src/audio/encoding.ts"
import { session } from "../src/music/session.ts"
import { openStudio } from "./page.ts"

const project = { song: { ...session(true), bpm: 120 } }
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true })
const bpm = (page: Page) => page.getByRole("spinbutton", { name: "BPM" })
const recording = (page: Page) => button(page, "Discard recording")
// What is sung stays on this computer.
async function posts(page: Page) {
  const sent: string[] = []
  await page.route("**/studio-api/**", (route) => {
    if (route.request().method() !== "POST") return route.continue()
    sent.push(route.request().url())
    return route.abort()
  })
  return sent
}

test("lo stesso audio importato diventa note espressive o una presa vocale solo su scelta esplicita", async ({
  page,
}) => {
  const sent = await posts(page)
  const { errors, saved } = await openStudio(page, { project })
  const buffer = Buffer.from(encodeWav([melody(48000)], 48000))
  for (const name of ["Melody", "Voice"]) {
    await button(page, "Record").click()
    await page
      .getByLabel("Import " + name, { exact: true })
      .setInputFiles({ name: "intonazione.wav", mimeType: "audio/wav", buffer })
    await expect(page.getByText(name === "Melody" ? "Melody · 12 notes" : "Voice recorded")).toBeVisible({
      timeout: 20_000,
    })
    const { song, take } = await saved()
    const lead = song.tracks.lead.notes!
    expect(lead.map((n) => n.pitch)).toEqual(pitches.map((p) => p + 12))
    expect(lead.every((n) => n.expression && n.expression.length > 3)).toBe(true)
    if (name === "Voice") {
      expect(take?.beats).toBe(16)
      expect(take?.samples.length).toBe(8 * take!.sampleRate)
      expect(take!.samples.some((x) => Math.abs(x) > 0.5)).toBe(true)
    } else {
      expect(take).toBeUndefined()
      expect(song.tracks.vocal.enabled).toBe(false)
    }
  }
  await button(page, "Undo").click()
  expect((await saved()).take).toBeUndefined()
  expect(sent).toEqual([])
  expect(errors).toEqual([])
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
  const sent = await posts(page)
  const { errors, saved } = await openStudio(page, {
    project: { song: { ...project.song, progression: ["Am"] } },
  })
  const track = page.locator("html")
  await expect(track).not.toHaveAttribute("data-track", "live")
  await page.keyboard.press("h")
  await expect(page.locator(".notice.recording")).toContainText(/In [1-4]/)
  await expect(track).toHaveAttribute("data-track", "live")
  await expect(recording(page)).toHaveCount(0, { timeout: 8500 })
  await expect(track).toHaveAttribute("data-track", "ended")
  await expect(page.getByText(/^Melody · 4 notes/)).toBeVisible({ timeout: 20_000 })
  const { song, take } = await saved()
  expect(take).toBeUndefined()
  expect(song.tracks.lead.notes!.map((note) => note.pitch % 12)).toEqual([9, 0, 4, 2])
  await page.keyboard.press("v")
  await recording(page).click()
  await expect(track).toHaveAttribute("data-track", "ended")
  expect((await saved()).take).toBeUndefined()
  expect(sent).toEqual([])
  expect(errors).toEqual([])
})

test("una voce che si sta unendo alla presa resta nel suo brano, e non si perde se se ne canta un'altra", async ({
  page,
}) => {
  await page.goto("/")
  const result = await page.evaluate(async () => {
    const { Studio } = await import("/src/studio.ts")
    const { prepareVocal } = await import("/src/audio/vocal.ts")
    const { session, setTrack } = await import("/src/music/session.ts")
    const sampleRate = 8000
    const voice = (seconds: number, level: number) => new Float32Array(seconds * sampleRate).fill(level)
    // The song has changed tempo after its take, which has to be stretched.
    const song = { ...session(true), bpm: 120, progression: ["Am", "Am"] }
    const take = { samples: voice(4.8, 0.2), sampleRate, bpm: 100, beats: 8 }
    const sing = (s: InstanceType<typeof Studio>, bar: number) =>
      s.recorder.insert(voice(2, 0.5), sampleRate, "vocal", 0, { from: bar * 4, to: bar * 4 + 4 })

    const left = new Studio({ song, take })
    const joining = sing(left, 0)
    const tasks = [left.recorder.task]
    left.newSong()
    tasks.push(left.recorder.task)
    await joining
    const elsewhere = { tasks, take: !!left.project.take, notice: left.notice?.message }
    left.dispose()

    const s = new Studio({ song, take: { ...take } })
    const first = sing(s, 0)
    // The next bar is being sung when the first one is ready.
    s.recorder.recording = {} as never
    const old = s.project.take!
    await prepareVocal(old, setTrack(song, "vocal", { instrument: "original" }), sampleRate)
    await new Promise((resolve) => setTimeout(resolve, 50))
    const waiting = { untouched: s.project.take === old, notice: s.notice?.message }
    s.recorder.recording = undefined
    s.changed()
    await Promise.all([first, sing(s, 1)])
    const { samples, bpm } = s.project.take!
    const levels = [1, 3].map((second) => samples[second * sampleRate])
    s.dispose()
    return { elsewhere, waiting, bpm, levels }
  })
  expect(result.elsewhere).toEqual({
    tasks: ["Preparing the voice…", ""],
    take: false,
    notice: "New song",
  })
  expect(result.waiting).toEqual({ untouched: true, notice: undefined })
  expect(result.bpm).toBe(120)
  for (const level of result.levels) expect(level).toBeGreaterThan(0.7)
})

test("un rifiuto del microfono lascia disponibili i controlli manuali", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      value: async () => {
        throw new DOMException("Bloccato", "NotAllowedError")
      },
    })
  })
  await openStudio(page)
  await page.keyboard.press("h")
  await expect(page.getByRole("alert")).toContainText("Microphone blocked")
  await page.getByRole("button", { name: /^Disco/ }).click()
  await expect(button(page, "Pause")).toBeVisible()
})

test("una pausa a metà comando non applica la prima metà e la frase completa modifica il brano una volta", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      value: async () => {
        const ctx = new AudioContext()
        await ctx.resume()
        const stream = ctx.createMediaStreamDestination()
        const source = ctx.createBufferSource()
        const buffer = ctx.createBuffer(1, ctx.sampleRate * 3, ctx.sampleRate)
        const pcm = buffer.getChannelData(0)
        // Two halves of one sentence, 0.45 s apart.
        for (let i = 0; i < pcm.length; i++) {
          const t = i / ctx.sampleRate
          if (t < 0.7 || (t > 1.15 && t < 1.9)) pcm[i] = 0.3 * (Math.random() * 2 - 1)
        }
        source.buffer = buffer
        source.connect(stream)
        source.start(ctx.currentTime + 0.5)
        return stream.stream
      },
    })
  })
  const asked: string[] = []
  const phrases: Record<string, number> = {}
  await page.route("**/studio-api/**", async (route) => {
    const request = route.request()
    const path = request.url().split("/").pop()!
    if (path === "status") return route.fulfill({ json: { speech: true } })
    asked.push(path)
    if (path.startsWith("transcribe")) {
      const query = new URL(request.url()).searchParams
      const id = query.get("id")!
      phrases[id] = (phrases[id] ?? 0) + (request.postDataBuffer()?.length ?? 0)
      if (!query.has("end")) return route.fulfill({ json: {} })
      const half = phrases[id] < 32000 * 1.9
      return route.fulfill({ json: { text: half ? "metà" : "intero", model: "test", elapsedMs: 1 } })
    }
    if (path === "compose") {
      const edits = [request.postDataJSON().prompt === "intero" ? "bpm 122" : "bpm 90"]
      return route.fulfill({ json: { model: "test", edits, device: "test", elapsedMs: 1 } })
    }
    return route.fulfill({ json: { ready: true } })
  })
  await openStudio(page)
  await page.waitForTimeout(400)
  expect(asked, "Il solo caricamento non prepara i modelli").toEqual([])
  await page.keyboard.press("m")
  await expect(bpm(page)).toHaveValue("122")
  await page.waitForTimeout(700)
  await page.keyboard.press("Escape")
  await expect(bpm(page)).toHaveValue("122")
  await button(page, "Undo").click()
  await expect(bpm(page)).toHaveValue("120")
  await expect(button(page, "Undo")).toHaveAttribute("aria-disabled", "true")
})
