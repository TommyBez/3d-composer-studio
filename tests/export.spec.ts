import { readFile } from "node:fs/promises"
import { crc32, inflateRawSync } from "node:zlib"
import { expect, test, type Page } from "@playwright/test"
import { ALL_FORMATS, BufferSource, Input } from "mediabunny"
import type { Delivery } from "../src/audio/delivery.ts"
import { parseProject } from "../src/music/project.ts"
import { loopBeats, session, type Project } from "../src/music/session.ts"
import { openStudio } from "./page.ts"

const window = (page: Page) => page.getByRole("dialog", { name: "Export", exact: true })
const show = async (page: Page) => {
  await page.getByRole("button", { name: "Export", exact: true }).click()
  await expect(window(page)).toBeVisible()
}
async function openExport(page: Page, project: Project = short()) {
  const studio = await openStudio(page, { project })
  await show(page)
  return studio
}
// Two instruments and a silent one, for a bar and a half of a second each.
function short(): Project {
  const song = session()
  const note = (pitch: number, at: number) => ({ pitch, at, length: 0.75, velocity: 0.8 })
  const { lead, bass, piano } = song.tracks
  return {
    name: "Night/two",
    song: {
      ...song,
      bpm: 160,
      progression: ["Am"],
      tracks: {
        ...song.tracks,
        lead: { ...lead, enabled: true, notes: [note(69, 0), note(72, 1), note(76, 2), note(81, 3)] },
        bass: { ...bass, enabled: true, notes: [note(33, 0), note(40, 2)] },
        piano: { ...piano, enabled: false, notes: [note(60, 0)] },
      },
    },
  }
}
const seconds = ({ song }: Project) => (loopBeats(song) * 60) / song.bpm

// Without WebGL the stage is drawn quickly, even where there is no graphics card.
const flat = (page: Page) =>
  page.addInitScript(() => {
    const { getContext } = HTMLCanvasElement.prototype
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...asked: [string]) {
      return asked[0] === "webgl2" ? null : getContext.apply(this, asked)
    } as typeof getContext
  })

async function exported(page: Page, button: string) {
  const file = page.waitForEvent("download")
  await window(page).getByRole("button", { name: button }).click()
  const download = await file
  return { name: download.suggestedFilename(), data: await readFile(await download.path()) }
}

// Reads what a program that opens the file would read.
function wave(file: Buffer) {
  expect(file.toString("latin1", 0, 4) + file.toString("latin1", 8, 12)).toBe("RIFFWAVE")
  expect(file.readUInt32LE(4)).toBe(file.length - 8)
  const chunks: Record<string, Buffer> = {}
  for (let at = 12; at + 8 <= file.length;) {
    const size = file.readUInt32LE(at + 4)
    chunks[file.toString("latin1", at, at + 4)] = file.subarray(at + 8, at + 8 + size)
    at += 8 + size + (size % 2)
  }
  const { "fmt ": format, data } = chunks
  const [channels, depth] = [format.readUInt16LE(2), format.readUInt16LE(14)]
  // The extensible header says further on which numbers it holds.
  const kind = format.readUInt16LE(0) === 0xfffe ? format.readUInt16LE(24) : format.readUInt16LE(0)
  const bytes = depth / 8
  const read = (at: number) =>
    kind === 3 ? data.readFloatLE(at) : data.readIntLE(at, bytes) / 2 ** (depth - 1)
  const frames = data.length / channels / bytes
  let sum = 0
  for (let at = 0; at < data.length; at += bytes) sum += read(at) ** 2
  const level = 10 * Math.log10(sum / frames / channels)
  const rate = format.readUInt32LE(4)
  expect(format.readUInt32LE(8)).toBe(rate * channels * bytes)
  expect(format.readUInt16LE(12)).toBe(channels * bytes)
  return { channels, rate, depth, float: kind === 3, frames, seconds: frames / rate, level }
}
function unzip(file: Buffer) {
  const files = new Map<string, Buffer>()
  const end = file.lastIndexOf("PK\x05\x06", undefined, "latin1")
  let at = file.readUInt32LE(end + 16)
  for (let i = 0; i < file.readUInt16LE(end + 10); i++) {
    expect(file.toString("latin1", at, at + 4)).toBe("PK\x01\x02")
    const [method, sum, size] = [
      file.readUInt16LE(at + 10),
      file.readUInt32LE(at + 16),
      file.readUInt32LE(at + 20),
    ]
    const [name, extra, comment] = [28, 30, 32].map((place) => file.readUInt16LE(at + place))
    const local = file.readUInt32LE(at + 42)
    const start = local + 30 + file.readUInt16LE(local + 26) + file.readUInt16LE(local + 28)
    const packed = file.subarray(start, start + size)
    const data = method ? inflateRawSync(packed) : packed
    expect(crc32(data)).toBe(sum)
    files.set(file.toString("utf8", at + 46, at + 46 + name), data)
    at += 46 + name + extra + comment
  }
  return files
}

