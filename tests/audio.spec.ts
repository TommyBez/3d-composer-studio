import { test, expect } from "@playwright/test"
import { writeFile } from "node:fs/promises"
import {
  addTrack,
  session,
  setTrack,
  trackIds,
  type Instrument,
  type Note,
  type PlayedRole,
  type Song,
} from "../src/music/session.ts"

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
    const { trackPitch } = await import("/src/audio/pitch.ts")
    const { session, setTrack } = await import("/src/music/session.ts")
    const sing = (instrument: "original" | "natural" | "bright" | "deep" | "choir", bpm: number) =>
      prepareVocal(take, { ...setTrack(session(), "vocal", { instrument }), bpm })
    const sampleRate = 44100
    const samples = Float32Array.from(
      { length: sampleRate * 2 },
      (_, i) =>
        0.3 * Math.sin((i * 2 * Math.PI * 170) / sampleRate) +
        0.1 * Math.sin((i * 2 * Math.PI * 340) / sampleRate),
    )
    const take = { samples, sampleRate, bpm: 120, beats: 4 }
    const result = []
    for (const mode of ["original", "natural", "bright", "deep", "choir"] as const) {
      const { audio: voice } = await sing(mode, 120)
      const wave = voice.getChannelData(0)
      // Crossings of zero would follow the strongest harmonic, not the pitch.
      const heard = trackPitch(wave.slice(22050, 66150), sampleRate).slice(10, -10)
      const pitch = heard.reduce((sum, frame) => sum + frame.pitch, 0) / heard.length
      result.push({ mode, hz: 440 * 2 ** ((pitch - 69) / 12), length: voice.length })
    }
    const { audio: slower } = await sing("natural", 90)
    return { result, slower: slower.duration, original: samples[90] }
  })
  console.log(info)
  expect(info.slower).toBeCloseTo((4 * 60) / 90, 4)
  for (const item of info.result) expect(item.length).toBe(88200)
  // The take sits between two notes. Every sound but the original is tuned.
  const [original, natural, bright, deep] = info.result.map((item) => item.hz)
  expect(original).toBeCloseTo(170, -1)
  expect(Math.min(Math.abs(natural - 174.6), Math.abs(natural - 164.8))).toBeLessThan(2.5)
  expect(Math.abs(bright - 2 * natural)).toBeLessThan(6)
  expect(Math.abs(deep - natural / 2)).toBeLessThan(3)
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

test("prepare costruisce il grafo a orologio fermo, senza gesti né messaggi in console", async ({ page }) => {
  const messages: string[] = []
  page.on("console", (msg) => {
    if (msg.type() === "error" || msg.type() === "warning") messages.push(msg.text())
  })
  await page.goto("/")
  const result = await page.evaluate(async () => {
    const { Engine } = await import("/src/audio/engine.ts")
    const { session } = await import("/src/music/session.ts")
    const engine = new Engine({ song: session(true) })
    engine.prepare()
    engine.prepare()
    const until = performance.now() + 5000
    while (!engine["audio"] && performance.now() < until) await new Promise((r) => setTimeout(r, 10))
    const ctx = engine.context!
    await new Promise((r) => setTimeout(r, 100))
    const idle = { ready: !!engine["audio"], state: ctx.state, time: ctx.currentTime }
    await engine.play()
    const played = { same: engine.context === ctx, state: ctx.state as string, playing: engine.playing }
    engine.dispose()
    // A graph still being prepared must not outlive its engine.
    const other = new Engine({ song: session() })
    other.prepare()
    other.dispose()
    await new Promise((r) => setTimeout(r, 400))
    return { idle, played, leaked: !!other.context || !!other["audio"] }
  })
  expect(result.idle).toEqual({ ready: true, state: "suspended", time: 0 })
  expect(result.played).toEqual({ same: true, state: "running", playing: true })
  expect(result.leaked).toBe(false)
  expect(messages).toEqual([])
})

test("il primo Play suona anche se il sintetizzatore si scarica lentamente", async ({ page }) => {
  await page.route("**/instruments.wasm", async (route) => {
    await new Promise((done) => setTimeout(done, 4500))
    await route.continue()
  })
  await page.goto("/")
  const result = await page.evaluate(async () => {
    const { Engine } = await import("/src/audio/engine.ts")
    const { session } = await import("/src/music/session.ts")
    const song = session(true)
    song.bpm = 200
    const engine = new Engine({ song })
    await engine.play()
    const state = engine.context!.state
    await new Promise((r) => setTimeout(r, 400))
    const moved = engine.position > 0
    engine.dispose()
    return { state, moved }
  })
  expect(result).toEqual({ state: "running", moved: true })
})

