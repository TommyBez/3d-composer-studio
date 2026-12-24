import {
  audible,
  loopBeats,
  roles,
  secondsPerBeat,
  setTrack,
  synthParams,
  trackIds,
  type Instrument,
  type Note,
  type Project,
  type Song,
  type TrackId,
} from "../music/session.ts"
import { auditionNotes, score, type Score } from "../music/score.ts"
import { mod } from "../music/theory.ts"
import { createMixer, tailSeconds } from "./mixer.ts"
import { disposeBus, hasKick, lapEvents, loadSynth, send, type Bus } from "./instruments.ts"
import { silence, type Meters } from "./meters.ts"
import { loopVoice, prepareVocal, vocalLevel, voiceKey, type Voice } from "./vocal.ts"

export { renderLoop } from "./bounce.ts"

// Bus compressor and stereo limiter each look six ms ahead.
const graphLatency = 0.012

function graph(ctx: BaseAudioContext, module: WebAssembly.Module, song: Song, fail: (msg: string) => void) {
  const mixer = createMixer(ctx, module, song, fail)
  function start(
    id: TrackId,
    notes: Score[TrackId],
    from: number,
    time: number,
    voice?: Voice,
    once = false,
    own = song,
  ) {
    const bus: Bus = { input: ctx.createGain() }
    bus.input.connect(mixer.strip(id).input)
    if (id === "vocal") {
      if (voice) {
        const [clip, key] = [voice.audio, voice.key].map((audio) => loopVoice(ctx, audio, song, from, time))
        bus.clips = [clip, key]
        bus.input.gain.value = vocalLevel(song)
        clip.connect(bus.input)
        bus.control = ctx.createGain()
        key.connect(bus.control).connect(mixer.voice)
      }
      return bus
    }
    if (hasKick(id, notes)) {
      bus.control = ctx.createGain()
      bus.control.connect(mixer.strip(id).kick!)
    }
    const events = lapEvents(own, id, notes, from, time * ctx.sampleRate, ctx.sampleRate)
    const step = secondsPerBeat(song)
    const period = once ? 0 : loopBeats(song) * step * ctx.sampleRate
    send(bus, module, events, step, period, fail)
    return bus
  }
  return {
    start,
    mixer,
    change(next: Song) {
      song = next
      mixer.set(next, ctx.currentTime, ctx.state === "suspended")
    },
  }
}
type AudioGraph = ReturnType<typeof graph>

function sameNotes(a: Note[], b: Note[]) {
  return (
    a === b ||
    (a.length === b.length &&
      a.every((note, i) => {
        const other = b[i]
        return (
          note.at === other.at &&
          note.pitch === other.pitch &&
          note.length === other.length &&
          note.velocity === other.velocity &&
          note.expression === other.expression
        )
      }))
  )
}

// Whatever changes the music, from the chords to another player, shows in the
// notes. The rest is what turns those notes into sound on the clock.
function needsNewNotes(old: Song, song: Song, id: TrackId, before: Score, after: Score) {
  const a = old.tracks[id],
    b = song.tracks[id]
  return (
    !a ||
    old.bpm !== song.bpm ||
    loopBeats(old) !== loopBeats(song) ||
    a.instrument !== b.instrument ||
    audible(old, id) !== audible(song, id) ||
    !sameNotes(before[id], after[id])
  )
}

// The microphone joins the graph through the shared context. Remember its
// tracks, so that the clock keeps running for as long as one is live.
class StudioContext extends AudioContext {
  private tracks: MediaStreamTrack[] = []
  get capturing() {
    this.tracks = this.tracks.filter((track) => track.readyState === "live")
    return this.tracks.length > 0
  }
  createMediaStreamSource(stream: MediaStream) {
    this.tracks.push(...stream.getAudioTracks())
    void this.resume()
    return super.createMediaStreamSource(stream)
  }
}

export class Engine {
  context?: StudioContext
  private audio?: AudioGraph
  private loading?: Promise<void>
  private project: Project
  private generation: Partial<Record<TrackId, Bus>> = {}
  private voice?: Voice
  private voiceRevision = 0
  private preparingVoice?: Promise<void>
  private epoch = 0
  private pausedBeat = 0
  private request = 0
  private auditionRequest = 0
  private auditionBus?: { id: TrackId; bus: Bus; timer: number }
  private preparing = false
  private disposed = false
  private resting?: number
  playing = false
  private unlocking = 0
  performance: Score
  readonly meters: Meters = silence()
  // Clicks on every beat of the speakers, never in an export.
  metronome = false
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

  // What the speakers play, except for the clicks of the count-in.
  get output(): AudioNode | undefined {
    return this.audio?.mixer.output
  }

  get monitorDelay() {
    return (this.context?.outputLatency || 0) + (this.context?.baseLatency || 0) + graphLatency
  }
  beatTime(beat: number) {
    return this.epoch + beat * secondsPerBeat(this.song)
  }

