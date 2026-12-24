import { test, expect, type Page } from "@playwright/test"
import { session } from "../src/music/session.ts"
import { Pace } from "../src/scene/pace.ts"
import { openStudio } from "./page.ts"

test("alla fine del giro la scena torna al primo fotogramma, per giri di lunghezze diverse", async ({
  page,
}) => {
  const { errors } = await openStudio(page)
  const results = await page.evaluate(async () => {
    const { webgl } = await import("/src/scene/webgl.ts")
    const { canvasView } = await import("/src/scene/canvas.ts")
    const { session, loopBeats } = await import("/src/music/session.ts")
    const { score } = await import("/src/music/score.ts")
    const results = []
    for (const mode of ["webgl2", "2d"]) {
      const canvas = document.createElement("canvas")
      const gl =
        mode === "webgl2"
          ? canvas.getContext("webgl2", { alpha: false, antialias: false, preserveDrawingBuffer: true })
          : null
      if (mode === "webgl2" && !gl) throw new Error("WebGL2 non disponibile")
      // Pin the rasteriser for pixel comparison. Consecutive readbacks can
      // switch Chromium from GPU to software between the first and last draw.
      if (!gl) canvas.getContext("2d", { alpha: false, willReadFrequently: true })
      const view = gl ? webgl(canvas, gl) : canvasView(canvas)
      view.resize(480, 270)
      for (const bars of [1, 3, 4, 8]) {
        const song = session(true)
        song.progression = Array.from({ length: bars }, (_, i) => song.progression[i % 4])
        song.tracks.vocal.enabled = true
        const sampleRate = 16000
        const samples = Float32Array.from(
          { length: Math.round((sampleRate * 4 * 60) / song.bpm) },
          (_, i) => 0.3 * Math.sin(i * 0.039) * Math.sin(i * 0.00041),
        )
        const project = { song, take: { beats: 4, samples, sampleRate, bpm: song.bpm } }
        const performance = score(song)
        const draw = (beat: number) => {
          view.draw({ project, performance, beat, power: 1, mic: 0 })
          if (!gl) return canvas.getContext("2d")!.getImageData(0, 0, 480, 270).data
          const rgba = new Uint8Array(480 * 270 * 4)
          gl.readPixels(0, 0, 480, 270, gl.RGBA, gl.UNSIGNED_BYTE, rgba)
          return rgba
        }
        const start = draw(0)
        const different = draw(1.25)
        const end = draw(loopBeats(song))
        let seam = 0
        let motion = 0
        for (let i = 0; i < start.length; i++) {
          seam += Math.abs(start[i] - end[i])
          motion += Math.abs(start[i] - different[i])
        }
        results.push({ mode, bars, seam: seam / start.length, motion: motion / start.length })
      }
      view.dispose()
      gl?.getExtension("WEBGL_lose_context")?.loseContext()
    }
    return results
  })
  expect(errors).toEqual([])
  expect(results).toHaveLength(8)
  for (const sample of results) {
    expect(sample.seam, JSON.stringify(sample)).toBeLessThan(0.02)
    expect(sample.motion, JSON.stringify(sample)).toBeGreaterThan(1)
  }
})

