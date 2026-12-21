import { test, expect } from "@playwright/test"
import { writeFile } from "node:fs/promises"

test("the full arrangement renders to a stereo loop with signal in each bar", async ({ page }) => {
  await page.goto("/")
  const result = await page.evaluate(async (save) => {
    const { renderLoop } = await import("/src/audio/engine.ts")
    const { session } = await import("/src/music/session.ts")
    const { asWave } = await import("/src/audio/encoding.ts")
    const loop = await renderLoop({ song: session(true) })
    const data = loop.getChannelData(0)
    const rms = (samples: Float32Array) => Math.sqrt(samples.reduce((a, n) => a + n * n, 0) / samples.length)
    const bars = Array.from({ length: 4 }, (_, i) =>
      rms(data.slice((i * data.length) / 4, ((i + 1) * data.length) / 4)),
    )
    let wave = ""
    if (save) {
      const bytes = new Uint8Array(await asWave(loop).arrayBuffer())
      for (let i = 0; i < bytes.length; i += 12000)
        wave += btoa(String.fromCharCode(...bytes.subarray(i, i + 12000)))
    }
    return {
      duration: loop.duration,
      channels: loop.numberOfChannels,
      peak: data.reduce((a, n) => Math.max(a, Math.abs(n)), 0),
      bars,
      wave,
    }
  }, Boolean(process.env.STUDIO_BOUNCE))
  const { wave, ...output } = result
  console.log(output)
  if (process.env.STUDIO_BOUNCE) await writeFile(process.env.STUDIO_BOUNCE, Buffer.from(wave, "base64"))
  expect(result.duration).toBeCloseTo((16 * 60) / 122, 4)
  expect(result.channels).toEqual(2)
  expect(result.peak).toBeLessThan(1)
  for (const bar of result.bars) expect(bar).toBeGreaterThan(0.03)
})

test("vocal transformations change pitch while preserving the original and the loop time", async ({
  page,
}) => {
  page.on("pageerror", (error) => console.log(error.message))
  await page.goto("/")
  const info = await page.evaluate(async () => {
    const { prepareVocal } = await import("/src/audio/vocal.ts")
    const sampleRate = 44100
    const samples = Float32Array.from(
      { length: sampleRate * 2 },
      (_, i) =>
        0.3 * Math.sin((i * 2 * Math.PI * 170) / sampleRate) +
        0.1 * Math.sin((i * 2 * Math.PI * 340) / sampleRate),
    )
    const take = { samples, sampleRate, bpm: 120, beats: 4 }
    const result = []
    for (const mode of ["natural", "bright", "deep", "choir"] as const) {
      const voice = await prepareVocal(take, mode, 120)
      const wave = voice.getChannelData(0)
      let crossings = 0
      for (let i = 22050; i < 66150; i++) if (wave[i - 1] < 0 && wave[i] >= 0) crossings++
      result.push({ mode, crossings, length: voice.length })
    }
    const slower = await prepareVocal(take, "natural", 90)
    return { result, slower: slower.duration, original: samples[90] }
  })
  console.log(info)
  expect(info.slower).toBeCloseTo((4 * 60) / 90, 4)
  for (const item of info.result) expect(item.length).toBe(88200)
  expect(info.result[0].crossings).toBeCloseTo(170, -1)
  expect(info.result[1].crossings).toBeCloseTo(340, -1)
  expect(info.result[2].crossings).toBeCloseTo(85, -1)
  expect(info.original).toBeCloseTo(
    0.3 * Math.sin((90 * 2 * Math.PI * 170) / 44100) + 0.1 * Math.sin((90 * 2 * Math.PI * 340) / 44100),
    5,
  )
})

