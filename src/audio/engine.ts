import {
  audible,
  loopBeats,
  secondsPerBeat,
  setTrack,
  synthParams,
  trackIds,
  type Note,
  type Project,
  type Song,
  type TrackId,
} from "../music/session.ts"
import { auditionNotes, score, type Score } from "../music/score.ts"
import { mod } from "../music/theory.ts"
import { createMixer } from "./mixer.ts"
import { legato, loadSynth, send, synthEvent, disposeBus, type Bus, type SynthEvent } from "./instruments.ts"
import { occurrences } from "./timeline.ts"
import { prepareVocal } from "./vocal.ts"

// Bus compressor and stereo limiter each look six ms ahead.
const graphLatency = 0.012

function loopVoice(bus: Bus, voice: AudioBuffer, song: Song, from: number, at: number) {
  const ctx = bus.input.context
  const size = loopBeats(song)
  const seconds = size * secondsPerBeat(song)
  const frames = Math.round(seconds * voice.sampleRate)
  // Adapt differing take and loop lengths without touching the actual take.
  const buffer = ctx.createBuffer(voice.numberOfChannels, frames, voice.sampleRate)
  const ramp = Math.round(0.004 * voice.sampleRate)
  for (let c = 0; c < voice.numberOfChannels; c++) {
    const source = voice.getChannelData(c)
    const target = buffer.getChannelData(c)
    for (let start = 0; start < frames; start += source.length) {
      const count = Math.min(source.length, frames - start)
      target.set(source.subarray(0, count), start)
      for (let j = 0; j < Math.min(ramp, count / 2); j++) {
        target[start + j] *= j / ramp
        target[start + count - j - 1] *= j / ramp
      }
    }
  }
  const clip = ctx.createBufferSource()
  clip.buffer = buffer
  clip.loop = true
  clip.playbackRate.value = buffer.duration / seconds
  bus.input.gain.value = song.tracks.vocal.instrument === "bright" ? 0.91 : 0.68
  clip.connect(bus.input)
  clip.start(at, (mod(from, size) / size) * buffer.duration)
  bus.vocal = clip
}

function graph(ctx: BaseAudioContext, module: WebAssembly.Module, song: Song, fail: (msg: string) => void) {
  const mixer = createMixer(ctx, module, song, fail)
  function start(
    id: TrackId,
    notes: Score[TrackId],
    from: number,
    time: number,
    voice?: AudioBuffer,
    once = false,
  ) {
    const bus: Bus = { input: ctx.createGain() }
    bus.input.connect(mixer.strips[id].input)
    if (id === "vocal") {
      if (voice) loopVoice(bus, voice, song, from, time)
      return bus
    }
    if (id === "drums") {
      bus.control = ctx.createGain()
      bus.control.connect(mixer.sidechain)
    }
    const size = loopBeats(song)
    const step = secondsPerBeat(song)
    const events: SynthEvent[] = []
    // All starts are absolute in the audio clock. Fractional frame periods
    // are rounded only when a specific occurrence enters the render block.
    const head = mod(from, size)
    occurrences(notes, size, head, head + size, true, (n, beat, offset) => {
      if ((id === "drums" || id === "percussion") && offset > 0.034 / step) return
      const previous = id === "lead" ? notes[notes.indexOf(n) - 1] : undefined
      const glide = legato(previous, n)
      const frame = (time + (beat - head) * step) * ctx.sampleRate
      events.push(synthEvent(song.tracks[id], n, frame, (n.length - offset) * step, offset * step, glide))
    })
    send(bus, module, events, step, once ? 0 : size * step * ctx.sampleRate, fail)
    return bus
  }
  return {
    start,
    mixer,
    change(next: Song) {
      song = next
      mixer.set(next, ctx.currentTime)
    },
  }
}
type AudioGraph = ReturnType<typeof graph>

function needsNewNotes(old: Song, song: Song, id: TrackId) {
  const a = old.tracks[id],
    b = song.tracks[id]
  return (
    old.bpm !== song.bpm ||
    old.style !== song.style ||
    old.swing !== song.swing ||
    old.progression.join() !== song.progression.join() ||
    a.notes !== b.notes ||
    ((id === "harmony" || id === "piano") &&
      (old.tracks.bass.enabled !== song.tracks.bass.enabled ||
        old.tracks.piano.enabled !== song.tracks.piano.enabled ||
        old.tracks.harmony.enabled !== song.tracks.harmony.enabled)) ||
    a.instrument !== b.instrument ||
    a.octave !== b.octave ||
    a.variant !== b.variant ||
    a.figure !== b.figure ||
    a.pattern !== b.pattern ||
    audible(old, id) !== audible(song, id)
  )
}