test("un fotogramma non dipende dai precedenti, dal ridimensionamento né da un contesto perso", async ({
  page,
}) => {
  await openStudio(page)
  const result = await page.evaluate(async () => {
    const { webgl } = await import("/src/scene/webgl.ts")
    const { session } = await import("/src/music/session.ts")
    const { score } = await import("/src/music/score.ts")
    const canvas = document.createElement("canvas")
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, preserveDrawingBuffer: true })!
    const view = webgl(canvas, gl)
    const draw = (demo: boolean) => {
      const song = session(demo)
      view.draw({ project: { song }, performance: score(song), beat: 3, power: 1, mic: 0 })
      const rgba = new Uint8Array(canvas.width * canvas.height * 4)
      gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, rgba)
      return rgba
    }
    const distance = (a: Uint8Array, b: Uint8Array) => {
      let sum = a.length === b.length ? 0 : Infinity
      for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i])
      return sum / a.length
    }
    view.resize(480, 270)
    const empty = draw(false)
    const busy = draw(true)
    const afterBusy = distance(empty, draw(false))
    view.resize(300, 400)
    draw(true)
    view.resize(480, 270)
    const afterResize = distance(busy, draw(true))
    const extension = gl.getExtension("WEBGL_lose_context")!
    const event = (name: string) => new Promise((done) => canvas.addEventListener(name, done, { once: true }))
    const lost = event("webglcontextlost")
    extension.loseContext()
    await lost
    draw(true)
    const restored = event("webglcontextrestored")
    setTimeout(() => extension.restoreContext())
    await restored
    const afterLoss = distance(busy, draw(true))
    const error = gl.getError()
    view.dispose()
    return { notes: distance(empty, busy), afterBusy, afterResize, afterLoss, error }
  })
  expect(result.notes).toBeGreaterThan(1)
  expect(result).toMatchObject({ afterBusy: 0, afterResize: 0, error: 0 })
  expect(result.afterLoss).toBeLessThan(0.02)
})

test("trentadue tracce fitte si vedono tutte, anche nel monitor, e i fotogrammi costano poche chiamate", async ({
  page,
}) => {
  test.slow()
  await openStudio(page)
  const result = await page.evaluate(async () => {
    const { webgl } = await import("/src/scene/webgl.ts")
    const { canvasView } = await import("/src/scene/canvas.ts")
    const { session, trackIds, roles, addTrack } = await import("/src/music/session.ts")
    const { hitNames } = await import("/src/music/catalog.ts")
    let song = session(true)
    song.tracks.vocal.enabled = false
    for (let i = 0; trackIds(song).length < 32; i++) {
      const role = roles[i % 7]
      if (role !== "vocal") song = addTrack(song, role).song
    }
    const hits = Object.keys(hitNames).map(Number)
    const music = {} as Record<string, unknown[]>
    for (const id of trackIds(song))
      music[id] = Array.from({ length: id === "vocal" ? 0 : 96 }, (_, i) => ({
        at: Math.floor(i / 3) / 2,
        length: 0.5,
        pitch: /drums|percussion/.test(id) ? hits[i % hits.length] : 48 + ((i * 7) % 36),
        velocity: 0.8,
      }))
    const [width, height] = [312, 175]
    const project = { song }
    const hidden: string[] = []
    const calls = { all: 0, uploads: 0 }
    let error = 0
    for (const mode of ["webgl2", "2d"]) {
      const canvas = document.createElement("canvas")
      const gl =
        mode === "webgl2"
          ? canvas.getContext("webgl2", { alpha: false, antialias: false, preserveDrawingBuffer: true })
          : null
      if (!gl) canvas.getContext("2d", { alpha: false, willReadFrequently: true })
      const view = gl ? webgl(canvas, gl) : canvasView(canvas)
      view.resize(width, height)
      const draw = (performance: any, beat = 3.1) =>
        view.draw({ project, performance, beat, power: 1, mic: 0 })
      const picture = (performance: unknown) => {
        draw(performance)
        if (!gl) return canvas.getContext("2d")!.getImageData(0, 0, width, height).data
        const rgba = new Uint8Array(width * height * 4)
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, rgba)
        return rgba
      }
      const full = picture(music).slice()
      for (const id of trackIds(song)) {
        if (id === "vocal") continue
        const without = picture({ ...music, [id]: [] })
        let changed = 0
        for (let i = 0; i < full.length; i++) if (Math.abs(full[i] - without[i]) > 12) changed++
        if (changed < 40) hidden.push(mode + " " + id)
      }
      if (gl) {
        draw(music)
        error = gl.getError()
        const scope = gl as any
        for (const name in gl) {
          const call = scope[name]
          if (typeof call !== "function") continue
          scope[name] = (...args: unknown[]) => {
            calls.all++
            if (name.startsWith("buffer")) calls.uploads++
            return call.apply(gl, args)
          }
        }
        for (let i = 0; i < 10; i++) draw(music, 3.2 + i / 10)
      }
      view.dispose()
    }
    return { hidden, error, uploads: calls.uploads, calls: calls.all / 10 }
  })
  expect(result).toMatchObject({ hidden: [], error: 0, uploads: 0 })
  expect(result.calls).toBeLessThan(120)
})

