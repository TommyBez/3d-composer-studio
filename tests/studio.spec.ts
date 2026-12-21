import { test, expect, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { ALL_FORMATS, BufferSource, Input } from "mediabunny"
import { parseProject } from "../src/music/project.ts"
import { exampleSong } from "../src/music/examples.ts"

const control = (page: Page, name: string) => page.getByRole("button", { name, exact: true })
async function download(page: Page, name: RegExp) {
  await page.mouse.move(42, 85)
  await control(page, "Esporta").click()
  const file = page.waitForEvent("download")
  await page.getByRole("button", { name }).click()
  return readFile(await (await file).path())
}
test("suona la demo, modifica timbro e note, annulla e ricarica il progetto salvato", async ({ page }) => {
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  await page.goto("/")
  const press = (name: string) => control(page, name).click()
  await press("Ascolta la demo")
  await expect(control(page, "Pausa · Spazio")).toBeVisible()
  await page.keyboard.press("Space")
  await expect(control(page, "Riproduci · Spazio")).toBeVisible()
  await press("Mixer")
  await press("Modifica Piano")
  await press("Sintesi")
  const touch = page.getByLabel("Tocco Piano", { exact: true })
  await expect(touch).toHaveValue("55")
  await touch.press("End")
  await expect(touch).toHaveValue("100")
  await press("Annulla modifica")
  await expect(touch).toHaveValue("55")
  await press("Ripristina modifica")
  await expect(touch).toHaveValue("100")
  await press("Note")
  await page.getByLabel("Durata nuova nota").selectOption("2")
  await page.getByLabel("Intensità nuova nota").press("Home")
  await page.getByLabel("Intensità nuova nota").press("PageUp")
  const velocity = +(await page.getByLabel("Intensità nuova nota").inputValue())
  const key = control(page, "E4 · 2")
  await expect(key).toHaveAttribute("aria-pressed", "false")
  await key.click()
  await expect(key).toHaveAttribute("aria-pressed", "true")
  await press("Chiudi")
  const bytes = await download(page, /^Progetto/)
  const project = parseProject(bytes.toString())
  expect(project.song.tracks.piano.touch).toBe(1)
  expect(project.song.tracks.piano.pattern).toBeUndefined()
  expect(project.song.tracks.piano.notes).toContainEqual({
    pitch: 64,
    at: 0.25,
    length: 0.5,
    velocity: velocity / 127,
  })
  // IndexedDB must be sufficient even after the app is torn down.
  await expect
    .poll(async () =>
      page.evaluate(async () => {
        const { loadProject } = await import("/src/music/project.ts")
        return (await loadProject())?.song.tracks.piano.notes?.length
      }),
    )
    .toBe(project.song.tracks.piano.notes!.length)
  await page.reload()
  expect(parseProject((await download(page, /^Progetto/)).toString())).toEqual(project)
  await press("Menu progetto")
  await press("Nuovo brano")
  await expect(control(page, "Ascolta la demo")).toBeVisible()
  await press("Menu progetto")
  await page
    .locator('input[accept*="helium"]')
    .setInputFiles({ name: "Brano.helium", mimeType: "application/json", buffer: bytes })
  await expect(page.getByText("Progetto aperto")).toBeVisible()
  expect(parseProject((await download(page, /^Progetto/)).toString())).toEqual(project)
  expect(errors).toEqual([])
})

test("tempo e accordi manuali, esportazioni MIDI, WAV stereo a 24 bit e annullamento del video", async ({
  page,
}) => {
  await page.goto("/")
  const press = (name: string) => control(page, name).click()
  await press("Mixer")
  await press("Attiva Basso")
  await press("Tempo, accordi e stile")
  await page.getByLabel("BPM", { exact: true }).fill("100")
  await page.getByLabel("BPM", { exact: true }).press("Enter")
  await page.locator("#chords").fill("xxx")
  await press("Applica accordi")
  await expect(page.getByRole("alert")).toBeVisible()
  await page.locator("#chords").fill("Dm7 G7")
  await press("Applica accordi")
  await expect(page.locator(".bpm")).toContainText("100")
  const midi = await download(page, /^MIDI multitraccia/)
  expect(midi.subarray(0, 4).toString()).toBe("MThd")
  const wave = await download(page, /^Audio WAV/)
  expect(wave.toString("ascii", 0, 4)).toBe("RIFF")
  expect(wave.readUInt16LE(22)).toBe(2)
  expect(wave.readUInt32LE(24)).toBe(44100)
  expect(wave.readUInt16LE(34)).toBe(24)
  expect(wave.readUInt32LE(40)).toBe(44100 * 4.8 * 6)
  expect(wave.subarray(44).some(Boolean)).toBeTruthy()
  let cancelled = 0
  page.on("download", () => cancelled++)
  await press("Esporta")
  await page.getByRole("button", { name: /^Video con audio/ }).click()
  await press("Annulla esportazione")
  await expect(page.locator(".progress-pill")).toHaveCount(0, { timeout: 12000 })
  await expect(page.getByRole("alert")).toHaveCount(0)
  expect(cancelled).toBe(0)
})

test("i comandi si nascondono in proiezione e restano accessibili su schermi stretti", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 })
  await page.goto("/")
  await control(page, "Ascolta la demo").click()
  await expect(control(page, "Pausa · Spazio")).toBeVisible()
  await page.keyboard.press("f")
  await expect(page.locator("main")).toHaveClass(/projection/)
  await expect(page.locator("header.top")).toHaveAttribute("inert", "")
  await page.keyboard.press("f")
  await expect(page.locator("main")).not.toHaveClass(/projection/)
  await control(page, "Mixer").click()
  await control(page, "Modifica Accordi").click()
  await control(page, "Sintesi").click()
  await control(page, "Note").click()
  for (const [width, height] of [
    [320, 680],
    [390, 844],
    [852, 393],
    [1280, 720],
  ]) {
    await page.setViewportSize({ width, height })
    const overflow = await page
      .locator("main,.contents,.settings,.clip-controls,.editor")
      .evaluateAll((elements) =>
        elements
          .filter((e) => e.scrollWidth > e.clientWidth + 1)
          .map((e) => [e.className, e.scrollWidth, e.clientWidth]),
      )
    expect(overflow, String(width)).toEqual([])
  }
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog")).toHaveCount(0)
})

