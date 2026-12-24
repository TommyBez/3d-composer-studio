import { test, expect, type Locator, type Page } from "@playwright/test"
import { projectText } from "../src/music/project.ts"
import { addTrack, session, type Project } from "../src/music/session.ts"
import { openStudio } from "./page.ts"

const disco: Project = { song: session(true) }
// The disco band with some more players.
function band(tracks: number): Project {
  let { song } = disco
  for (let i = 0; i < tracks; i++)
    song = addTrack(song, (["harmony", "piano", "arp", "lead"] as const)[i % 4]).song
  return { song }
}

async function openDesk(page: Page, tab: "Mixer" | "Master" = "Mixer", project = disco) {
  const studio = await openStudio(page, { project })
  await page.getByRole("tab", { name: tab }).click()
  await expect(page.getByLabel(tab === "Mixer" ? "Main volume" : "Master air")).toBeAttached()
  return studio
}
const strip = (page: Page, name: string) => page.getByRole("group", { name: name + " channel", exact: true })
const fader = (page: Page, name: string) => page.getByLabel(name, { exact: true })
const decibels = (control: Locator) =>
  control.getAttribute("aria-valuetext").then((text) => Number.parseFloat(text!))
const undo = (page: Page) => page.getByRole("button", { name: "Undo", exact: true })

// A press on a control, then a way down (or up, if negative) in small steps.
async function pull(page: Page, control: Locator, down: number, { release = true, steps = 12 } = {}) {
  const box = (await control.boundingBox())!
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
  await page.mouse.move(x, y)
  await page.mouse.down()
  if (down) await page.mouse.move(x, y + down, { steps })
  if (release) await page.mouse.up()
}
const rail = (page: Page, name: string) => page.locator("label", { has: fader(page, name) })