test("il mix scritto ha durata, profondità e nome annunciati dalla finestra", async ({ page }) => {
  const project = short()
  const { errors } = await openExport(page, project)
  const panel = window(page)
  await panel.getByRole("radio", { name: "16 bit" }).click()
  await panel.getByRole("button", { name: "Play it once more" }).click()
  await expect(panel.getByLabel("File name")).toHaveValue("Night two - Loop x2, 16 bit")
  await expect(panel.getByText(".wav", { exact: true })).toBeVisible()
  await expect(panel.getByText("0:03.0 · 529 KB")).toBeVisible()
  const { name, data } = await exported(page, "Export mix")
  expect(name).toBe("Night two - Loop x2, 16 bit.wav")
  const file = wave(data)
  expect(file).toMatchObject({ channels: 2, rate: 44100, depth: 16, float: false })
  expect(file.frames).toBe(2 * seconds(project) * 44100)
  expect(file.level).toBeGreaterThan(-60)
  expect(Math.round(data.length / 1000)).toBe(529)
  await expect(panel.getByText("Saved in your downloads")).toBeVisible()

  await panel.getByRole("radio", { name: "24 bit" }).click()
  await panel.getByRole("button", { name: "Play it once less" }).click()
  expect(wave((await exported(page, "Export mix")).data)).toMatchObject({ depth: 24, seconds: 1.5 })
  expect(errors).toEqual([])
})

test("frequenza, virgola mobile, volume di consegna e finale arrivano nel file", async ({ page }) => {
  const project = short()
  const { errors } = await openExport(page, project)
  const panel = window(page)
  await panel.getByRole("radio", { name: "32 bit float" }).click()
  await panel.getByRole("radio", { name: "96 kHz" }).click()
  const loop = wave((await exported(page, "Export mix")).data)
  expect(loop).toMatchObject({ channels: 2, rate: 96000, depth: 32, float: true })
  expect(loop.frames).toBe(seconds(project) * 96000)

  await panel.getByRole("radio", { name: "48 kHz" }).click()
  await panel.getByRole("radio", { name: "Song with an ending" }).click()
  await panel.getByRole("radio", { name: /^Loud/ }).click()
  const loud = wave((await exported(page, "Export mix")).data)
  expect(loud).toMatchObject({ rate: 48000, depth: 32 })
  expect(loud.seconds).toBeGreaterThan(seconds(project) + 0.2)
  expect(loud.seconds).toBeLessThan(seconds(project) + 15)
  await panel.getByRole("radio", { name: /^Broadcast/ }).click()
  const quiet = wave((await exported(page, "Export mix")).data)
  expect(loud.level - quiet.level).toBeGreaterThan(6)
  const measured = panel.getByRole("region", { name: "Analysis" })
  await expect(measured).toHaveAttribute("aria-busy", "false", { timeout: 20000 })
  await expect(measured.getByText(/^-2[23]\.\d$/).first()).toBeVisible()
  expect(errors).toEqual([])
})