test("il video termina sul campione del WAV anche per un numero non intero di fotogrammi", async ({
  page,
}) => {
  test.setTimeout(80000)
  const requests: string[] = []
  page.on("request", (r) => requests.push(new URL(r.url()).pathname))
  await page.goto("/")
  const press = (name: string) => control(page, name).click()
  await press("Mixer")
  await press("Attiva Piano")
  await press("Tempo, accordi e stile")
  await page.getByLabel("BPM", { exact: true }).fill("122")
  await page.getByLabel("BPM", { exact: true }).press("Enter")
  await page.locator("#chords").fill("C7alt")
  await press("Applica accordi")
  const wave = await download(page, /^Audio WAV/)
  const frames = wave.readUInt32LE(40) / 6
  const rate = wave.readUInt32LE(24)
  expect(frames).toBe(Math.round(((4 * 60) / 122) * rate))
  const video = await download(page, /^Video con audio/)
  const input = new Input({ source: new BufferSource(video), formats: ALL_FORMATS })
  try {
    const audio = await input.getPrimaryAudioTrack()
    const picture = await input.getPrimaryVideoTrack()
    expect(await audio!.getNumberOfChannels()).toBe(2)
    expect(await picture!.getDisplayHeight()).toBe(1080)
    expect(await picture!.getDisplayWidth()).toBe(1920)
    const duration = frames / rate
    const a = await audio!.computeDuration(),
      v = await picture!.computeDuration()
    const mp4 = video.toString("ascii", 4, 8) === "ftyp"
    expect(Math.abs(a - duration)).toBeLessThan(mp4 ? 1 / rate : 0.022)
    expect(Math.abs(v - duration)).toBeLessThan(mp4 ? 1 / rate : 0.002)
  } finally {
    input.dispose()
  }
  expect(requests).toContain("/instruments.wasm")
  expect(requests.some((r) => /\.(flac|sf2|wav|mp3|aif|ogg|m4a)$/i.test(r))).toBe(false)
  expect(requests.some((r) => r.endsWith("/compose"))).toBe(false)
})

