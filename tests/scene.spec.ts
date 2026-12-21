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