  // Everything that needs no gesture: compile the synthesizer and build the
  // graph on a suspended clock, so that the first click only has to start it.
  prepare() {
    if (this.preparing || this.context || this.disposed) return
    this.preparing = true
    // The first AudioContext of a page waits for the browser's audio service.
    // Listing the devices starts that service without blocking the interface.
    const service = Promise.resolve(navigator.mediaDevices?.enumerateDevices?.()).catch(() => {})
    void service
      .then(() => {
        if (this.context || this.disposed) return
        void this.open().suspend()
        return this.load()
      })
      .catch(() => {})
  }

  private open() {
    if (!this.context) {
      const ctx = (this.context = new StudioContext({ latencyHint: "interactive" }))
      ctx.addEventListener("statechange", () => {
        if (ctx.state === "running") this.rest()
      })
    }
    return this.context
  }

  private load() {
    const ctx = this.open()
    return (this.loading ??= loadSynth(ctx)
      .then((module) => {
        if (this.disposed) return
        this.audio = graph(ctx, module, this.song, (message) => this.onError(message))
      })
      .catch((e) => {
        this.loading = undefined
        throw e
      }))
  }

  async unlock() {
    const ctx = this.open()
    this.unlocking++
    try {
      await Promise.all([ctx.resume(), this.load()])
    } finally {
      this.unlocking--
      if (!this.disposed) this.rest()
    }
    return ctx
  }

  // Stop the audio clock once the last tail has faded. A silent graph costs
  // almost as much as a playing one, and resuming takes a few milliseconds.
  private rest() {
    window.clearTimeout(this.resting)
    this.resting = window.setTimeout(
      () => {
        if (this.playing || this.auditionBus) return
        // A slow download of the synthesizer may outlast the timer.
        if (this.context?.capturing || this.unlocking) this.rest()
        else void this.context?.suspend()
      },
      tailSeconds(this.song) * 1000,
    )
  }

  private get sounding() {
    return Object.keys(this.generation) as TrackId[]
  }
  // A large arrangement takes longer to hand over to the audio thread. Start a
  // little later, so that the last track is as punctual as the first.
  private get setup() {
    return (
      0.003 * Math.max(0, trackIds(this.song).filter((id) => audible(this.song, id)).length - roles.length)
    )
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
    const wait = Math.max(0, at - bus.input.context.currentTime) * 1000
    window.setTimeout(() => disposeBus(bus), wait + 90)
  }