test("gli esempi sono partiture modificabili e si ascoltano senza microfono o modello", async ({ page }) => {
  const paid: string[] = []
  await page.route("**/studio-api/*", async (route) => {
    const url = route.request().url()
    if (url.endsWith("/status")) return route.fulfill({ json: { speech: false, composer: false } })
    paid.push(url)
    return route.abort()
  })
  await page.goto("/")
  for (const name of ["Vespro", "Notturno", "Disco"] as const) {
    await control(page, "Menu progetto").click()
    await page.getByRole("button", { name: /^Brani di esempio/ }).click()
    await page.getByRole("button", { name: new RegExp("^" + name) }).click()
    await expect(control(page, "Pausa · Spazio")).toBeVisible()
    await control(page, "Pausa · Spazio").click()
    const saved = parseProject((await download(page, /^Progetto/)).toString())
    expect(saved.song).toEqual(exampleSong(name))
    expect(saved.take).toBeUndefined()
    await control(page, "Annulla modifica").click()
    await expect(control(page, "Ascolta la demo")).toBeVisible()
  }
  expect(paid).toEqual([])
})

test("l’anteprima nel mixer suona una sola frase e si spegne alla chiusura senza salvare modifiche", async ({
  page,
}) => {
  await page.goto("/")
  const press = (name: string) => control(page, name).click()
  await press("Mixer")
  await press("Modifica Piano")
  await press("Ascolta timbro Piano")
  await expect(control(page, "Interrompi preascolto Piano")).toBeVisible()
  await expect(control(page, "Attiva Piano")).toHaveAttribute("aria-pressed", "false")
  await expect(control(page, "Ascolta timbro Piano")).toBeVisible({ timeout: 4000 })
  await press("Ascolta timbro Piano")
  await press("Chiudi")
  await expect(control(page, "Annulla modifica")).toBeDisabled()
  await expect(control(page, "Ascolta la demo")).toBeVisible()
  await expect(control(page, "Riproduci · Spazio")).toBeVisible()
})

test("WebM mantiene l’attacco e la durata del giro quando il codec MP4 non è disponibile", async ({
  page,
}) => {
  test.setTimeout(80000)
  await page.addInitScript(() => {
    const supported = VideoEncoder.isConfigSupported.bind(VideoEncoder)
    VideoEncoder.isConfigSupported = (config) =>
      config.codec.startsWith("avc") ? Promise.resolve({ supported: false, config }) : supported(config)
  })
  await page.goto("/")
  const press = (name: string) => control(page, name).click()
  await press("Mixer")
  await press("Attiva Batteria")
  await press("Tempo, accordi e stile")
  await page.getByLabel("BPM", { exact: true }).fill("128")
  await page.getByLabel("BPM", { exact: true }).press("Enter")
  await page.locator("#chords").fill("Dm7")
  await press("Applica accordi")
  const data = await download(page, /^Video con audio/)
  const duration = Math.round((240 / 128) * 44100) / 44100
  const input = new Input({ source: new BufferSource(data), formats: ALL_FORMATS })
  try {
    const audio = await input.getPrimaryAudioTrack()
    const picture = await input.getPrimaryVideoTrack()
    expect(await audio!.getCodec()).toBe("opus")
    expect(await picture!.getCodec()).toBe("vp9")
    expect(Math.abs((await audio!.computeDuration()) - duration)).toBeLessThan(0.001)
    expect(Math.abs((await picture!.computeDuration()) - duration)).toBeLessThan(0.001)
    const headerDuration = await input.getDurationFromMetadata()
    expect(headerDuration).not.toBeNull()
    expect(Math.abs(headerDuration! - duration)).toBeLessThan(1 / 44100)
    const decoded = await page.evaluate(async (base64) => {
      const binary = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
      const context = new OfflineAudioContext(2, 1, 48000)
      const pcm = await context.decodeAudioData(binary.buffer)
      const signal = pcm.getChannelData(0)
      const onset = signal.findIndex((s) => Math.abs(s) > 0.05)
      return { duration: pcm.duration, onset }
    }, data.toString("base64"))
    expect(Math.abs(decoded.duration - duration)).toBeLessThan(0.001)
    expect(decoded.onset).toBeGreaterThanOrEqual(0)
    expect(decoded.onset).toBeLessThan(0.012 * 48000)
  } finally {
    input.dispose()
  }
})
