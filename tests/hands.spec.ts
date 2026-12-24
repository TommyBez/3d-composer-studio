import { test, expect, type Page } from "@playwright/test"
import { arrangeTrack, wholePart } from "../src/music/score.ts"
import { loopBeats, session, setTrack, type Note, type Song } from "../src/music/session.ts"
import { openStudio } from "./page.ts"

// A song at 120 BPM: a beat lasts half a second.
const song: Song = setTrack({ ...session(true), bpm: 120, swing: 0 }, "lead", { enabled: true })

type Key = [code: string, start: number, duration: number]
// Plays keys at the given milliseconds and says when each one was really struck.
const play = (page: Page, keys: Key[]) =>
  page.evaluate(
    (keys) =>
      Promise.all(
        keys.map(async ([code, start, duration]) => {
          const send = (type: string) => {
            const event = new KeyboardEvent(type, { code, bubbles: true, cancelable: true })
            window.dispatchEvent(event)
            return event.timeStamp
          }
          await new Promise((resolve) => setTimeout(resolve, start))
          const down = send("keydown")
          await new Promise((resolve) => setTimeout(resolve, duration))
          return { down, up: send("keyup") }
        }),
      ),
    keys,
  )
const choose = (page: Page, track: string) =>
  page.getByRole("region", { name: "Arrangement" }).getByText(track, { exact: true }).first().click()
const onGrid = ({ at }: Note) => Math.abs(at * 4 - Math.round(at * 4)) < 1e-6

test("si registra una melodia suonata sui tasti del computer, e un solo annulla la toglie", async ({
  page,
}) => {
  const { errors, saved } = await openStudio(page, { project: { song } })
  await choose(page, "Melody")
  await page.keyboard.press("k")
  const bar = page.getByRole("region", { name: "Play by hand" })
  await expect(bar.getByText("Melody")).toBeVisible()
  const record = bar.getByRole("button", { name: /Record what I play|Stop recording notes/ })
  await record.click()
  await expect(record).toHaveText(/^[1-4]$/)
  await expect(record).toHaveText("Stop", { timeout: 8000 })
  const lowest = +(await bar.locator("[data-pitch]:has(kbd)").first().getAttribute("data-pitch"))!
  const times = await play(page, [
    ["KeyA", 100, 220],
    ["KeyD", 600, 220],
    ["KeyG", 1100, 700],
  ])
  await expect(bar.locator(`[data-pitch="${lowest}"]`)).not.toHaveClass(/down/)
  await page.waitForTimeout(400)
  await record.click()
  await expect(record).toHaveText("Record")

  const { song: after } = await saved()
  const notes = after.tracks.lead.notes!
  expect(notes.map((n) => n.pitch).sort()).toEqual([lowest, lowest + 4, lowest + 7])
  expect(notes.every(onGrid)).toBe(true)
  const loop = loopBeats(after)
  const at = (step: number) => notes.find((n) => n.pitch === lowest + step)!
  for (const [i, step] of [0, 4, 7].entries()) {
    const beats = (times[i].down - times[0].down) / 500
    const written = (at(step).at - at(0).at + loop) % loop
    expect(Math.abs(written - beats)).toBeLessThan(0.3)
  }
  expect(at(7).length).toBeGreaterThan(at(0).length)

  await page.getByRole("button", { name: "Undo" }).click()
  expect((await saved()).song.tracks.lead.notes).toEqual(song.tracks.lead.notes)
  expect(errors).toEqual([])
})