export class Engine {
  context?: AudioContext
  private audio?: AudioGraph
  private loading?: Promise<void>
  private project: Project
  private generation: Partial<Record<TrackId, Bus>> = {}
  private voice?: AudioBuffer
  private voiceRevision = 0
  private preparingVoice?: Promise<void>
  private epoch = 0
  private pausedBeat = 0
  private request = 0
  private auditionRequest = 0
  private auditionBus?: { id: TrackId; bus: Bus; timer: number }
  playing = false
  performance: Score
  onError: (message: string) => void = () => {}
  onState: () => void = () => {}

  constructor(project: Project) {
    this.project = { song: project.song }
    this.performance = score(project.song)
    if (project.take) this.setProject(project)
  }

  get song() {
    return this.project.song
  }
  get position() {
    if (!this.playing || !this.context) return this.pausedBeat
    return Math.max(0, (this.context.currentTime - this.epoch) / secondsPerBeat(this.song))
  }

  get audiblePosition() {
    if (!this.playing || !this.context) return this.pausedBeat
    const ctx = this.context
    return Math.max(0, (ctx.currentTime - this.monitorDelay - this.epoch) / secondsPerBeat(this.song))
  }

  get monitorDelay() {
    return (this.context?.outputLatency || 0) + (this.context?.baseLatency || 0) + graphLatency
  }
  beatTime(beat: number) {
    return this.epoch + beat * secondsPerBeat(this.song)
  }

  async unlock() {
    const ctx = (this.context ??= new AudioContext({ latencyHint: "interactive" }))
    const resumed = ctx.resume()
    if (!this.loading) {
      this.loading = loadSynth(ctx)
        .then((module) => {
          this.audio = graph(ctx, module, this.song, (message) => this.onError(message))
        })
        .catch((e) => {
          this.loading = undefined
          throw e
        })
    }
    await Promise.all([resumed, this.loading])
    return ctx
  }

  private clearBus(id: TrackId, at: number) {
    const bus = this.generation[id]
    if (!bus) return
    this.fade(bus, at)
    delete this.generation[id]
  }
  private fade(bus: Bus, at: number) {
    bus.control?.gain.setTargetAtTime(0, at, 0.006)
    bus.input.gain.cancelScheduledValues(at)
    bus.input.gain.setTargetAtTime(0, at, 0.006)
    // Keep scheduled audio connected through the fade, then release the graph.
    window.setTimeout(() => disposeBus(bus), 110)
  }

  get auditioning() {
    return this.auditionBus?.id
  }

  stopAudition() {
    this.auditionRequest++
    if (!this.auditionBus) return
    const { id, bus, timer } = this.auditionBus
    this.auditionBus = undefined
    window.clearTimeout(timer)
    const now = bus.input.context.currentTime
    this.fade(bus, now)
    this.audio?.mixer.strips[id].set(this.song, now)
    this.onState()
  }

  // Preview a new note, or the opening gesture of the part at the playhead.
  // Only the preview strip is temporarily opened. No score, solo, undo or
  // transport state is changed, even when the channel is switched off.
  async audition(id: TrackId, note?: Note) {
    if (this.playing || id === "vocal") return
    this.stopAudition()
    const ticket = this.auditionRequest
    try {
      const ctx = await this.unlock()
      if (ticket !== this.auditionRequest || this.playing || !this.audio) return
      const song = setTrack(this.song, id, { enabled: true, solo: true })
      const step = secondsPerBeat(song)
      const notes = auditionNotes(song, id, this.pausedBeat, note)
      if (!notes.length) return
      const start = ctx.currentTime + 0.024
      const end = start + step * Math.max(...notes.map((n) => n.at + n.length)) + 0.82
      const bus = this.audio.start(id, notes, 0, start, undefined, true)
      this.audio.mixer.strips[id].set(song, ctx.currentTime)
      // Fade in audio time even when the main thread is busy.
      bus.input.gain.setTargetAtTime(0, end - 0.18, 0.035)
      const timer = window.setTimeout(() => this.stopAudition(), (end - ctx.currentTime) * 1000)
      this.auditionBus = { id, timer, bus }
      this.onState()
    } catch {
      if (ticket === this.auditionRequest)
        this.onError("Preascolto non disponibile. Controlla l’uscita audio.")
    }
  }

  private resetTrack(id: TrackId, beat: number) {
    if (!this.audio || !this.context) return
    const at = this.beatTime(beat)
    this.clearBus(id, at)
    if (!audible(this.song, id)) return
    this.generation[id] = this.audio.start(id, this.performance[id], beat, at, this.voice)
  }