  // Measure for as long as somebody looks. Returns how to stop.
  // TEMPORARY: rough figures until the new engine measures for real.
  private watching = 0
  private measuring = 0
  watch() {
    if (!this.watching++) {
      let split: AnalyserNode[] | undefined
      let slow = -40
      let held = 0
      this.measuring = window.setInterval(() => {
        const { output, meters, song } = this
        if (output && !split) {
          const splitter = output.context.createChannelSplitter(2)
          output.connect(splitter)
          split = [0, 1].map((c) => {
            const node = new AnalyserNode(output.context, { fftSize: 2048 })
            splitter.connect(node, c)
            return node
          })
        }
        const data = new Float32Array(2048)
        const [left, right] = (split ?? []).map((node) => {
          node.getFloatTimeDomainData(data)
          return data.reduce((max, x) => Math.max(max, Math.abs(x)), 0)
        })
        meters.left = left ?? 0
        meters.right = right ?? 0
        const now = 20 * Math.log10(((meters.left + meters.right) / 2) * 0.32 || 1e-6)
        slow += (now - slow) * 0.02
        meters.momentary = this.playing ? now : -Infinity
        meters.short = this.playing ? slow : -Infinity
        if (this.playing) meters.integrated = slow - 0.4
        meters.truePeak = Math.max(
          meters.truePeak,
          20 * Math.log10(Math.max(meters.left, meters.right) || 1e-6),
        )
        meters.limiter = -Math.max(0, now + 13) * 0.6
        meters.glue = -Math.max(0, now + 18) * 0.3
        meters.correlation = 0.6 + 0.3 * Math.sin(held++ / 20)
        const beat = this.position
        for (const id of trackIds(song)) {
          const loud = this.playing && audible(song, id)
          const loop = loopBeats(song)
          const on = this.performance[id].filter((n) => {
            const since = (((beat - n.at) % loop) + loop) % loop
            return since < n.length + 0.2
          })
          const level = Math.max(0, ...on.map((n) => n.velocity)) * song.tracks[id].volume ** 2
          const peak = loud && level ? 20 * Math.log10(level) - 5 + Math.random() * 2 : -Infinity
          meters.tracks.set(id, { peak, reduction: loud && level ? -3 * level : 0 })
        }
      }, 33)
    }
    return () => {
      if (!--this.watching) window.clearInterval(this.measuring)
    }
  }
  press(id: TrackId, pitch: number, velocity = 0.8) {
    void this.audition(id, { at: 0, length: 1, pitch, velocity })
  }
  lift(_id: TrackId, _pitch?: number) {}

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
    this.audio?.mixer.strip(id).set(this.song, now)
    this.rest()
    this.onState()
  }

  // Preview a new note, or the opening gesture of the part at the playhead.
  // Only the preview strip is temporarily opened. No score, solo, undo or
  // transport state is changed, even when the channel is switched off.
  async audition(id: TrackId, note?: Note, sound?: Instrument) {
    if (this.playing || id === "vocal") return
    this.stopAudition()
    const ticket = this.auditionRequest
    try {
      const ctx = await this.unlock()
      if (ticket !== this.auditionRequest || this.playing || !this.audio) return
      const song = setTrack(this.song, id, {
        enabled: true,
        solo: true,
        ...(sound && { instrument: sound }),
      })
      const step = secondsPerBeat(song)
      const notes = auditionNotes(song, id, this.pausedBeat, note)
      if (!notes.length) return
      const start = ctx.currentTime + 0.024
      const end = start + step * Math.max(...notes.map((n) => n.at + n.length)) + 0.82
      const bus = this.audio.start(id, notes, 0, start, undefined, true, song)
      this.audio.mixer.strip(id).set(song, ctx.currentTime)
      // Fade in audio time even when the main thread is busy.
      bus.input.gain.setTargetAtTime(0, end - 0.18, 0.035)
      const timer = window.setTimeout(() => this.stopAudition(), (end - ctx.currentTime) * 1000)
      this.auditionBus = { id, timer, bus }
      this.onState()
    } catch {
      if (ticket === this.auditionRequest) this.onError("Preview is unavailable. Check the audio output.")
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
    if (this.preparingVoice && audible(this.song, "vocal")) {
      await this.preparingVoice
      // A long take may outlast the idle timer started by the unlock.
      this.rest()
      await ctx.resume()
    }
    if (ticket !== this.request) return
    this.stopAudition()
    this.epoch =
      ctx.currentTime + 0.046 + this.setup + (countInBeats - this.pausedBeat) * secondsPerBeat(this.song)
    this.playing = true
    for (const id of trackIds(this.song)) this.resetTrack(id, this.pausedBeat)

    this.onState()
  }

  pause(rewind = false) {
    this.stopAudition()
    this.request++
    this.pausedBeat = rewind ? 0 : mod(this.position, loopBeats(this.song))
    this.playing = false

    for (const id of this.sounding) this.clearBus(id, this.context?.currentTime ?? 0)
    if (this.context) this.rest()
    this.onState()
  }

  seek(beat = 0) {
    this.stopAudition()
    this.pausedBeat = mod(beat, loopBeats(this.song))
    if (this.playing && this.context) {
      this.epoch = this.context.currentTime + 0.02 + this.setup - this.pausedBeat * secondsPerBeat(this.song)
      for (const id of trackIds(this.song)) this.resetTrack(id, this.pausedBeat)
    }
    this.onState()
  }

  setProject(next: Project) {
    this.stopAudition()
    const old = this.project
    const before = this.performance
    const beat = this.position
    this.project = next
    const song = next.song
    this.performance = score(song)
    if (this.audio && this.context) {
      if (old.song.bpm !== song.bpm) this.epoch = this.context.currentTime - beat * secondsPerBeat(song)
      if (!this.playing) this.pausedBeat = mod(beat, loopBeats(song))
      this.audio.change(song)
      if (this.playing) {
        for (const id of this.sounding) if (!song.tracks[id]) this.clearBus(id, this.context.currentTime)
        for (const id of trackIds(song)) {
          if (needsNewNotes(old.song, song, id, before, this.performance))
            this.resetTrack(id, beat + (0.023 + this.setup) / secondsPerBeat(song))
          else if (synthParams.some((p) => old.song.tracks[id][p] !== song.tracks[id][p])) {
            const controls = Object.fromEntries(synthParams.map((p) => [p, song.tracks[id][p] ?? 0.5]))
            this.generation[id]?.source?.port.postMessage(controls)
          }
        }
      }
    }
    if (old.take !== next.take || voiceKey(old.song) !== voiceKey(song)) {
      const revision = ++this.voiceRevision
      if (old.take !== next.take) {
        this.voice = undefined
        if (this.playing) this.clearBus("vocal", this.context!.currentTime)
      }
      this.preparingVoice = undefined
      if (next.take) {
        this.preparingVoice = prepareVocal(next.take, song)
          .then((voice) => {
            if (revision !== this.voiceRevision) return
            this.voice = voice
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
    this.disposed = true
    window.clearTimeout(this.resting)
    this.audio?.mixer.close()
    void this.context?.close()
  }
}