test("l’orologio si ferma dopo la coda, riparte dal primo attacco e resta attivo col microfono", async ({
  page,
}) => {
  await page.goto("/")
  const result = await page.evaluate(async () => {
    const { Engine } = await import("/src/audio/engine.ts")
    const { session } = await import("/src/music/session.ts")
    const song = session()
    // Short echoes, so the tail is the length of the reverb.
    song.bpm = 200
    song.tracks.drums = {
      ...song.tracks.drums,
      enabled: true,
      instrument: "machine",
      notes: [{ at: 0, length: 0.25, velocity: 1, pitch: 36 }],
    }
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
    async function until(test: () => boolean) {
      const start = performance.now()
      while (!test() && performance.now() - start < 6000) await sleep(20)
      return test()
    }
    const engine = new Engine({ song })
    await engine.play()
    const ctx = engine.context!
    await sleep(2900)
    const kept = ctx.state === "running"
    engine.pause(true)
    await sleep(1500)
    const tail = ctx.state === "running"
    const stopped = await until(() => ctx.state === "suspended")

    // Values edited while the clock is stopped apply at once.
    engine.setProject({ song: { ...song, volume: 0.4 } })
    const analyser = ctx.createAnalyser()
    engine["audio"]!.mixer.output.connect(analyser)
    const signal = new Float32Array(analyser.fftSize)
    await engine.play()
    const attack = engine.beatTime(0) + 0.012
    await until(() => ctx.currentTime > attack + 0.03)
    analyser.getFloatTimeDomainData(signal)
    const heard = signal.some((x) => Math.abs(x) > 0.05)
    engine.pause(true)

    // A live input holds the clock, and starts it again when needed.
    await until(() => ctx.state === "suspended")
    const source = new AudioContext()
    const { stream } = source.createMediaStreamDestination()
    const mic = ctx.createMediaStreamSource(stream)
    const woken = await until(() => ctx.state === "running")
    await sleep(3400)
    const held = ctx.state === "running"
    mic.disconnect()
    stream.getTracks().forEach((track) => track.stop())
    const released = await until(() => ctx.state === "suspended")
    engine.dispose()
    await source.close()
    return { kept, tail, stopped, heard, woken, held, released }
  })
  expect(result).toEqual({
    kept: true,
    tail: true,
    stopped: true,
    heard: true,
    woken: true,
    held: true,
    released: true,
  })
})

test("una modifica programma solo i parametri cambiati, anche dopo un preascolto", async ({ page }) => {
  await page.goto("/")
  const result = await page.evaluate(async () => {
    const { createMixer } = await import("/src/audio/mixer.ts")
    const { loadSynth } = await import("/src/audio/instruments.ts")
    const { session, setTrack } = await import("/src/music/session.ts")
    const ctx = new OfflineAudioContext(2, 128, 44100)
    const song = session(true)
    const mixer = createMixer(ctx, await loadSynth(ctx), song, () => {})
    for (const id of ["bass", "piano", "harmony", "lead"] as const) mixer.strip(id)
    let calls: number[] = []
    const original = AudioParam.prototype.setTargetAtTime
    AudioParam.prototype.setTargetAtTime = function (target, at, tau) {
      calls.push(target)
      return original.call(this, target, at, tau)
    }
    function count(edit: () => void) {
      calls = []
      edit()
      return calls.length
    }
    const louder = setTrack(song, "bass", { volume: 0.5 })
    const volume = count(() => mixer.set(louder, 0))
    const repeated = count(() => mixer.set({ ...louder }, 0))
    const solo = setTrack(louder, "bass", { enabled: false })
    mixer.set(solo, 0)
    const preview = count(() => mixer.strip("bass").set(louder, 0))
    const opened = calls[0]
    const restored = count(() => mixer.strip("bass").set(solo, 0))
    const closed = calls[0]
    AudioParam.prototype.setTargetAtTime = original
    return { volume, repeated, preview, restored, opened, closed }
  })
  expect(result).toMatchObject({ volume: 1, repeated: 0, preview: 1, restored: 1, closed: 0 })
  expect(result.opened).toBeCloseTo(0.5 * 0.969, 5)
})