test("un MP3 dura come il loop, al campione, e dice titolo, tempo e tonalità", async ({ page }) => {
  const project = short()
  const { errors } = await openExport(page, project)
  const panel = window(page)
  await panel.getByRole("radio", { name: "96 kHz" }).click()
  await panel.getByRole("radio", { name: "MP3" }).click()
  await expect(panel.getByRole("radio", { name: "48 kHz" })).toBeChecked()
  await expect(panel.getByRole("radio", { name: "96 kHz" })).toHaveCount(0)
  await panel.getByRole("radio", { name: "44.1 kHz" }).click()
  await expect(panel.getByText("0:01.5 · 60 KB")).toBeVisible()
  const { name, data } = await exported(page, "Export mix")
  expect(name).toBe("Night two - Loop.mp3")
  const tags = data.toString("latin1", 0, 400)
  for (const tag of ["TIT2", "Night/two", "TBPM", "TKEY"]) expect(tags).toContain(tag)
  // Players leave out what the encoder adds at both ends.
  const heard = await page.evaluate(async (bytes) => {
    const audio = await new OfflineAudioContext(2, 1, 44100).decodeAudioData(new Uint8Array(bytes).buffer)
    const sum = audio.getChannelData(0).reduce((sum, value) => sum + value ** 2, 0)
    return { frames: audio.length, level: 10 * Math.log10(sum / audio.length) }
  }, Array.from(data))
  expect(heard.frames).toBe(seconds(project) * 44100)
  expect(heard.level).toBeGreaterThan(-60)
  expect(errors).toEqual([])
})

test("gli stem sono un file per ogni traccia che si sente, con il nome dello strumento", async ({ page }) => {
  const project = short()
  const { errors } = await openExport(page, project)
  const panel = window(page)
  await panel.getByRole("radio", { name: /^Stems/ }).click()
  const names = ["01 Bass - Synth bass.wav", "02 Melody - Analog lead.wav"]
  await expect(
    panel.getByText(/2 files in one zip.*1 track that cannot be heard now is left out/),
  ).toBeVisible()
  await expect(panel.getByRole("region", { name: "What will be written" }).getByRole("listitem")).toHaveText(
    names,
  )
  const { name, data } = await exported(page, "Export stems")
  expect(name).toBe("Night two - Stems.zip")
  expect(errors).toEqual([])
  const files = unzip(data)
  expect([...files.keys()]).toEqual(names)
  const stems = [...files.values()].map(wave)
  for (const stem of stems) {
    expect(stem).toMatchObject({ channels: 2, rate: 44100, depth: 24, seconds: seconds(project) })
    expect(stem.level).toBeGreaterThan(-66)
  }
  expect(files.get(names[0])!.equals(files.get(names[1])!)).toBe(false)
})

test("il MIDI ha tempo e note, il progetto si riapre uguale, e nessuno dei due aspetta l'audio", async ({
  page,
}) => {
  await renderer(page)
  const { errors, saved } = await openExport(page)
  const panel = window(page)
  await panel.getByRole("radio", { name: /^MIDI/ }).click()
  await expect(panel.getByRole("listitem")).toHaveText(["Bass2 notes", "Melody4 notes"])
  const midi = await exported(page, "Export MIDI")
  expect(midi.name).toBe("Night two.mid")
  expect(midi.data.toString("latin1", 0, 4)).toBe("MThd")
  expect([8, 12].map((at) => midi.data.readUInt16BE(at))).toEqual([1, 480])
  // 160 beats per minute are 375000 microseconds each.
  const tempo = midi.data.indexOf(Buffer.from([0xff, 0x51, 0x03]))
  expect(midi.data.readUIntBE(tempo + 3, 3)).toBe(375000)
  const struck = midi.data.toString("latin1").matchAll(/[\x90-\x9f]([\0-\x7f])[\x01-\x7f]/g)
  expect([...struck].map(([, pitch]) => pitch.charCodeAt(0))).toEqual([33, 40, 69, 72, 76, 81])

  await panel.getByRole("radio", { name: /^Project/ }).click()
  await expect(panel.getByText("1 bar at 160 BPM, with chords and style")).toBeVisible()
  const copy = await exported(page, "Export project")
  expect(copy.name).toBe("Night two.composer")
  const { song, name } = parseProject(copy.data.toString("utf8"))
  expect({ song, name }).toEqual({ song: (await saved()).song, name: short().name })
  expect(errors).toEqual([])
})