// Counts the frames that the scene draws, and what it asks the browser to call
// later: at rest there must be neither.
async function watch(page: Page) {
  await page.addInitScript(() => {
    const scope = window as any
    Object.assign(scope, { frames: 0, asked: 0 })
    const { clear } = WebGL2RenderingContext.prototype
    WebGL2RenderingContext.prototype.clear = function (mask) {
      scope.frames++
      clear.call(this, mask)
    }
    for (const name of ["requestAnimationFrame", "setTimeout", "setInterval"]) {
      const original = scope[name]
      scope[name] = (...args: unknown[]) => {
        if (new Error().stack!.includes("/src/scene/")) scope.asked++
        return original.apply(window, args)
      }
    }
  })
}
const during = (page: Page, ms: number) =>
  page.evaluate(async (ms) => {
    const scope = window as any
    const { frames, asked } = scope
    await new Promise((done) => setTimeout(done, ms))
    return { frames: scope.frames - frames, asked: scope.asked - asked }
  }, ms)
// Software draws the frames here, on a computer that may be busy with the rest.
const patiently = expect.configure({ timeout: 20_000 })
const atRest = (page: Page) => patiently.poll(() => during(page, 300)).toEqual({ frames: 0, asked: 0 })

test("a riposo nello studio non si disegna nulla, e ogni cambiamento sveglia la scena", async ({ page }) => {
  test.slow()
  await watch(page)
  const { errors } = await openStudio(page, { project: { song: session(true) }, scene: true })
  const frames = () => page.evaluate(() => (window as any).frames as number)
  // What happens, then a new picture, then nothing again.
  const wakes = async (change: () => Promise<unknown>) => {
    await atRest(page)
    const before = await frames()
    await change()
    await patiently.poll(frames).toBeGreaterThan(before)
    await atRest(page)
  }
  await wakes(() => page.getByRole("button", { name: "Mute Bass" }).click())
  await wakes(() => page.keyboard.press("ControlOrMeta+z"))
  await wakes(() => page.getByRole("button", { name: "Drums", exact: true }).click())
  await wakes(() => page.getByRole("radio", { name: "Stage" }).click())
  await wakes(() => page.setViewportSize({ width: 1200, height: 700 }))
  await wakes(() => page.emulateMedia({ reducedMotion: "reduce" }))
  await wakes(() => page.emulateMedia({ reducedMotion: "no-preference" }))

  const before = await frames()
  await page.keyboard.press("Space")
  await patiently.poll(frames).toBeGreaterThan(before + 8)
  await page.keyboard.press("Space")
  await atRest(page)
  // A small window has no place for the picture, which then costs nothing.
  await page.getByRole("radio", { name: "Studio" }).click()
  await page.setViewportSize({ width: 900, height: 820 })
  await expect(page.locator("#stage")).toBeHidden()
  await page.keyboard.press("Space")
  await atRest(page)
  await page.keyboard.press("Space")
  expect(errors).toEqual([])
})