// Render the whole arrangement in one context, exactly as it plays, and
// compare its second lap with the bounce. Runs in the page.
async function bounceAgainstLive({ song, sung }: { song: Song; sung: boolean }) {
  const { renderLoop } = await import("/src/audio/engine.ts")
  const { createMixer } = await import("/src/audio/mixer.ts")
  const { hasKick, lapEvents, loadSynth, send } = await import("/src/audio/instruments.ts")
  const { score } = await import("/src/music/score.ts")
  const { loopBeats, secondsPerBeat, setTrack, trackIds } = await import("/src/music/session.ts")
  const { loopVoice, prepareVocal, vocalLevel } = await import("/src/audio/vocal.ts")
  const step = secondsPerBeat(song)
  const rate = 44100
  const period = loopBeats(song) * step * rate
  const frames = Math.round(period)
  // Half a lap of singing, so that the backing also has to come back up.
  const samples = Float32Array.from({ length: frames }, (_, i) =>
    i < frames / 2 ? 0.2 * Math.sin((i * 2 * Math.PI * 215) / rate) : 0,
  )
  const take = sung ? { samples, sampleRate: rate, bpm: song.bpm, beats: loopBeats(song) } : undefined
  const ctx = new OfflineAudioContext(2, frames * 2 + 1000, rate)
  const module = await loadSynth(ctx)
  const fail = (message: string) => {
    throw new Error(message)
  }
  const mixer = createMixer(ctx, module, song, fail)
  const part = score(song)
  for (const id of trackIds(song)) {
    if (!part[id].length) continue
    const input = ctx.createGain()
    input.connect(mixer.strip(id).input)
    const control = hasKick(id, part[id]) ? ctx.createGain() : undefined
    control?.connect(mixer.strip(id).kick!)
    send({ input, control }, module, lapEvents(song, id, part[id], 0, 0, rate), step, period, fail)
  }
  if (take) {
    const voice = await prepareVocal(take, song)
    const input = ctx.createGain()
    input.gain.value = vocalLevel(song)
    loopVoice(ctx, voice.audio, song, 0, 0).connect(input).connect(mixer.strip("vocal").input)
    loopVoice(ctx, voice.key, song, 0, 0).connect(mixer.voice)
  }
  const live = await ctx.startRendering()
  const first = frames + Math.floor(rate * 0.006) * 2
  const bounce = await renderLoop({ song, take })
  let error = 0,
    energy = 0
  for (let ear = 0; ear < 2; ear++) {
    const a = live.getChannelData(ear).subarray(first, first + frames)
    const b = bounce.getChannelData(ear)
    for (let i = 0; i < a.length; i++) {
      error += (a[i] - b[i]) ** 2
      energy += a[i] ** 2
    }
  }
  const again = (await renderLoop({ song, take })) === bounce
  const edited = await renderLoop({ song: setTrack(song, "bass", { volume: 0.2 }), take })
  const changed = edited.getChannelData(0).some((x, i) => Math.abs(x - bounce.getChannelData(0)[i]) > 0.01)
  return {
    length: bounce.length === frames,
    level: 10 * Math.log10(energy / frames / 2),
    residual: 10 * Math.log10(error / energy),
    again,
    changed,
  }
}

test("il bounce parallelo coincide con il grafo dal vivo ed è condiviso solo per lo stesso brano", async ({
  page,
}) => {
  await page.goto("/")
  const song: Song = { ...setTrack(session(true), "vocal", { enabled: true }), style: "House" }
  const result = await page.evaluate(bounceAgainstLive, { song, sung: true })
  expect(result.length && result.again && result.changed).toBe(true)
  expect(result.residual).toBeLessThan(-100)
})

// A full band and its doubles, with a second kick on the same beats.
function crowd() {
  const line = (pitch: number, every: number) =>
    Array.from({ length: 16 / every }, (_, i) => ({
      at: i * every,
      length: every * 0.8,
      pitch: pitch + ((i * 5) % 7),
      velocity: 0.8,
    }))
  let song = session(true)
  const add = (role: PlayedRole, instrument: Instrument, notes: Note[]) =>
    (song = addTrack(song, role, { instrument, notes }).song)
  add(
    "drums",
    "tr909",
    [0, 4, 8, 12].map((at) => ({ at, length: 0.25, pitch: 36, velocity: 0.9 })),
  )
  add("bass", "sub", line(29, 4))
  for (const [i, sound] of (["strings", "brass", "aahs", "nylon", "church"] as const).entries())
    add("harmony", sound, line(52 + i * 3, 4))
  for (const [i, sound] of (["violin", "trumpet", "flute", "sitar", "tenor"] as const).entries())
    add("lead", sound, line(60 + i * 2, 1))
  for (const sound of ["marimba", "harp"] as const) add("arp", sound, line(65, 0.5))
  add(
    "percussion",
    "congas",
    [1, 3, 6, 9.5].map((at) => ({ at, length: 0.25, pitch: 63, velocity: 0.7 })),
  )
  add(
    "percussion",
    "shaker",
    [0.5, 1.5, 2.5].map((at) => ({ at, length: 0.2, pitch: 70, velocity: 0.6 })),
  )
  return song
}