test("ogni traccia ha il suo canale, con volume, posto, muto e solo", async ({ page }) => {
  const { errors, saved } = await openDesk(page)
  await expect(page.getByRole("group", { name: / channel$/ })).toHaveCount(7)
  const bass = strip(page, "Bass")
  await bass.getByRole("button", { name: "Mute Bass channel" }).click()
  await expect(bass.getByRole("button", { name: "Mute Bass channel" })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  // Heard alone for a moment, it is silent again after.
  const alone = bass.getByRole("button", { name: "Solo Bass channel" })
  await alone.click()
  await expect(bass).not.toHaveClass(/asleep/)
  await alone.click()
  await expect(bass).toHaveClass(/asleep/)
  await page.getByLabel("Bass channel pan").focus()
  await page.keyboard.press("End")
  const reading = (await bass.locator(".strip-side .value").boundingBox())!
  const cap = (await bass.locator(".fader .cap").boundingBox())!
  expect(reading.x + reading.width, "«100 R» non finisce sotto il cursore").toBeLessThan(cap.x)
  await page.getByLabel("Bass channel reverb").focus()
  await page.keyboard.press("End")
  let { song } = await saved()
  expect(song.tracks.bass.enabled).toBe(false)
  expect(song.tracks.bass.pan).toBeGreaterThan(0)
  expect(song.tracks.bass.reverb).toBe(1)

  // One button wakes them all, however far they are.
  await strip(page, "Drums").getByRole("button", { name: "Mute Drums channel" }).click()
  await page.getByRole("button", { name: "Mute off · 2" }).click()
  await strip(page, "Drums").getByRole("button", { name: "Solo Drums channel" }).click()
  await strip(page, "Bass").getByRole("button", { name: "Solo Bass channel" }).click()
  await page.getByRole("button", { name: "Solo off · 2" }).click()
  await expect(page.getByRole("button", { name: /^(Mute|Solo) off/ })).toHaveCount(0)
  song = (await saved()).song
  expect([song.tracks.bass, song.tracks.drums].map(({ enabled, solo }) => [enabled, solo])).toEqual([
    [true, false],
    [true, false],
  ])
  expect(errors).toEqual([])
})

test("il volume segue la mano da dove lo si prende, e un trascinamento è un solo passo", async ({ page }) => {
  const { errors, saved } = await openDesk(page)
  const volume = fader(page, "Bass fader")
  const usual = await decibels(volume)
  await pull(page, rail(page, "Bass fader"), 0)
  expect(await decibels(volume), "Una pressione da sola non cambia il mix").toBe(usual)

  await pull(page, rail(page, "Bass fader"), 40)
  const lower = await decibels(volume)
  expect(lower).toBeLessThan(usual - 3)
  await undo(page).click()
  expect(await decibels(volume)).toBe(usual)
  await page.getByRole("button", { name: "Redo", exact: true }).click()
  expect(await decibels(volume)).toBe(lower)

  // Taken back in the middle of a drag, the volume goes on from the hand.
  await pull(page, rail(page, "Bass fader"), 20, { release: false })
  await page.keyboard.press("Control+z")
  await expect.poll(() => decibels(volume)).toBe(lower)
  await page.mouse.up()

  await page.keyboard.down("Shift")
  await pull(page, rail(page, "Bass fader"), 40)
  await page.keyboard.up("Shift")
  const fine = lower - (await decibels(volume))
  expect(fine).toBeGreaterThan(0)
  expect(fine).toBeLessThan((usual - lower) / 2)

  await rail(page, "Bass fader").dblclick()
  expect(await decibels(volume)).toBe(usual)
  // Home goes back to the start of the song, and moves a control for those who
  // came to it with the keyboard.
  await fader(page, "Main volume").focus()
  await page.keyboard.press("ArrowLeft")
  await page.keyboard.press("Home")
  const { song } = await saved()
  expect(song.volume).toBe(0)
  expect(song.tracks.bass.volume).toBeCloseTo(disco.song.tracks.bass.volume, 3)
  expect(errors).toEqual([])
})

test("un volume si mette al punto giusto con le frecce, o scrivendolo", async ({ page }) => {
  const { errors, saved } = await openDesk(page)
  const volume = fader(page, "Bass fader")
  const usual = await decibels(volume)
  await pull(page, rail(page, "Bass fader"), 0)
  await page.keyboard.press("ArrowDown")
  expect(await decibels(volume)).toBeCloseTo(usual - 0.5, 1)
  await page.keyboard.press("Shift+ArrowDown")
  expect(await decibels(volume)).toBeCloseTo(usual - 0.6, 1)

  for (const [name, written, read] of [
    ["Bass", "-inf", "-∞"],
    ["Bass", "20", "0.0"],
    ["Bass", "-7,5", "-7.5"],
    ["Main", "-6", "-6.0"],
  ]) {
    const level = fader(page, name + " level in dB")
    await level.click()
    await page.keyboard.type(written)
    await page.keyboard.press("Enter")
    await expect(level).toHaveValue(read)
  }
  await fader(page, "Bass level in dB").click()
  await page.keyboard.type("-30")
  await page.keyboard.press("Escape")
  await expect(volume).toHaveAttribute("aria-valuetext", "-7.5 dB")
  expect((await saved()).song.volume).toBeCloseTo(0.5012, 4)
  expect(errors).toEqual([])
})

test("i canali seguono la selezione e la guidano", async ({ page }) => {
  const { errors } = await openDesk(page, "Mixer", band(20))
  const sound = page.getByRole("heading", { level: 2 })
  await pull(page, strip(page, "Bass").getByText("Pan", { exact: true }), 0)
  await expect(sound.filter({ hasText: /^Bass$/ })).toBeVisible()

  // The last track, chosen in the arrangement, brings its channel into view.
  await expect(strip(page, "Melody 6")).not.toBeInViewport()
  await page.getByRole("button", { name: "Melody 6", exact: true }).click()
  await expect(strip(page, "Melody 6")).toBeInViewport({ ratio: 1 })
  const name = (track: string) => page.getByRole("button", { name: "Select " + track, exact: true })
  await expect(name("Melody 6")).toHaveAttribute("aria-pressed", "true")

  // The wheel walks along the console.
  await strip(page, "Melody 6").hover()
  await page.mouse.wheel(0, -5000)
  await expect(strip(page, "Chords")).toBeInViewport({ ratio: 1 })
  await expect(page.getByRole("region", { name: "Main output" })).toBeInViewport({ ratio: 1 })

  // So do the arrows, from the name of a channel to the next.
  await name("Chords").focus()
  await page.keyboard.press("ArrowRight")
  await expect(name("Chords 2")).toBeFocused()
  await expect(name("Chords 2")).toHaveAttribute("aria-pressed", "true")
  await page.keyboard.press("ArrowLeft")
  await page.keyboard.press("ArrowLeft")
  await expect(name("Chords")).toBeFocused()

  await name("Bass").dblclick()
  await page.keyboard.type("Low end")
  await page.keyboard.press("Enter")
  await expect(strip(page, "Low end")).toBeVisible()
  expect(errors).toEqual([])
})

test("gli effetti degli accordi si vedono solo sulle tracce che ci passano", async ({ page }) => {
  let { song } = disco
  for (const instrument of ["strings", "rhodes"] as const)
    song = addTrack(song, "harmony", { instrument }).song
  const { errors } = await openDesk(page, "Mixer", { song })
  const effects = page.getByRole("group", { name: "Chord effects" })
  for (const [name, there] of [
    ["Chords 2", 0],
    ["Chords", 1],
    ["Chords 3", 1],
  ] as const) {
    await page.getByRole("button", { name: "Select " + name, exact: true }).click()
    await expect(page.getByRole("heading", { level: 2, name, exact: true })).toBeVisible()
    await expect(effects).toHaveCount(there)
  }
  await effects.getByRole("button", { name: "Phaser" }).hover()
  await expect(page.getByText("Shared by the chord keyboards")).toBeVisible()
  expect(errors).toEqual([])
})

test("il ripristino di un gruppo riguarda tutto quello che il gruppo mostra", async ({ page }) => {
  const { errors, saved } = await openDesk(page)
  const reset = page.getByRole("button", { name: "Reset shape" })
  await page.getByRole("button", { name: "Select Arpeggio", exact: true }).click()
  await expect(reset).toHaveCount(0)
  for (const knob of ["filter", "release"]) {
    await page.getByLabel("Arpeggio " + knob, { exact: true }).focus()
    await page.keyboard.press("ArrowDown")
  }
  await reset.click()
  await expect(reset).toHaveCount(0)
  const { tone, release } = (await saved()).song.tracks.arp
  expect([tone, release]).toEqual([0.8, undefined])
  expect(errors).toEqual([])
})

test("un canale che sparisce sotto la mano non rompe nulla e non torna", async ({ page }) => {
  const { errors, saved } = await openDesk(page)
  await strip(page, "Piano").hover()
  await strip(page, "Piano").getByRole("button", { name: "Piano options" }).click()
  await page.getByRole("menuitem", { name: "Duplicate" }).click()
  await expect(strip(page, "Piano 2")).toBeVisible()
  await pull(page, rail(page, "Piano 2 fader"), 20, { release: false })
  // The first step back is the drag, the second the track.
  await page.keyboard.press("Control+z")
  await page.keyboard.press("Control+z")
  await expect(strip(page, "Piano 2")).toHaveCount(0)
  await page.mouse.move(300, 700, { steps: 5 })
  await page.mouse.up()
  expect(Object.keys((await saved()).song.tracks)).not.toContain("piano2")

  await strip(page, "Bass").hover()
  await strip(page, "Bass").getByRole("button", { name: "Bass options" }).click()
  await page.getByRole("menuitem", { name: "Remove Bass" }).click()
  await expect(strip(page, "Bass")).toHaveCount(0)
  await undo(page).click()
  await expect(strip(page, "Bass")).toBeVisible()
  expect(errors).toEqual([])
})

test("con più altezza ogni canale mostra toni, compressione e colore", async ({ page }) => {
  const { errors, saved } = await openDesk(page)
  await expect(page.getByLabel("Bass channel low")).toHaveCount(0)
  await page.getByRole("separator", { name: "Height of the editor" }).focus()
  for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowUp")
  for (const [name, key] of [
    ["low", "ArrowUp"],
    ["high", "ArrowDown"],
    ["comp", "End"],
    ["drive", "End"],
  ]) {
    await page.getByLabel("Bass channel " + name, { exact: true }).focus()
    await page.keyboard.press(key)
  }
  // Space plays and pauses even with a hand on a knob.
  await page.keyboard.press("Space")
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible()
  await page.keyboard.press("Space")
  const { bass } = (await saved()).song.tracks
  expect(bass.low).toBeGreaterThan(0.5)
  expect(bass.high).toBeLessThan(0.5)
  expect([bass.mid, bass.comp, bass.drive]).toEqual([undefined, 1, 1])
  expect(errors).toEqual([])
})

// Counts the renders of React and the spectra that are listening.
async function watch(page: Page) {
  await page.addInitScript(() => {
    const counts = { commits: 0, taps: new Set<AudioNode>() }
    Object.assign(window, {
      counts,
      __REACT_DEVTOOLS_GLOBAL_HOOK__: {
        renderers: new Map(),
        supportsFiber: true,
        inject: () => 1,
        onScheduleFiberRoot() {},
        onCommitFiberRoot: () => counts.commits++,
        onCommitFiberUnmount() {},
        onPostCommitFiberRoot() {},
      },
    })
    const { connect, disconnect } = AudioNode.prototype
    AudioNode.prototype.connect = function (this: AudioNode, to: any, ...rest: any[]) {
      if (to instanceof AnalyserNode && to.fftSize === 8192) counts.taps.add(to)
      return (connect as any).call(this, to, ...rest)
    } as any
    AudioNode.prototype.disconnect = function (this: AudioNode, ...from: any[]) {
      counts.taps.delete(from[0])
      return (disconnect as any).apply(this, from)
    } as any
  })
  return {
    taps: () => page.evaluate(() => (window as any).counts.taps.size as number),
    // A second of music in which React has nothing to do.
    calm: () =>
      expect
        .poll(() =>
          page.evaluate(async () => {
            const { counts } = window as any
            const before = counts.commits
            await new Promise((resolve) => setTimeout(resolve, 1000))
            return counts.commits - before
          }),
        )
        .toBe(0),
  }
}

test("le misure seguono la musica senza passare da React", async ({ page }) => {
  const { calm } = await watch(page)
  const { errors } = await openDesk(page)
  await page.getByRole("button", { name: "Play", exact: true }).click()
  await expect(page.getByRole("button", { name: /^Bass highest peak -\d/ })).toBeVisible()
  await calm()
  await page.getByRole("tab", { name: "Master" }).click()
  await expect(page.getByRole("region", { name: "Loudness" })).toContainText(/-\d+\.\d\s*LUFS/)
  await calm()
  expect(errors).toEqual([])
})

test("lo spettro ascolta solo mentre la musica suona e lo si guarda", async ({ page }) => {
  const { taps } = await watch(page)
  const { errors } = await openDesk(page)
  await page.getByRole("button", { name: "Play", exact: true }).click()
  await expect(page.getByRole("button", { name: /^Bass highest peak -\d/ })).toBeVisible()
  expect(await taps()).toBe(0)
  await page.getByRole("tab", { name: "Master" }).click()
  await expect.poll(taps).toBe(1)
  await page.getByRole("button", { name: "Pause", exact: true }).click()
  await expect.poll(taps).toBe(0)
  await page.getByRole("button", { name: "Play", exact: true }).click()
  await expect.poll(taps).toBe(1)
  await page.getByRole("tab", { name: "Notes" }).click()
  await expect.poll(taps).toBe(0)
  expect(errors).toEqual([])
})

test("un carattere imposta tutte le manopole del master in un solo passo", async ({ page }) => {
  const { errors, saved } = await openDesk(page, "Master")
  const character = (name: string) => page.getByRole("radio", { name, exact: true })
  await expect(character("Natural")).toBeChecked()
  const tops = await page
    .locator(".master-page .knob")
    .evaluateAll((all) => all.map((knob) => Math.round(knob.getBoundingClientRect().top)))
  expect(tops).toHaveLength(9)
  expect(new Set(tops).size, "le manopole stanno su una riga").toBe(1)
  // What is already chosen is not an edit: one step back is the song before.
  for (const name of ["Natural", "Hall", "1/8 dotted"]) await character(name).click()
  await undo(page).click()
  expect((await saved()).song.style).not.toBe("Disco")
  await page.getByRole("button", { name: "Redo", exact: true }).click()

  await character("Warm").click()
  await expect(character("Warm")).toBeChecked()
  const { master } = (await saved()).song
  expect(master?.low).toBeGreaterThan(0.5)
  expect(master?.high).toBeLessThan(0.5)
  await undo(page).click()
  await expect(character("Natural")).toBeChecked()

  // The arrows walk through the choices. A knob makes them somebody's own.
  await character("Natural").focus()
  await page.keyboard.press("ArrowLeft")
  await expect(character("Loud")).toBeFocused()
  await expect(character("Loud")).toBeChecked()
  await page.getByLabel("Master width").focus()
  await page.keyboard.press("Home")
  await expect(page.getByText("Your own")).toBeVisible()
  await expect(
    page.getByRole("radiogroup", { name: "Character" }).getByRole("radio", { checked: true }),
  ).toHaveCount(0)
  const own = (await saved()).song.master!
  expect(own.width).toBe(0)
  expect(own.loudness).toBeGreaterThan(0.4)
  expect(errors).toEqual([])
})

test("la curva del tono si prende con la mano, il riverbero e il ritardo si scelgono per nome", async ({
  page,
}) => {
  const { errors, saved } = await openDesk(page, "Master")
  const air = page.getByLabel("Master air")
  const point = page.locator(".tone-point").last()
  await pull(page, point, -300)
  await expect(air).toHaveAttribute("aria-valuetext", "+6.0")
  await undo(page).click()
  await expect(air).toHaveAttribute("aria-valuetext", "0.0")
  await pull(page, point, 15, { release: false })
  await expect(page.getByText(/^Air · 9\.0 kHz · -\d\.\d dB$/)).toBeVisible()
  await page.mouse.up()
  await expect(air).toHaveAttribute("aria-valuetext", /^-\d/)
  await point.dblclick()
  await expect(air).toHaveAttribute("aria-valuetext", "0.0")

  await page.getByRole("radio", { name: "Plate" }).click()
  await page.getByRole("radio", { name: "1/4", exact: true }).click()
  await page.getByLabel("Repeats of the delay").focus()
  await page.keyboard.press("End")
  await page.getByLabel("Duck under the kick").focus()
  await page.keyboard.press("ArrowLeft")
  await page.keyboard.press("Home")
  const { song } = await saved()
  expect(song).toMatchObject({ space: "Plate", echo: 1, repeats: 1, duck: 0 })
  expect(errors).toEqual([])
})

test("la sonorità misurata è sempre quella della canzone aperta", async ({ page }) => {
  const { errors } = await openDesk(page, "Master")
  const loudness = page.getByRole("region", { name: "Loudness" })
  await expect(loudness).toContainText("Press play to measure the song.")
  await page.getByRole("button", { name: "Play", exact: true }).click()
  await expect(loudness).toContainText(/the level of streaming|Streaming will/)
  // What was heard before a change of the main volume no longer counts.
  await page.getByRole("tab", { name: "Mixer" }).click()
  await fader(page, "Main volume").press("ArrowLeft")
  await page.keyboard.press("Home")
  await page.getByRole("tab", { name: "Master" }).click()
  await expect(loudness).toContainText("Nothing to hear yet.")
  await undo(page).click()
  await expect(loudness).toContainText(/the level of streaming|Streaming will/)
  await page.getByRole("button", { name: "Pause", exact: true }).click()
  await expect(loudness).toContainText(/the level of streaming|Streaming will/)

  await page.getByLabel("Open a project file").setInputFiles({
    name: "Other.composer",
    mimeType: "application/json",
    buffer: Buffer.from(projectText(disco)),
  })
  await expect(loudness).toContainText("Press play to measure the song.")
  expect(errors).toEqual([])
})

test("mentre si registra il banco si guarda e non si tocca", async ({ page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext()
      await context.resume()
      const microphone = context.createMediaStreamDestination()
      const tone = context.createOscillator()
      tone.connect(microphone)
      tone.start()
      return microphone.stream
    }
  })
  // Slow, to have time to try, and silent, to have nothing to take out of the
  // microphone meanwhile.
  const project = { song: { ...disco.song, bpm: 60, volume: 0 } }
  const { errors } = await openDesk(page, "Mixer", project)
  await page.getByRole("tab", { name: "Master" }).click()
  await page.keyboard.press("v")
  await expect(page.getByRole("button", { name: "Discard recording" })).toBeVisible()
  await expect(page.getByRole("radio", { name: "Warm" })).toBeDisabled()
  const air = page.getByLabel("Master air")
  await expect(air).toBeDisabled()
  await pull(page, page.locator(".tone-point").last(), -30, { steps: 2 })
  await expect(air).toHaveAttribute("aria-valuetext", "0.0")

  await page.getByRole("tab", { name: "Mixer" }).click()
  const volume = fader(page, "Bass fader")
  await expect(volume).toBeDisabled()
  const usual = await decibels(volume)
  await pull(page, rail(page, "Bass fader"), 30, { steps: 2 })
  expect(await decibels(volume)).toBe(usual)
  await expect(page.getByRole("button", { name: "Mute Bass channel" })).toBeDisabled()
  await page.getByRole("button", { name: "Discard recording" }).click()
  await expect(volume).toBeEnabled()
  expect(errors).toEqual([])
})

for (const [width, height] of [
  [320, 680],
  [390, 844],
  [852, 393],
])
  test(`in ${width}×${height} si mixa e si rifinisce senza uscire dalla pagina`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    const { errors } = await openStudio(page, { project: disco })
    const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
    const places = page.getByRole("navigation", { name: "Studio" })
    await places.getByRole("button", { name: "Mixer" }).click()
    await expect(fader(page, "Main volume")).toBeAttached()
    await expect(strip(page, "Chords")).toBeInViewport()
    await expect(page.getByRole("region", { name: "Main output" })).toBeInViewport({ ratio: 1 })
    expect(await fits()).toBe(true)
    await page.getByRole("button", { name: "Open the master" }).click()
    await page.getByRole("radio", { name: "Bright" }).click()
    // The last knob of the page can be reached.
    await page.getByText("Duck", { exact: true }).scrollIntoViewIfNeeded()
    await expect(page.getByText("Duck", { exact: true })).toBeInViewport()
    expect(await fits()).toBe(true)
    await page.getByRole("button", { name: "Back to the mixer" }).click()
    await expect(strip(page, "Chords")).toBeInViewport()
    expect(errors).toEqual([])
  })