test("la scena segue musica e microfono a ogni fotogramma, e non quando nessuno la vede", async ({
  page,
}) => {
  await openStudio(page, { scene: true })
  const result = await page.evaluate(async () => {
    const { startScene } = await import("/src/scene/view.ts")
    const { session } = await import("/src/music/session.ts")
    const { score } = await import("/src/music/score.ts")
    const canvas = document.createElement("canvas")
    canvas.style.cssText = "position:fixed;top:0;width:200px;height:100px"
    document.body.append(canvas)
    let frames = 0
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false })!
    gl.clear = (mask) => {
      frames++
      WebGL2RenderingContext.prototype.clear.call(gl, mask)
    }
    const project = { song: session(true) }
    const state = {
      project,
      performance: score(project.song),
      preview: undefined,
      beat: 0,
      mic: 0,
      playing: false,
      listening: false,
    }
    const nobody = () => {}
    let wake = nobody
    const stop = startScene(
      canvas,
      (scene) => {
        if (state.playing) state.beat = performance.now() / 500
        if (state.listening) state.mic = 0.5 + 0.5 * Math.sin(performance.now() / 100)
        Object.assign(scene, state)
      },
      (listener) => {
        wake = listener
        return () => (wake = nobody)
      },
    )
    const refresh = () => new Promise((done) => requestAnimationFrame(done))
    // The frames drawn over those that the browser showed, once it has settled.
    const share = async (change: () => void, settle = 1500) => {
      change()
      wake()
      await new Promise((done) => setTimeout(done, settle))
      frames = 0
      let shown = 0
      for (const end = performance.now() + 500; performance.now() < end; shown++) await refresh()
      return frames / shown
    }
    const show = (hidden: boolean) => {
      Object.defineProperty(document, "hidden", { value: hidden, configurable: true })
      document.dispatchEvent(new Event("visibilitychange"))
    }
    const shares = {
      rest: await share(() => {}),
      playing: await share(() => (state.playing = true), 200),
      hidden: await share(() => show(true), 100),
      shown: await share(() => show(false), 100),
      collapsed: await share(() => (canvas.style.display = "none"), 100),
      open: await share(() => (canvas.style.display = ""), 100),
      stopped: await share(() => (state.playing = false)),
      listening: await share(() => (state.listening = true), 100),
      silent: await share(() => Object.assign(state, { listening: false, mic: 0 })),
      disposed: await share(() => {
        stop()
        state.playing = true
      }, 100),
    }
    canvas.remove()
    return shares
  })
  for (const name of ["rest", "hidden", "collapsed", "stopped", "silent", "disposed"] as const)
    expect(result[name], name).toBe(0)
  for (const name of ["playing", "shown", "open", "listening"] as const)
    expect(result[name], name).toBeGreaterThan(0.8)
})

test("la risoluzione scende prima dei fotogrammi, risale piano e non oscilla", () => {
  const most = 8_300_000
  // A computer that takes so many milliseconds for its whole screen.
  const run = (size: number, whole: number, script = 0, refresh = 1000 / 60) => {
    const pace = new Pace(most, most)
    let time = 0
    let frames = 0
    let late = 0
    let changes = 0
    while (time < 60_000) {
      const pixels = Math.min(size, pace.budget)
      const delta = Math.max(1, Math.ceil((script + (whole * pixels) / size) / refresh)) * refresh
      time += delta
      frames++
      if (delta > 17) late++
      if (pace.frame(delta, pixels)) changes++
    }
    return { size: Math.min(size, pace.budget) / size, late: late / frames, changes }
  }
  expect(run(most, 8)).toEqual({ size: 1, late: 0, changes: 0 })
  const slow = run(3_700_000, 30)
  expect(slow.late).toBeLessThan(0.05)
  expect(slow.size).toBeGreaterThan(0.4)
  expect(slow.changes).toBeLessThan(12)
  // Fewer pixels do not help a slow screen or a busy processor.
  expect(run(2_000_000, 2, 0, 1000 / 30).size).toBe(1)
  expect(run(2_000_000, 2, 25).size).toBe(1)
  expect(run(2_000_000, 400).size).toBeLessThan(0.2)
})