test("ventiquattro tracce suonano, entrano ed escono durante la riproduzione, e il bounce coincide", async ({
  page,
}) => {
  test.setTimeout(120_000)
  await page.goto("/")
  const song = crowd()
  expect(trackIds(song).length).toBe(24)
  const played = await page.evaluate(async (song) => {
    const { Engine } = await import("/src/audio/engine.ts")
    const { removeTrack, session, trackIds } = await import("/src/music/session.ts")
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
    const small = session(true)
    const engine = new Engine({ song: small })
    const errors: string[] = []
    engine.onError = (message) => errors.push(message)
    await engine.play()
    const ctx = engine.context!
    const analyser = ctx.createAnalyser()
    engine.output!.connect(analyser)
    const signal = new Float32Array(analyser.fftSize)
    // The strongest sample of a stretch long enough to hold a beat.
    async function peak() {
      let peak = 0
      for (let i = 0; i < 20; i++) {
        await sleep(30)
        analyser.getFloatTimeDomainData(signal)
        for (const x of signal) peak = Math.max(peak, Math.abs(x))
      }
      return peak
    }
    const buses = () => Object.keys(engine["generation"]).length
    const report = async () => ({ buses: buses(), peak: await peak(), playing: engine.playing })
    const steps = [await report()]
    engine.setProject({ song })
    steps.push(await report())
    const fewer = trackIds(song)
      .slice(1)
      .filter((id) => /[2-9]$/.test(id))
      .reduce((s, id, i) => (i % 2 ? s : removeTrack(s, id)), song)
    engine.setProject({ song: fewer })
    const left = trackIds(fewer).length - 1
    steps.push(await report())
    engine.setProject({ song })
    engine.setProject({ song: small })
    steps.push(await report())
    engine.pause(true)
    await sleep(200)
    const stopped = buses()
    engine.dispose()
    return { steps, left, stopped, errors }
  }, song)
  console.log(played)
  expect(played.errors).toEqual([])
  expect(played.steps.map((step) => step.buses)).toEqual([7, 23, played.left, 7])
  for (const step of played.steps) {
    expect(step.playing).toBe(true)
    expect(step.peak).toBeGreaterThan(0.05)
    expect(step.peak).toBeLessThan(1)
  }
  expect(played.stopped).toBe(0)

  const result = await page.evaluate(bounceAgainstLive, { song, sung: false })
  const band = await page.evaluate(bounceAgainstLive, { song: session(true), sung: false })
  console.log(result, band)
  expect(result.length && result.again && result.changed).toBe(true)
  expect(result.residual).toBeLessThan(-100)
  // Three times the players, and the same loudness within a few decibels.
  expect(Math.abs(result.level - band.level)).toBeLessThan(4)
})

test("un bounce fallito segnala l’errore e non resta in memoria", async ({ page }) => {
  await page.goto("/")
  let blocked = 0
  await page.route("**/synthesis.js", (route) => {
    blocked++
    return route.abort()
  })
  const error = await page.evaluate(async () => {
    const { renderLoop } = await import("/src/audio/engine.ts")
    const { session } = await import("/src/music/session.ts")
    const project = { song: session(true) }
    Object.assign(window, { project })
    return renderLoop(project).then(
      () => "",
      (e: Error) => e.message,
    )
  })
  expect(blocked).toBeGreaterThan(0)
  expect(error).toContain("The synthesizer stopped")
  await page.unroute("**/synthesis.js")
  const seconds = await page.evaluate(async () => {
    const { renderLoop } = await import("/src/audio/engine.ts")
    return (await renderLoop((window as unknown as { project: Parameters<typeof renderLoop>[0] }).project))
      .duration
  })
  expect(seconds).toBeCloseTo((16 * 60) / 122, 4)
})