test("dentro una sezione si riscrivono solo le sue battute, e la musica gira lì finché non la si spegne", async ({
  page,
}) => {
  const { errors, saved } = await openStudio(page, { project: { song } })
  await choose(page, "Melody")
  // Drawn over the second bar, on the edge of the ruler.
  const strip = (await page.locator(".cycle").boundingBox())!
  const bar = strip.width / song.progression.length
  await page.mouse.move(strip.x + 1.2 * bar, strip.y + 6)
  await page.mouse.down()
  await page.mouse.move(strip.x + 1.8 * bar, strip.y + 6, { steps: 3 })
  await page.mouse.up()
  const repeat = page.getByRole("button", { name: /^Repeat some bars/ })
  await expect(repeat).toHaveAttribute("aria-pressed", "true")
  const ruler = page.getByRole("slider", { name: "Position" })
  await expect(ruler).toHaveAttribute("aria-valuenow", "2")

  await page.keyboard.press("k")
  const bench = page.getByRole("region", { name: "Play by hand" })
  const lowest = +(await bench.locator("[data-pitch]:has(kbd)").first().getAttribute("data-pitch"))!
  const record = bench.getByRole("button", { name: /Record what I play|Stop recording notes/ })
  await record.click()
  await expect(record).toHaveText("Stop", { timeout: 8000 })
  await play(page, [
    ["KeyA", 100, 220],
    ["KeyD", 1100, 220],
  ])
  // More than a lap later it is still there.
  await page.waitForTimeout(1500)
  await expect(ruler).toHaveAttribute("aria-valuenow", "2")
  await record.click()
  await expect(record).toHaveText("Record")
  const outside = ({ at }: Note) => at < 3.955 || at >= 7.955
  const notes = (await saved()).song.tracks.lead.notes!
  expect(notes.filter((n) => !outside(n)).map((n) => n.pitch)).toEqual([lowest, lowest + 4])
  const places = (notes: Note[]) => notes.filter(outside).map(({ at, pitch }) => [at, pitch])
  expect(places(notes)).toEqual(places(wholePart(song, "lead")))

  await repeat.click()
  await expect(repeat).toHaveAttribute("aria-pressed", "false")
  await expect(ruler).toHaveAttribute("aria-valuenow", "3", { timeout: 4000 })
  expect(errors).toEqual([])
})

test("mentre si registra si vede ogni nota suonata, e alla fine tutta la ripresa o il suo mezzo", async ({
  page,
}) => {
  const { errors } = await openStudio(page, { project: { song } })
  await choose(page, "Melody")
  await page.keyboard.press("k")
  await page.keyboard.press("z")
  const bar = page.getByRole("region", { name: "Play by hand" })
  const record = bar.getByRole("button", { name: /Record what I play|Stop recording notes/ })
  const low = +(await bar.locator("[data-pitch]:has(kbd)").first().getAttribute("data-pitch"))!
  // Which of these notes have their whole row between the ruler and the velocities.
  const seen = (...steps: number[]) =>
    page.getByRole("application", { name: "Melody notes" }).evaluate(
      (roll, pitches) => {
        const row = parseFloat(getComputedStyle(roll).getPropertyValue("--row"))
        const height = document.querySelector<HTMLElement>(".notes-over")!.offsetHeight
        const top = (pitch: number) => (119 - pitch) * row - roll.scrollTop
        return pitches.map((pitch) => top(pitch) >= 0 && top(pitch) + row <= height)
      },
      steps.map((step) => low + step),
    )
  expect(await seen(0)).toEqual([false])
  await record.click()
  await expect(record).toHaveText("Stop", { timeout: 8000 })
  await play(page, [["KeyA", 0, 150]])
  await expect.poll(() => seen(0)).toEqual([true])
  await play(page, [["KeyK", 0, 150]])
  await expect.poll(() => seen(0, 12)).toEqual([true, true])
  await page.keyboard.press("x")
  await play(page, [["KeyK", 0, 150]])
  await expect.poll(() => seen(0, 24)).toEqual([false, true])
  await record.click()
  await expect.poll(() => seen(0, 6, 12, 18, 24)).toEqual([false, true, true, true, false])
  expect(errors).toEqual([])
})