  async play(countInBeats = 0) {
    if (this.playing) return
    this.stopAudition()
    const ticket = ++this.request
    const ctx = await this.unlock()
    if (audible(this.song, "vocal")) await this.preparingVoice
    if (ticket !== this.request) return
    this.stopAudition()
    this.epoch = ctx.currentTime + 0.046 + (countInBeats - this.pausedBeat) * secondsPerBeat(this.song)
    this.playing = true
    for (const id of trackIds) this.resetTrack(id, this.pausedBeat)

    this.onState()
  }

  pause(rewind = false) {
    this.stopAudition()
    this.request++
    this.pausedBeat = rewind ? 0 : mod(this.position, loopBeats(this.song))
    this.playing = false

    for (const id of trackIds) this.clearBus(id, this.context?.currentTime ?? 0)
    this.onState()
  }

  seek(beat = 0) {
    this.stopAudition()
    this.pausedBeat = mod(beat, loopBeats(this.song))
    if (this.playing && this.context) {
      this.epoch = this.context.currentTime + 0.02 - this.pausedBeat * secondsPerBeat(this.song)
      for (const id of trackIds) this.resetTrack(id, this.pausedBeat)
    }
    this.onState()
  }

  setProject(next: Project) {
    this.stopAudition()
    const old = this.project
    const beat = this.position
    this.project = next
    const song = next.song
    this.performance = score(song)
    if (this.audio && this.context) {
      if (old.song.bpm !== song.bpm) this.epoch = this.context.currentTime - beat * secondsPerBeat(song)
      if (!this.playing) this.pausedBeat = mod(beat, loopBeats(song))
      this.audio.change(song)
      if (this.playing)
        for (const id of trackIds) {
          if (needsNewNotes(old.song, song, id)) this.resetTrack(id, beat + 0.023 / secondsPerBeat(song))
          else if (synthParams.some((p) => old.song.tracks[id][p] !== song.tracks[id][p])) {
            const controls = Object.fromEntries(synthParams.map((p) => [p, song.tracks[id][p] ?? 0.5]))
            this.generation[id]?.source?.port.postMessage(controls)
          }
        }
    }
    if (
      old.take !== next.take ||
      old.song.tracks.vocal.instrument !== song.tracks.vocal.instrument ||
      old.song.bpm !== song.bpm
    ) {
      const revision = ++this.voiceRevision
      if (old.take !== next.take) {
        this.voice = undefined
        if (this.playing) this.clearBus("vocal", this.context!.currentTime)
      }
      this.preparingVoice = undefined
      if (next.take) {
        this.preparingVoice = prepareVocal(next.take, song.tracks.vocal.instrument, song.bpm)
          .then((buffer) => {
            if (revision !== this.voiceRevision) return
            this.voice = buffer
            if (this.playing) {
              this.resetTrack("vocal", this.position + 0.05)
            }
          })
          .catch((e) => {
            if (revision === this.voiceRevision) this.onError(e.message)
          })
      }
    }
  }

  countIn(at: number, accent: boolean) {
    const ctx = this.context!
    // Clicks bypass the master chain. Delay them by the same amount.
    at += graphLatency
    const tone = ctx.createOscillator(),
      envelope = ctx.createGain()
    tone.frequency.value = accent ? 1320 : 880
    envelope.gain.setValueAtTime(0.16, at)
    envelope.gain.exponentialRampToValueAtTime(0.0001, at + 0.054)
    tone.connect(envelope).connect(ctx.destination)
    tone.start(at)
    tone.stop(at + 0.055)
    return tone
  }

  dispose() {
    this.voiceRevision++
    this.pause()
    this.audio?.mixer.close()
    void this.context?.close()
  }
}

export async function renderLoop(project: Project) {
  const { song, take } = project
  const step = secondsPerBeat(song)
  const size = loopBeats(song)
  const rate = 44100
  const frames = Math.round(size * step * rate)
  // Render the previous lap to include reverb, delay and release tails over the seam.
  const ctx = new OfflineAudioContext(2, frames * 2 + Math.ceil(rate * 0.1), rate)
  const [module, voice] = await Promise.all([
    loadSynth(ctx),
    take && audible(song, "vocal") ? prepareVocal(take, song.tracks.vocal.instrument, song.bpm) : undefined,
  ])
  let failure = ""
  const mix = graph(ctx, module, song, (message) => {
    failure = message
  })
  const performance = score(song)
  for (const id of trackIds) {
    if (!audible(song, id)) continue
    mix.start(id, performance[id], 0, 0, voice)
  }
  const audio = await ctx.startRendering()
  if (failure) throw new Error(failure)
  const loop = ctx.createBuffer(2, frames, rate)
  // Keep both look-ahead stages aligned to the sample.
  const first = frames + Math.floor(rate * 0.006) * 2
  for (let ear = 0; ear < 2; ear++)
    loop.copyToChannel(audio.getChannelData(ear).subarray(first, first + frames), ear)
  return loop
}