// A renderer that answers when the test says so.
type Render = { delivery: Delivery; aborted: boolean }
type Renders = (Render & {
  progress: (part: number) => void
  finish: (loudness: number) => void
  reject: (error: Error) => void
})[]
const renderer = (page: Page) =>
  page.route(/\/src\/audio\/bounce\.ts(?!\?real)/, (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `
        export * from "/src/audio/bounce.ts?real"
        const renders = (globalThis.renders = [])
        export const renderMix = (_, delivery, { signal, progress }) =>
          new Promise((resolve, reject) => {
            const render = { delivery, aborted: false, progress, reject }
            render.finish = (integrated) => {
              const audio = new AudioBuffer({ numberOfChannels: 2, length: delivery.rate, sampleRate: delivery.rate })
              audio.getChannelData(0).fill(0.5)
              const report = { integrated, short: integrated + 1, momentary: integrated + 2, range: 3.2, truePeak: -1 }
              resolve({ audio, report })
            }
            signal.addEventListener("abort", () => {
              render.aborted = true
              reject(signal.reason)
            })
            renders.push(render)
          })`,
    }),
  )
const renders = (page: Page) =>
  page.evaluate(() =>
    (globalThis as unknown as { renders: Renders }).renders.map(({ delivery, aborted }) => ({
      delivery,
      aborted,
    })),
  )
const answer = (page: Page, at: number, how: "progress" | "finish", value: number) =>
  page.evaluate(
    ([at, how, value]) => (globalThis as unknown as { renders: Renders }).renders[at][how](value),
    [at, how, value] as const,
  )
const fail = (page: Page, at: number) =>
  page.evaluate(
    (at) =>
      (globalThis as unknown as { renders: Renders }).renders[at].reject(
        new Error("The synthesizer stopped."),
      ),
    at,
  )

