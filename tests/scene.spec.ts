import { test, expect } from "@playwright/test"

test("proiezione e coda vocale tornano al fotogramma iniziale per giri di lunghezze diverse", async ({
  page,
}) => {
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text())
  })
  await page.goto("/")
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
      const view = gl ? webgl(canvas, gl, true) : canvasView(canvas)
      view.resize(480, 270, 1)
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
        const music = score(song)
        const draw = (beat: number) => {
          view.draw({
            project,
            performance: music,
            beat,
            time: (beat * 60) / song.bpm,
            pulse: Math.exp(-6.75 * (beat % 1)),
            power: 1,
            mic: 0,
          })
          if (gl) {
            const rgba = new Uint8Array(canvas.width * canvas.height * 4)
            gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, rgba)
            return rgba
          }
          return canvas.getContext("2d")!.getImageData(0, 0, 480, 270).data
        }
        const start = draw(0),
          different = draw(1.25),
          end = draw(loopBeats(song))
        let seam = 0,
          motion = 0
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
  await page.goto("/")
  const result = await page.evaluate(async () => {
    const { webgl } = await import("/src/scene/webgl.ts")
    const { session } = await import("/src/music/session.ts")
    const { score } = await import("/src/music/score.ts")
    const canvas = document.createElement("canvas")
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, preserveDrawingBuffer: true })!
    const view = webgl(canvas, gl)
    const draw = (demo: boolean) => {
      const song = session(demo)
      view.draw({
        project: { song },
        performance: score(song),
        beat: 3,
        time: 1,
        pulse: 0.5,
        power: 1,
        mic: 0,
      })
      const rgba = new Uint8Array(canvas.width * canvas.height * 4)
      gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, rgba)
      return rgba
    }
    const distance = (a: Uint8Array, b: Uint8Array) => {
      let sum = a.length === b.length ? 0 : Infinity
      for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i])
      return sum / a.length
    }
    view.resize(480, 270, 1)
    const empty = draw(false)
    const busy = draw(true)
    const afterBusy = distance(empty, draw(false))
    view.resize(300, 400, 1)
    draw(true)
    view.resize(480, 270, 1)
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
    view.dispose()
    return { notes: distance(empty, busy), afterBusy, afterResize, afterLoss, error: gl.getError() }
  })
  expect(result.notes).toBeGreaterThan(1)
  expect(result).toMatchObject({ afterBusy: 0, afterResize: 0, error: 0 })
  expect(result.afterLoss).toBeLessThan(0.02)
})

test("trentadue tracce fitte si vedono tutte, senza errori e senza rallentare il fotogramma", async ({
  page,
}) => {
  await page.goto("/")
  const result = await page.evaluate(async () => {
    const { webgl } = await import("/src/scene/webgl.ts")
    const { canvasView } = await import("/src/scene/canvas.ts")
    const { drawField } = await import("/src/scene/field.ts")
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
      music[id] = Array.from({ length: id === "vocal" ? 0 : 192 }, (_, i) => ({
        at: Math.floor(i / 3) / 4,
        length: 0.5,
        pitch: /drums|percussion/.test(id) ? hits[i % hits.length] : 48 + ((i * 7) % 36),
        velocity: 0.8,
      }))
    const picture = (mode: "webgl2" | "2d") => {
      const canvas = document.createElement("canvas")
      const gl =
        mode === "webgl2"
          ? canvas.getContext("webgl2", { alpha: false, antialias: false, preserveDrawingBuffer: true })
          : null
      if (!gl) canvas.getContext("2d", { alpha: false, willReadFrequently: true })
      const view = gl ? webgl(canvas, gl) : canvasView(canvas)
      view.resize(960, 540, 1)
      return {
        draw(performance: any) {
          view.draw({ project: { song }, performance, beat: 3.1, time: 1, pulse: 0, power: 1, mic: 0 })
          if (!gl) return canvas.getContext("2d")!.getImageData(0, 0, 960, 540).data
          const rgba = new Uint8Array(960 * 540 * 4)
          gl.readPixels(0, 0, 960, 540, gl.RGBA, gl.UNSIGNED_BYTE, rgba)
          return rgba
        },
        error: () => gl?.getError() ?? 0,
        dispose: view.dispose,
      }
    }
    const hidden: string[] = []
    let error = 0
    for (const mode of ["webgl2", "2d"] as const) {
      const view = picture(mode)
      const full = view.draw(music).slice()
      for (const id of trackIds(song)) {
        if (id === "vocal") continue
        const without = view.draw({ ...music, [id]: [] })
        let changed = 0
        for (let i = 0; i < full.length; i += 4) if (Math.abs(full[i] - without[i]) > 12) changed++
        if (changed < 40) hidden.push(mode + " " + id)
      }
      error ||= view.error()
      view.dispose()
    }
    const times = Array.from({ length: 120 }, (_, i) => {
      const start = performance.now()
      drawField({ song }, music as any, i / 8, 1.6, () => {})
      return performance.now() - start
    })
    return { hidden, error, median: times.sort((a, b) => a - b)[60] }
  })
  expect(result).toMatchObject({ hidden: [], error: 0 })
  expect(result.median).toBeLessThan(4)
})

test("a riposo la scena dorme fra un fotogramma e l’altro e riparte con la musica", async ({ page }) => {
  await page.goto("/")
  const frames = await page.evaluate(async () => {
    const { startScene } = await import("/src/scene/view.ts")
    const { session } = await import("/src/music/session.ts")
    const { score } = await import("/src/music/score.ts")
    const canvas = document.createElement("canvas")
    canvas.style.cssText = "position:fixed;width:200px;height:100px"
    document.body.append(canvas)
    const project = { song: session(true) }
    const performance = score(project.song)
    let playing = false
    let reads = 0
    const stop = startScene(canvas, () => {
      reads++
      return { project, performance, beat: 0, mic: 0, playing }
    })
    const count = async (ms: number) => {
      reads = 0
      await new Promise((done) => setTimeout(done, ms))
      return reads
    }
    await count(200)
    const idle = await count(1000)
    playing = true
    await count(100)
    const active = await count(1000)
    stop()
    const stopped = await count(200)
    canvas.remove()
    return { idle, active, stopped }
  })
  expect(frames.idle).toBeGreaterThan(5)
  // One drawn frame every 50 ms, plus at most one early wake-up when the
  // browser delivers a frame late: 40 a second, against 60 without sleeping.
  expect(frames.idle).toBeLessThan(45)
  expect(frames.active).toBeGreaterThan(frames.idle * 1.3)
  expect(frames.stopped).toBe(0)
})