test("il pulsante rosso registra quello che si suona, e apre i tasti se sono chiusi", async ({ page }) => {
  const { errors, saved } = await openStudio(page, { project: { song } })
  await choose(page, "Melody")
  const transport = page.getByRole("group", { name: "Transport" })
  const bar = page.getByRole("region", { name: "Play by hand" })
  const stop = bar.getByRole("button", { name: "Stop recording notes" })
  await transport.getByRole("button", { name: "Record" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Play Melody on the keys" }).click()
  await expect(stop).toHaveText("Stop", { timeout: 8000 })
  await play(page, [["KeyA", 100, 200]])
  await transport.getByRole("button", { name: "Stop recording" }).click()
  await expect(stop).toBeHidden()
  expect((await saved()).song.tracks.lead.notes).toHaveLength(1)
  // Now that the keys are open it asks nothing.
  await transport.getByRole("button", { name: "Record" }).click()
  await expect(stop).toBeVisible()
  await expect(page.getByRole("dialog")).toBeHidden()
  expect(errors).toEqual([])
})

test("una tastiera MIDI aggiunge colpi alla batteria senza toccare quelli che c'erano", async ({ page }) => {
  await page.addInitScript(() => {
    const input = { id: "1", name: "Mini 25", state: "connected", onmidimessage: undefined as any }
    const access = { inputs: new Map([["1", input]]), onstatechange: undefined }
    navigator.requestMIDIAccess = async () => access as unknown as MIDIAccess
    Object.assign(window, {
      midi: (...data: number[]) =>
        input.onmidimessage?.({ data: new Uint8Array(data), timeStamp: performance.now() }),
    })
  })
  const midi = (...data: number[]) =>
    page.evaluate((data) => (window as unknown as { midi: (...data: number[]) => void }).midi(...data), data)
  const { errors, saved } = await openStudio(page, { project: { song } })
  await choose(page, "Drums")
  await page.getByRole("button", { name: "Play by hand" }).click()
  const bar = page.getByRole("region", { name: "Play by hand" })
  await expect(bar.getByRole("button", { name: "Kick" })).toBeVisible()
  await bar.getByRole("button", { name: "Connect a MIDI keyboard" }).click()
  await expect(bar.getByRole("button", { name: "Playing from Mini 25" })).toBeVisible()
  await midi(0x99, 57, 100)
  await expect(bar.getByRole("button", { name: "Crash" })).toHaveClass(/down/)
  await midi(0x89, 57, 0)
  await expect(bar.getByRole("button", { name: "Crash" })).not.toHaveClass(/down/)

  await bar.getByRole("radio", { name: "Add to the part" }).click()
  await bar.getByRole("combobox", { name: "Timing of recorded notes" }).selectOption("As played")
  await bar.getByRole("button", { name: "Record what I play" }).click()
  await expect(bar.getByRole("button", { name: "Stop recording notes" })).toHaveText("Stop", {
    timeout: 8000,
  })
  await midi(0x99, 56, 127)
  await page.waitForTimeout(80)
  await midi(0x89, 56, 0)
  await page.waitForTimeout(300)
  await page.getByRole("button", { name: "Pause", exact: true }).click()
  // Stopping the song ends the recording too.
  await expect(bar.getByRole("button", { name: "Record what I play" })).toBeVisible()

  const before = arrangeTrack(song, "drums")
  const drums = (await saved()).song.tracks.drums.notes!
  expect(drums).toHaveLength(before.length + 1)
  const [cowbell] = drums.filter((n) => n.pitch === 56)
  expect(cowbell.velocity).toBe(1)

  // The pedal holds the notes of a piano after the keys are let go.
  await choose(page, "Piano")
  const c4 = bar.locator('[data-pitch="60"]')
  await midi(0xb0, 64, 127)
  await midi(0x90, 60, 90)
  await midi(0x80, 60, 0)
  await expect(c4).toHaveClass(/down/)
  await midi(0xb0, 64, 0)
  await expect(c4).not.toHaveClass(/down/)
  expect(errors).toEqual([])
})

test("chi ci ripensa durante il conteggio ritrova tutto com’era", async ({ page }) => {
  const { errors, saved } = await openStudio(page, { project: { song } })
  await choose(page, "Melody")
  await page.keyboard.press("k")
  const bar = page.getByRole("region", { name: "Play by hand" })
  const record = bar.getByRole("button", { name: /Record what I play|Stop recording notes/ })
  for (const giveUp of [() => record.click(), () => page.keyboard.press("Escape")]) {
    await record.click()
    await expect(record).toHaveText(/^[1-4]$/)
    // A note tried before the first bar is not part of the take.
    await play(page, [["KeyA", 0, 100]])
    await giveUp()
    await page.waitForTimeout(2300)
    await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeHidden()
  }
  await expect(bar).toBeHidden()
  expect((await saved()).song).toEqual(song)
  expect(errors).toEqual([])
})

test("una registrazione resta sulla sua traccia, qualunque cosa accada intorno", async ({ page }) => {
  const quiet = setTrack(song, "piano", { enabled: false })
  const { errors, saved } = await openStudio(page, { project: { song: quiet } })
  const notesOf = async (id: "lead" | "arp" | "piano") => (await saved()).song.tracks[id].notes
  const selected = page.locator(".track.selected")
  await choose(page, "Melody")
  await page.keyboard.press("k")
  const bar = page.getByRole("region", { name: "Play by hand" })
  const record = bar.getByRole("button", { name: /Record what I play|Stop recording notes/ })
  const lowest = +(await bar.locator("[data-pitch]:has(kbd)").first().getAttribute("data-pitch"))!
  await page.keyboard.press(" ")
  // The song is already playing: there is nothing to count.
  await record.click()
  await expect(record).toHaveText("Stop")
  await play(page, [["KeyA", 0, 200]])
  await page.getByRole("button", { name: "Mute Arpeggio" }).click()
  await choose(page, "Bass")
  await expect(bar.getByText("Melody")).toBeVisible()
  await play(page, [["KeyD", 0, 200]])
  // A key still down when the song is stopped counts as well.
  await page.keyboard.down("g")
  await page.waitForTimeout(300)
  await page.keyboard.press(" ")
  await expect(record).toHaveText("Record")
  await page.keyboard.up("g")
  const { song: after } = await saved()
  expect(after.tracks.lead.notes!.map((n) => n.pitch).sort()).toEqual([lowest, lowest + 4, lowest + 7])
  expect(after.tracks.bass).toEqual(song.tracks.bass)
  expect(after.tracks.arp.enabled).toBe(false)
  await expect(selected).toHaveAttribute("aria-label", /Bass/)

  // Undone halfway, a take that replaces the part starts it over again.
  await choose(page, "Melody")
  await page.keyboard.press(" ")
  await record.click()
  await play(page, [["KeyA", 0, 150]])
  await expect.poll(async () => (await notesOf("lead"))!.length).toBe(1)
  await page.keyboard.press("ControlOrMeta+z")
  await expect.poll(async () => (await notesOf("lead"))!.length).toBe(3)
  await play(page, [["KeyD", 0, 150]])
  await expect.poll(async () => (await notesOf("lead"))!.map((n) => n.pitch)).toEqual([lowest + 4])
  await record.click()

  // Added to a track that was off, there is only what has been played: nobody has
  // heard the rest. A rhythm that somebody has written stays under it.
  await bar.getByRole("radio", { name: "Add to the part" }).click()
  for (const [id, name] of [
    ["arp", "Arpeggio"],
    ["piano", "Piano"],
  ] as const) {
    await choose(page, name)
    await record.click()
    await play(page, [["KeyA", 0, 150]])
    const count = async () => (await notesOf(id))?.length ?? 0
    if (id === "arp") await expect.poll(count).toBe(1)
    else await expect.poll(count).toBeGreaterThan(wholePart(song, "piano").length)
    await record.click()
    expect((await saved()).song.tracks[id].enabled).toBe(true)
  }
  expect(errors).toEqual([])
})

test("con i tasti aperti le lettere sono note, ma si può ancora scrivere", async ({ page }) => {
  const { errors, saved } = await openStudio(page, { project: { song } })
  await choose(page, "Piano")
  await page.keyboard.press("k")
  const bar = page.getByRole("region", { name: "Play by hand" })
  // H records the voice and F fills the screen, when nobody is playing.
  await page.keyboard.down("h")
  await expect(bar.locator(".down kbd")).toHaveText("H")
  await page.keyboard.up("h")
  await expect(bar.locator(".down")).toHaveCount(0)
  const first = bar.locator("[data-pitch]:has(kbd)").first()
  const pitch = +(await first.getAttribute("data-pitch"))!
  await page.keyboard.press("x")
  await expect(first).toHaveAttribute("data-pitch", String(pitch + 12))
  await page.keyboard.press("z")
  // The part has not changed: trying notes writes nothing.
  expect((await saved()).song.tracks.piano.notes).toBeUndefined()

  const request = page.getByRole("textbox", { name: "Music request" })
  await request.fill("")
  await request.pressSequentially("add a flute")
  await expect(request).toHaveValue("add a flute")
  await expect(bar.locator(".down")).toHaveCount(0)
  await request.press("Escape")
  await page.keyboard.press("Escape")
  await expect(bar).toBeHidden()
  expect(errors).toEqual([])
})

test.describe("sul telefono", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  test("i tasti si suonano con le dita e stanno nello schermo", async ({ page }) => {
    const { errors } = await openStudio(page, { project: { song } })
    await page.getByRole("button", { name: "Play by hand" }).tap()
    const bar = page.getByRole("region", { name: "Play by hand" })
    const keys = bar.locator("[data-pitch]")
    await expect(keys.first()).toBeVisible()
    const { x, y, height } = (await keys.first().boundingBox())!
    // Two fingers together, then one slides onto the next key.
    const client = await page.context().newCDPSession(page)
    const point = (dx: number, id: number) => ({ x: x + dx, y: y + height - 12, id })
    const touch = (type: string, ...touchPoints: { x: number; y: number; id: number }[]) =>
      client.send("Input.dispatchTouchEvent", { type: type as "touchStart", touchPoints })
    await touch("touchStart", point(12, 1), point(12 + 80, 2))
    await expect(bar.locator(".down")).toHaveCount(2)
    await touch("touchMove", point(12 + 40, 1), point(12 + 80, 2))
    await expect(keys.first()).not.toHaveClass(/down/)
    await expect(bar.locator(".down")).toHaveCount(2)
    await touch("touchEnd")
    await expect(bar.locator(".down")).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
    expect(errors).toEqual([])
  })
})