test("l'analisi parte da sola, non fa aspettare chi esporta e si ferma con la finestra", async ({ page }) => {
  await renderer(page)
  const { errors } = await openExport(page)
  const panel = window(page)
  const analysis = panel.getByRole("region", { name: "Analysis" })
  await expect(analysis).toHaveAttribute("aria-busy", "true")
  await answer(page, 0, "progress", 0.42)
  await expect(analysis.getByRole("status")).toHaveText("Listening to the whole mix · 42%")
  // The depth is not heard: there is nothing to measure again.
  await panel.getByRole("radio", { name: "16 bit" }).click()
  const file = page.waitForEvent("download")
  await panel.getByRole("button", { name: "Export mix" }).click()
  await expect.poll(async () => (await renders(page)).length).toBe(2)
  await answer(page, 1, "finish", -14)
  expect(wave(await readFile(await (await file).path()))).toMatchObject({ depth: 16, seconds: 1 })
  expect((await renders(page))[0].aborted).toBe(false)

  await panel.getByRole("radio", { name: /^Streaming/ }).click()
  await expect.poll(async () => (await renders(page)).length).toBe(3)
  expect((await renders(page)).map(({ aborted, delivery }) => [aborted, delivery.target])).toEqual([
    [true, "mix"],
    [false, "mix"],
    [false, "streaming"],
  ])
  await answer(page, 2, "finish", -14)
  await expect(analysis).toHaveAttribute("aria-busy", "false")
  await expect(analysis.getByText("Ready for streaming services")).toBeVisible()
  await expect(analysis.getByRole("img", { name: /^Waveform of the file, 0:01\.0 long/ })).toBeVisible()

  // The file is heard by itself, and the space bar stops it instead of starting
  // the song over it.
  await analysis.getByRole("button", { name: "Listen" }).click()
  await expect(analysis.getByRole("button", { name: "Stop" })).toBeVisible()
  await page.keyboard.press("Space")
  await expect(analysis.getByRole("button", { name: "Listen" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Pause", includeHidden: true })).toHaveCount(0)

  // The last measure stays in view until the next one, without a judgement that
  // was not meant for it.
  await panel.getByRole("radio", { name: /^Loud/ }).click()
  await expect(analysis.getByRole("status")).toHaveText("Updating…")
  await expect(analysis.getByText("-14.0")).toBeVisible()
  await expect(analysis.getByText("Ready for streaming services")).toBeHidden()
  await expect.poll(async () => (await renders(page)).length).toBe(4)
  await page.keyboard.press("Escape")
  await expect(panel).toBeHidden()
  await expect.poll(async () => (await renders(page))[3].aborted).toBe(true)
  expect(errors).toEqual([])
})

test("un guasto si legge nella finestra, dove si può riprovare", async ({ page }) => {
  await renderer(page)
  const { errors } = await openExport(page)
  const panel = window(page)
  await expect.poll(async () => (await renders(page)).length).toBe(1)
  await fail(page, 0)
  await expect(panel.getByRole("region", { name: "Analysis" }).getByRole("status")).toHaveText(
    "The synthesizer stopped.",
  )
  await panel.getByRole("button", { name: "Export mix" }).click()
  await expect.poll(async () => (await renders(page)).length).toBe(2)
  await expect(panel.getByRole("progressbar", { name: "Writing the mix" })).toBeVisible()
  await fail(page, 1)
  await expect(panel.getByRole("status").filter({ hasText: "The synthesizer stopped." })).toHaveCount(2)
  await panel.getByRole("button", { name: "Export mix" }).click()
  await expect.poll(async () => (await renders(page)).length).toBe(3)
  await answer(page, 2, "finish", -14)
  await expect(panel.getByText("Saved in your downloads")).toBeVisible()
  await panel.getByRole("button", { name: "Try again" }).click()
  await expect.poll(async () => (await renders(page)).length).toBe(4)
  await answer(page, 3, "finish", -12.3)
  await expect(panel.getByRole("region", { name: "Analysis" }).getByText("-12.3")).toBeVisible()
  expect(errors).toEqual([])
})

test("un video esce intero, con la forma e la durata annunciate e il suono a 48 kHz", async ({ page }) => {
  test.slow()
  await flat(page)
  const { errors } = await openExport(page)
  const panel = window(page)
  await panel.getByRole("radio", { name: /^Video/ }).click()
  await panel.getByRole("radio", { name: /^Square/ }).click()
  await expect(panel.getByText(/^1080 × 1080 · 0:01\.5 · about/)).toBeVisible()
  // Closed and opened again, the window still knows what is being written.
  const saving = page.waitForEvent("download")
  await panel.getByRole("button", { name: "Export video" }).click()
  await page.keyboard.press("Escape")
  await expect(panel).toHaveCount(0)
  await show(page)
  await expect(panel.getByRole("progressbar", { name: "Writing the video" })).toBeVisible()
  const download = await saving
  const data = await readFile(await download.path())
  expect(download.suggestedFilename()).toMatch(/^Night two - Video 1x1\.(mp4|webm)$/)
  const file = new Input({ formats: ALL_FORMATS, source: new BufferSource(data) })
  const [picture, sound] = [await file.getPrimaryVideoTrack(), await file.getPrimaryAudioTrack()]
  expect([picture?.displayWidth, picture?.displayHeight]).toEqual([1080, 1080])
  expect([sound?.sampleRate, sound?.numberOfChannels]).toEqual([48000, 2])
  expect(await file.computeDuration()).toBeCloseTo(seconds(short()), 2)
  await expect(panel.getByText("Saved in your downloads")).toBeVisible()
  expect(errors).toEqual([])
})

test("senza H.264 il video esce in WebM, lungo quanto il loop e con l'attacco al suo posto", async ({
  page,
}) => {
  test.slow()
  await flat(page)
  await page.addInitScript(() => {
    const supported = VideoEncoder.isConfigSupported.bind(VideoEncoder)
    VideoEncoder.isConfigSupported = (config) =>
      config.codec.startsWith("avc") ? Promise.resolve({ supported: false, config }) : supported(config)
  })
  // A kick on the first beat: it says where the music begins.
  const project = short()
  const { drums } = project.song.tracks
  const kick = { pitch: 36, at: 0, length: 0.25, velocity: 1 }
  project.song.tracks.drums = { ...drums, enabled: true, notes: [kick] }
  const { errors } = await openExport(page, project)
  await window(page)
    .getByRole("radio", { name: /^Video/ })
    .click()
  const { name, data } = await exported(page, "Export video")
  expect(name).toBe("Night two - Video 16x9.webm")
  const file = new Input({ formats: ALL_FORMATS, source: new BufferSource(data) })
  const [picture, sound] = [await file.getPrimaryVideoTrack(), await file.getPrimaryAudioTrack()]
  expect([await picture!.getCodec(), await sound!.getCodec()]).toEqual(["vp9", "opus"])
  // The picture, the sound and the length that players show.
  const lengths = [picture!.computeDuration(), sound!.computeDuration(), file.getDurationFromMetadata()]
  for (const length of await Promise.all(lengths)) expect(length).toBeCloseTo(seconds(project), 3)
  const heard = await page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
    const pcm = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(bytes.buffer)
    const onset = pcm.getChannelData(0).findIndex((sample) => Math.abs(sample) > 0.05)
    return { seconds: pcm.duration, onset: onset / pcm.sampleRate }
  }, data.toString("base64"))
  expect(heard.seconds).toBeCloseTo(seconds(project), 3)
  expect(heard.onset).toBeGreaterThanOrEqual(0)
  expect(heard.onset).toBeLessThan(0.012)
  expect(errors).toEqual([])
})

test("il video continua a finestra chiusa, non ferma il MIDI e annullato non lascia file né errori", async ({
  page,
}) => {
  await renderer(page)
  const { errors } = await openExport(page)
  const files: string[] = []
  page.on("download", (file) => files.push(file.suggestedFilename()))
  const panel = window(page)
  await panel.getByRole("radio", { name: /^Video/ }).click()
  await panel.getByRole("radio", { name: /^Vertical/ }).click()
  await expect(panel.getByText(/^1080 × 1920 · 0:01\.5 · about/)).toBeVisible()
  await expect.poll(async () => (await renders(page)).at(-1)?.delivery.rate).toBe(48000)
  const before = (await renders(page)).length
  await panel.getByRole("button", { name: "Export video" }).click()
  await expect.poll(async () => (await renders(page)).length).toBe(before + 1)
  await answer(page, before, "progress", 0.5)
  const progress = panel.getByRole("progressbar", { name: "Writing the video" })
  await expect(progress).toHaveAttribute("aria-valuenow", "5")
  await page.keyboard.press("Escape")
  await expect(page.getByText("Exporting the video")).toContainText("5%")
  await show(page)
  await expect(progress).toContainText("You can close this window")
  // Notes are ready at once, whatever else is being written.
  await panel.getByRole("radio", { name: /^MIDI/ }).click()
  await expect(panel.getByText(/KB|B · Still writing the video$/)).toBeVisible()
  expect((await exported(page, "Export MIDI")).name).toBe("Night two.mid")
  await expect(panel.getByText("Saved in your downloads · Still writing the video")).toBeVisible()
  await panel.getByRole("radio", { name: /^Video/ }).click()
  await expect(progress).toBeVisible()
  // For a moment it does not answer, in case of a double click on the other.
  await page.waitForTimeout(400)
  await panel.getByRole("button", { name: "Cancel" }).click()
  await expect(panel.getByRole("button", { name: "Export video" })).toBeEnabled()
  expect((await renders(page))[before].aborted).toBe(true)
  await expect(page.getByRole("alert")).toHaveCount(0)
  expect(files).toEqual(["Night two.mid"])
  expect(errors).toEqual([])
})

test("il nome del file dice di quale versione si tratta, finché qualcuno non ne scrive un altro", async ({
  page,
}) => {
  await renderer(page)
  const { errors } = await openExport(page)
  const panel = window(page)
  const name = panel.getByLabel("File name")
  await panel.getByRole("radio", { name: /^Loud/ }).click()
  await expect(name).toHaveValue("Night two - Loud -9 LUFS")
  await panel.getByRole("radio", { name: "Song with an ending" }).click()
  await expect(name).toHaveValue("Night two - Loud -9 LUFS, with ending")
  await name.fill("Per Anna")
  await panel.getByRole("radio", { name: /^Project/ }).click()
  await expect(name).toHaveValue("Per Anna")
  expect((await exported(page, "Export project")).name).toBe("Per Anna.composer")
  // Left empty it says the version again, and Escape does not close the window.
  await name.fill("")
  await name.press("Escape")
  await expect(name).toHaveValue("Night two")
  await expect(panel).toBeVisible()
  expect(errors).toEqual([])
})

test("le scelte restano in questo browser, e si fanno anche con la tastiera", async ({ page }) => {
  await renderer(page)
  const { errors } = await openExport(page)
  const panel = window(page)
  // The space bar plays the song while nothing is chosen.
  await page.keyboard.press("Space")
  await expect(page.getByRole("button", { name: "Pause", includeHidden: true })).toHaveCount(1)
  await page.keyboard.press("Space")
  await panel.getByRole("radio", { name: /^Mix/ }).focus()
  await page.keyboard.press("ArrowRight")
  await expect(panel.getByRole("radio", { name: /^Stems/ })).toBeFocused()
  await panel.getByRole("radio", { name: "32 bit float" }).click()
  await panel.getByRole("radio", { name: "88.2 kHz" }).click()
  await panel.getByRole("radio", { name: "Song with an ending" }).click()
  const times = panel.getByLabel("Times")
  await times.fill("7")
  await times.press("Enter")
  await page.keyboard.press("Escape")
  await page.reload()
  await page.getByRole("button", { name: "Export", exact: true }).click()
  for (const name of [/^Stems/, "32 bit float", "88.2 kHz", "Song with an ending"])
    await expect(panel.getByRole("radio", { name })).toBeChecked()
  await expect(times).toHaveValue("7")
  await expect(panel.getByText(/^0:10\.5 and the last notes · about/)).toBeVisible()
  expect(errors).toEqual([])
})

test("quando non c'è nulla da sentire la finestra dice perché e il progetto si salva comunque", async ({
  page,
}) => {
  await renderer(page)
  const silent = short()
  for (const id of ["lead", "bass"] as const) silent.song.tracks[id].enabled = false
  const { errors } = await openExport(page, silent)
  const panel = window(page)
  const reason = "No track can be heard. Turn one on to export the song."
  for (const [kind, button] of [
    [/^Mix/, "Export mix"],
    [/^Stems/, "Export stems"],
    [/^Video/, "Export video"],
    [/^MIDI/, "Export MIDI"],
  ] as const) {
    await panel.getByRole("radio", { name: kind }).click()
    await expect(panel.getByText(reason)).toBeVisible()
    await expect(panel.getByRole("button", { name: button })).toBeDisabled()
  }
  expect(await renders(page)).toEqual([])
  await panel.getByRole("radio", { name: /^Project/ }).click()
  expect((await exported(page, "Export project")).name).toBe("Night two.composer")
  expect(errors).toEqual([])
})

test("la finestra resta nello schermo a ogni misura e con ogni file", async ({ page }) => {
  await renderer(page)
  const long = short()
  long.name = "A name that nobody would give to a song but that somebody will write one day"
  const { errors } = await openExport(page, long)
  const panel = window(page)
  for (const [width, height] of [
    [1280, 720],
    [852, 393],
    [390, 844],
    [320, 680],
  ]) {
    await page.setViewportSize({ width, height })
    for (const kind of [/^Mix/, /^Stems/, /^Video/, /^MIDI/, /^Project/]) {
      await panel.getByRole("radio", { name: kind }).click()
      const wide = await panel.evaluate((dialog) => {
        const { left, right, top, bottom } = dialog.getBoundingClientRect()
        const out = [...dialog.querySelectorAll("*")].filter((element) => {
          const box = element.getBoundingClientRect()
          return box.width > 1 && (box.right > right + 0.5 || box.left < left - 0.5)
        })
        return {
          inside: left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight,
          out: out.length,
        }
      })
      expect(wide, width + " " + kind).toEqual({ inside: true, out: 0 })
    }
  }
  expect(errors).toEqual([])
})