test("i video hanno la forma scelta e il suono al suo posto, e quello di un brano che finisce si spegne", async ({
  page,
}) => {
  test.slow()
  await openStudio(page)
  const result = await page.evaluate(async () => {
    const { renderVideo } = await import("/src/scene/export.ts")
    const { session } = await import("/src/music/session.ts")
    const song = session(true)
    song.progression = [song.progression[0]]
    // A bar of half a second, so that there are few frames to draw.
    song.bpm = 480
    const context = new OfflineAudioContext(2, 1, 48000)
    const film = async (picture: "landscape" | "vertical" | "square", seconds: number, laps?: number) => {
      const audio = context.createBuffer(2, Math.round(seconds * 48000), 48000)
      const onset = Math.round(0.06 * 48000)
      for (let ear = 0; ear < 2; ear++)
        audio.getChannelData(ear).forEach((_, i, data) => {
          if (i >= onset) data[i] = 0.5 * Math.sin(i * 0.2)
        })
      const progress: number[] = []
      const { signal } = new AbortController()
      const options = { picture, laps, signal, progress: (value: number) => void progress.push(value) }
      const { blob } = await renderVideo({ song }, audio, options)

      const sound = await context.decodeAudioData(await blob.arrayBuffer())
      const video = document.createElement("video")
      video.muted = true
      video.src = URL.createObjectURL(blob)
      await new Promise((done, fail) => {
        video.onloadeddata = done
        video.onerror = fail
      })
      const { videoWidth: width, videoHeight: height } = video
      const canvas = new OffscreenCanvas(width / 4, height / 4)
      const ctx = canvas.getContext("2d", { willReadFrequently: true })!
      // How bright a frame is inside and outside of the ring.
      const light = async (time: number) => {
        const seeked = new Promise((done) => (video.onseeked = done))
        video.currentTime = time
        await seeked
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
        const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
        const ring = Math.min(canvas.width * 0.43, canvas.height * 0.39)
        const sums = { inside: 0, outside: 0 }
        for (let y = 0, i = 0; y < canvas.height; y++)
          for (let x = 0; x < canvas.width; x++, i += 4) {
            const far = Math.hypot(x - canvas.width / 2, y - canvas.height / 2) > ring * 1.1
            sums[far ? "outside" : "inside"] += Math.max(0, data[i + 1] - 16)
          }
        return sums
      }
      return {
        size: [width, height],
        lasts: Math.abs(video.duration - seconds) < 0.002 && Math.abs(sound.duration - seconds) < 0.002,
        onset: sound.getChannelData(0).findIndex((value) => Math.abs(value) > 0.05) / 48000,
        progress,
        light,
      }
    }
    const vertical = await film("vertical", 0.1)
    const landscape = await film("landscape", 0.1)
    // The same bar as a loop, and as a song that ends after it.
    const loop = await film("square", 0.5)
    const ending = await film("square", 0.8, 1)
    return {
      sizes: [vertical, landscape, loop].map(({ size }) => size),
      lasts: [vertical, landscape, loop, ending].map(({ lasts }) => lasts),
      onsets: [vertical, landscape, loop, ending].map(({ onset }) => onset),
      progress: ending.progress,
      loop: await loop.light(0),
      first: await ending.light(0),
      middle: await ending.light(0.3),
      last: await ending.light(0.79),
    }
  })
  expect(result.sizes).toEqual([
    [1080, 1920],
    [1920, 1080],
    [1080, 1080],
  ])
  expect(result.lasts).toEqual([true, true, true, true])
  for (const onset of result.onsets) expect(Math.abs(onset - 0.06)).toBeLessThan(0.002)
  expect(result.progress).toEqual(result.progress.toSorted((a, b) => a - b))
  // A loop comes from its own end. A song starts from nothing and ends in the dark.
  expect(result.loop.outside).toBeGreaterThan(5000)
  expect(result.first.outside).toBeLessThan(result.loop.outside * 0.2)
  expect(result.first.inside).toBeGreaterThan(5000)
  expect(result.middle.outside).toBeGreaterThan(result.first.outside)
  expect(result.last.inside + result.last.outside).toBeLessThan(result.first.inside * 0.05)
})