test("la cassa continua a ogni quarto anche mentre la UI si blocca oltre il punto di loop", async ({
  page,
}) => {
  await page.goto("/")
  const data = await page.evaluate(async () => {
    const { Engine } = await import("/src/audio/engine.ts")
    const { session } = await import("/src/music/session.ts")
    const song = session()
    song.progression = ["C"]
    song.tracks.drums = {
      ...song.tracks.drums,
      enabled: true,
      reverb: 0,
      instrument: "machine",
      notes: Array.from({ length: 4 }, (_, at) => ({ at, length: 0.25, velocity: 1, pitch: 36 })),
    }
    const engine = new Engine({ song })
    const ctx = await engine.unlock()
    const src = `class Measure extends AudioWorkletProcessor {
      process(inputs){
        const samples=inputs[0][0]
        if(samples){
          let peak=0
          for(const s of samples)peak=Math.max(peak,Math.abs(s))
          this.port.postMessage([currentFrame/sampleRate,peak])
        }
        return true
      }
    }
    registerProcessor("observe",Measure)`
    const address = URL.createObjectURL(new Blob([src], { type: "text/javascript" }))
    await ctx.audioWorklet.addModule(address)
    URL.revokeObjectURL(address)
    const monitor = new AudioWorkletNode(ctx, "observe", { numberOfOutputs: 0 })
    const peaks: [number, number][] = []
    monitor.port.onmessage = (e) => peaks.push(e.data)
    engine["audio"]!.mixer.output.connect(monitor)
    engine.seek(2.5)
    await engine.play()
    const first = engine.beatTime(3) + 0.012
    const start = performance.now()
    const until = first + 2.17
    while (ctx.currentTime < until && performance.now() - start < 5500) {
      /* stall the UI */
    }
    const blocked = ctx.currentTime - first
    await new Promise((resolve) => setTimeout(resolve, 240))
    engine.dispose()
    const hits = Array.from({ length: 5 }, (_, i) => {
      const onset = first + i * 0.5
      const peak = peaks.find(([t, v]) => t >= onset - 0.008 && t < onset + 0.09 && v > 0.1)
      return peak ? peak[0] - onset : null
    })
    return { hits, blocked }
  })
  expect(data.blocked).toBeGreaterThan(2)
  expect(data.hits).not.toContain(null)
  const offsets = data.hits as number[]
  expect(Math.max(...offsets) - Math.min(...offsets)).toBeLessThan(0.008)
})

test("preascolto di uno strumento spento senza muovere il trasporto o attivare altre tracce", async ({
  page,
}) => {
  await page.goto("/")
  const result = await page.evaluate(async () => {
    const { Engine } = await import("/src/audio/engine.ts")
    const { session } = await import("/src/music/session.ts")
    const song = session()
    song.tracks.bass.enabled = true
    song.tracks.bass.solo = true
    song.tracks.piano.reverb = song.tracks.piano.delay = 0
    const original = JSON.stringify(song)
    const engine = new Engine({ song })
    const ctx = await engine.unlock()
    const analyser = ctx.createAnalyser()
    engine["audio"]!.mixer.output.connect(analyser)
    const signal = new Float32Array(analyser.fftSize)
    function peak() {
      analyser.getFloatTimeDomainData(signal)
      return signal.reduce((m, x) => Math.max(m, Math.abs(x)), 0)
    }
    engine.seek(6.75)
    await engine.audition("piano")
    const id = engine.auditioning
    await new Promise((resolve) => setTimeout(resolve, 145))
    const sounding = peak()
    engine.stopAudition()
    await new Promise((resolve) => setTimeout(resolve, 185))
    const muted = peak()
    const stayed = !engine.playing && engine.position === 6.75 && !engine.auditioning
    const waiting = engine.audition("piano")
    await engine.play()
    await waiting
    const resumed = engine.playing && !engine.auditioning
    engine.dispose()
    return { id, sounding, muted, stayed, resumed, intact: original === JSON.stringify(song) }
  })
  expect(result.id).toBe("piano")
  expect(result.sounding).toBeGreaterThan(0.01)
  expect(result.muted).toBeLessThan(0.0001)
  expect(result.stayed && result.resumed && result.intact).toBe(true)
})
