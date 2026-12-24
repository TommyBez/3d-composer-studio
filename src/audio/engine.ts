import {
  audible,
  loopBeats,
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
import { restText } from "../music/bars.ts"
import { auditionNotes, score, type Score } from "../music/score.ts"
import { mod } from "../music/theory.ts"
import {
  assign,
  clockOf,
  finishingOf,
  globals,
  luggage,
  mixOf,
  modes,
  part,
  readMeters,
  type Answer,
  type Command,
  type Slots,
} from "./desk.ts"
import { house } from "./house.ts"
import { lapEvents, loadSynth, synthEvent } from "./instruments.ts"
import { silence, type Meters } from "./meters.ts"
import { loopVoice, prepareVocal, voiceKey, type Voice } from "./vocal.ts"

export { renderLoop } from "./bounce.ts"

// How far ahead of the clock the audio thread hears of something new, in
// seconds: in time for its next blocks, and too little to be noticed.
const notice = 0.02
// A voice that stops fades with this time constant, as the players of the desk
// do, and is gone after ninety milliseconds.
const fading = 0.006
const gone = 0.09
// What parts that repeat may keep in memory instead of playing them again.
const tape = 160e6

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

type Clip = { source: AudioBufferSourceNode; fade: GainNode }

export class Engine {
  context?: StudioContext
  // The desk, and the seconds a sound takes to cross it.
  private desk?: AudioWorkletNode
  private latency = 0
  private loading?: Promise<void>
  private project: Project
  private slots: Slots = new Map()
  // The parameters as the desk has them, and the tracks it is playing.
  private mix?: Float32Array
  private sounding = new Set<TrackId>()
  private voice?: Voice
  private voiceRevision = 0
  private preparingVoice?: Promise<void>
  private clips: Clip[] = []
  // Frame of the first beat of the song.
  private epoch = 0
  private pausedBeat = 0
  private request = 0
  private auditionRequest = 0
  // The last phrase that was tried. When it is over it may still be ringing, and
  // so may a track without keys among those that are played by hand.
  private preview?: { id: TrackId; sound?: Instrument; timer: number; over: boolean }
  private keys = new Map<TrackId, Set<number>>()
  private strokes = 0
  private waiting: Command[] = []
  private preparing = false
  private disposed = false
  private resting?: number
  private heard = false
  private unlocking = 0
  private watchers = 0
  private clicking = false
  playing = false
  performance: Score
  readonly meters: Meters = silence()
  onError: (message: string) => void = () => {}
  onState: () => void = () => {}

  constructor(project: Project) {
    this.project = { song: project.song }
    this.performance = score(project.song)
    assign(this.slots, project.song)
    if (project.take) this.setProject(project)
  }

  get song() {
    return this.project.song
  }
  private get now() {
    return Math.round(this.context!.currentTime * this.context!.sampleRate)
  }
  private get clock() {
    return clockOf(this.song, this.context!.sampleRate)
  }
  // The beat that crosses the desk at a time of the audio clock.
  private beatAt(seconds: number) {
    return Math.max(0, (seconds * this.context!.sampleRate - this.epoch) / this.clock.beat)
  }
  get position() {
    if (!this.playing || !this.context) return this.pausedBeat
    return this.beatAt(this.context.currentTime)
  }
  get audiblePosition() {
    if (!this.playing || !this.context) return this.pausedBeat
    return this.beatAt(this.context.currentTime - this.monitorDelay)
  }
  beatTime(beat: number) {
    return (this.epoch + beat * this.clock.beat) / this.context!.sampleRate
  }

  // What the speakers play, except for the clicks of the count-in.
  get output(): AudioNode | undefined {
    return this.desk
  }
  get monitorDelay() {
    return (this.context?.outputLatency || 0) + (this.context?.baseLatency || 0) + this.latency
  }

  // Everything that needs no gesture: compile the synthesizer and build the
  // desk on a suspended clock, so that the first click only has to start it.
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
      // Only now does anybody know at which rate the voice has to be.
      this.prepareVoice()
    }
    return this.context
  }

  private load() {
    const ctx = this.open()
    return (this.loading ??= loadSynth(ctx)
      .then((module) => (this.disposed ? undefined : this.connect(ctx, module)))
      .catch((e) => {
        this.loading = undefined
        throw e
      }))
  }

  // One node plays the whole song. It is ready when it says so.
  private connect(ctx: AudioContext, module: WebAssembly.Module) {
    return new Promise<void>((resolve, reject) => {
      const desk = new AudioWorkletNode(ctx, "composer-desk", {
        numberOfInputs: 2,
        outputChannelCount: [2],
        processorOptions: { module, players: this.crew, tape },
      })
      desk.connect(ctx.destination)
      desk.onprocessorerror = () => {
        desk.disconnect()
        const message = "The synthesizer stopped. Press play to start it again."
        if (this.desk !== desk) reject(new Error(message))
        else {
          this.lose()
          this.onError(message)
        }
      }
      desk.port.onmessage = ({ data: [name, value] }: MessageEvent<Answer>) => {
        if (name === "meters") readMeters(this.meters, value, this.slots)
        else if (name === "sounding") {
          this.heard = value
          if (!value) this.rest()
        } else {
          if (!this.disposed) this.desk = desk
          this.latency = value / ctx.sampleRate
          this.send([["measure", Number(this.watchers > 0)], this.transport, ...this.mixing()])
          resolve()
        }
      }
    })
  }

  // A desk that has failed never comes back: the next one starts from nothing.
  private lose() {
    this.desk = this.loading = this.mix = undefined
    this.heard = false
    this.sounding.clear()
    this.keys.clear()
    this.waiting = []
    this.pause()
  }

  private send(commands: Command[]) {
    if (commands.length) this.desk?.port.postMessage(commands, luggage(commands))
  }

  // Synthesizers that should be waiting: a seek starts all the parts while the
  // ones it interrupts are still fading.
  private get crew() {
    const parts = players(this.song)
    return parts + 2 + (this.playing ? 0 : parts)
  }

  // The parameters, if any of them has changed.
  private mixing(): Command[] {
    if (!this.desk) return []
    // Tracks that are switched off open for whoever tries them.
    const tried = new Map<TrackId, Song>()
    for (const id of this.keys.keys()) if (!audible(this.song, id)) tried.set(id, alone(this.song, id))
    if (this.preview) tried.set(this.preview.id, alone(this.song, this.preview.id, this.preview.sound))
    const mix = mixOf(this.song, this.slots, tried)
    if (this.clicking) mix[globals.click] = house.click
    // After the song an echo that feeds itself would never end.
    if (!this.playing) mix[globals.repeats] = Math.min(house.fading, mix[globals.repeats])
    if (this.mix?.every((value, i) => value === mix[i])) return []
    const immediate = !this.mix || this.context!.state === "suspended"
    this.mix = mix
    return [["mix", mix, Number(immediate)]]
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

  // Stop the audio clock a moment after the last tail has faded, even if there
  // is silence between one repeat of the echo and the next. Whoever keeps it
  // running calls here when done.
  private rest() {
    const { echo, answer } = finishingOf(this.song)
    window.clearTimeout(this.resting)
    this.resting = window.setTimeout(
      () => {
        const held = [...this.keys.values()].some((keys) => keys.size)
        if (this.playing || this.auditioning || held) return
        // A slow download of the synthesizer may outlast the timer.
        if (this.heard || this.context?.capturing || this.unlocking) return this.rest()
        this.keys.clear()
        this.preview = undefined
        this.send(this.mixing())
        void this.context?.suspend()
      },
      1000 * (1 + echo + answer),
    )
  }

  // Measure for as long as somebody looks. Returns how to stop.
  watch() {
    if (!this.watchers++) this.send([["measure", 1]])
    return () => {
      if (!--this.watchers) this.send([["measure", 0]])
    }
  }

  // Clicks on every beat of the speakers, never in an export.
  get metronome() {
    return this.clicking
  }
  set metronome(on: boolean) {
    this.clicking = on
    this.send(this.mixing())
  }

  get auditioning() {
    return this.preview?.over ? undefined : this.preview?.id
  }

  stopAudition() {
    this.auditionRequest++
    if (!this.preview) return
    const { id, timer, over } = this.preview
    this.preview = undefined
    window.clearTimeout(timer)
    this.send([["stop", this.slots.get(id)!, this.now], ...this.mixing()])
    this.rest()
    if (!over) this.onState()
  }

  // Preview a new note, or the opening gesture of the part at the playhead, also
  // with a sound that the track does not have yet. Only the channel of the
  // preview is temporarily opened. No score, solo, undo or transport state is
  // changed, even when the track is switched off.
  async audition(id: TrackId, note?: Note, sound?: Instrument) {
    if (this.playing || id === "vocal") return
    this.stopAudition()
    const ticket = this.auditionRequest
    try {
      const ctx = await this.unlock()
      if (ticket !== this.auditionRequest || this.playing || !this.desk) return
      const song = alone(this.song, id, sound)
      const notes = auditionNotes(song, id, this.pausedBeat, note)
      if (!notes.length) return
      const { beat } = this.clock
      const frame = this.now + Math.round(notice * ctx.sampleRate)
      const events = lapEvents(song, id, notes, 0, frame, beat)
      const seconds = secondsPerBeat(song) * Math.max(...notes.map((n) => n.at + n.length))
      // The last note is released in audio time, and then left to ring.
      const timer = window.setTimeout(() => this.finishAudition(), (notice + seconds + 0.65) * 1000)
      this.preview = { id, sound, timer, over: false }
      const mode = modes.replace
      this.send([...this.mixing(), part(this.slots.get(id)!, events, { frame, period: 0, beat, mode })])
      this.onState()
    } catch {
      if (ticket === this.auditionRequest) this.onError("Preview is unavailable. Check the audio output.")
    }
  }
  private finishAudition() {
    this.preview!.over = true
    this.rest()
    this.onState()
  }

  // Play a key of a track by hand, for as long as it is held, whether the song
  // is playing or not and even if the track is switched off.
  press(id: TrackId, pitch: number, velocity = 0.8) {
    if (id === "vocal") return
    this.keys.set(id, (this.keys.get(id) ?? new Set()).add(pitch))
    // No two strokes are the same, as in a score.
    const note = { at: this.strokes++, length: 1, pitch, velocity }
    const key = synthEvent(this.song.tracks[id], note, 0, 0, 0, 0)
    const touch = [key.attack, key.release, key.touch, key.motion]
    this.byHand([
      ...this.mixing(),
      ["press", this.slots.get(id)!, key.id, pitch, velocity, key.seed, ...touch],
    ])
  }
  lift(id: TrackId, pitch?: number) {
    const keys = this.keys.get(id)
    if (!keys) return
    if (pitch === undefined) keys.clear()
    else keys.delete(pitch)
    this.byHand([["lift", this.slots.get(id)!, pitch ?? allKeys]])
    this.rest()
  }
  // Keys wait for the clock to start, and never overtake each other.
  private byHand(commands: Command[]) {
    this.waiting.push(...commands)
    const play = () => {
      this.send(this.waiting)
      this.waiting = []
    }
    if (this.desk && this.context?.state === "running") return play()
    this.unlock().then(play, () => {
      this.waiting = []
      this.onError("The keyboard is unavailable. Check the audio output.")
    })
  }

  // What a track plays from this frame on: something new, or an edited part that
  // goes on with the notes already sounding `before`.
  private perform(id: TrackId, frame: number, before?: Note[]): Command[] {
    const slot = this.slots.get(id)!
    if (id === "vocal") return [...this.hush(frame), ...this.sing(frame)]
    const { lap, beat } = this.clock
    const from = (frame - this.epoch) / beat
    const events = lapEvents(this.song, id, this.performance[id], from, this.epoch, beat, before)
    if (!events.length) return this.quit(id, frame)
    this.sounding.add(id)
    const mode = before ? modes.blend : modes.replace
    return [part(slot, events, { frame, period: lap, beat, mode })]
  }
  private quit(id: TrackId, frame: number): Command[] {
    if (id === "vocal") return this.hush(frame)
    return this.sounding.delete(id) ? [["stop", this.slots.get(id)!, frame]] : []
  }

  // The recorded voice and its key enter the desk as a loop of whole frames.
  private sing(frame: number): Command[] {
    const { voice, desk } = this
    const ctx = this.context!
    if (!voice || !desk || !audible(this.song, "vocal")) return []
    const { lap } = this.clock
    const { audio, key } = loopVoice(voice, this.song, lap)
    this.clips = [audio, key].map((buffer, input) => {
      const source = ctx.createBufferSource()
      const fade = ctx.createGain()
      source.buffer = buffer
      source.loop = true
      source.connect(fade).connect(desk, 0, input)
      source.start(frame / ctx.sampleRate, mod(frame - this.epoch, lap) / ctx.sampleRate)
      return { source, fade }
    })
    return [["voice", this.slots.get("vocal")!, frame, 1]]
  }
  private hush(frame: number): Command[] {
    if (!this.clips.length) return []
    const at = frame / this.context!.sampleRate
    for (const { source, fade } of this.clips) {
      fade.gain.setTargetAtTime(0, at, fading)
      source.stop(at + gone)
      source.onended = () => fade.disconnect()
    }
    this.clips = []
    return [["voice", this.slots.get("vocal")!, frame, 0]]
  }

  // Move the song so that this frame plays this beat, and start every track.
  private start(frame: number, beat: number) {
    this.epoch = frame - Math.round(beat * this.clock.beat)
    this.send([
      ...this.mixing(),
      this.transport,
      ...trackIds(this.song).flatMap((id) => this.perform(id, frame)),
    ])
  }
  private get transport(): Command {
    const { lap, beat } = this.clock
    return ["transport", this.epoch, lap, beat, Number(this.playing)]
  }
  // A large arrangement takes longer to write down.
  private get soon() {
    const seconds = notice + 0.0005 * this.slots.size
    return this.now + Math.round(seconds * this.context!.sampleRate)
  }

  async play(countInBeats = 0) {
    if (this.playing) return
    this.stopAudition()
    const ticket = ++this.request
    const unlocked = this.unlock()
    const sings = !!this.project.take && audible(this.song, "vocal")
    // With the desk ready the music leaves at once. After an answer it would
    // have to wait for the page to draw itself around a new song.
    if (!this.desk || sings) {
      const ctx = await unlocked
      if (sings) {
        await this.preparingVoice
        // A long take may outlast the idle timer started by the unlock.
        this.rest()
        await ctx.resume()
      }
      if (ticket !== this.request || !this.desk) return
      this.stopAudition()
    }
    this.playing = true
    this.send([["meters_reset"]])
    this.start(this.soon + Math.round(countInBeats * this.clock.beat), this.pausedBeat)
    this.onState()
    try {
      await unlocked
    } catch (e) {
      this.pause()
      throw e
    }
  }

  pause(rewind = false) {
    this.stopAudition()
    this.request++
    this.pausedBeat = rewind ? 0 : mod(this.position, loopBeats(this.song))
    this.playing = false
    if (this.context) {
      const { now } = this
      this.send([
        this.transport,
        ...this.mixing(),
        ...this.hush(now),
        ...[...this.sounding].flatMap((id) => this.quit(id, now)),
      ])
      this.rest()
    }
    this.onState()
  }

  seek(beat = 0) {
    this.stopAudition()
    this.pausedBeat = mod(beat, loopBeats(this.song))
    if (this.playing) this.start(this.soon, this.pausedBeat)
    this.onState()
  }

  setProject(next: Project) {
    this.stopAudition()
    const old = this.project
    const before = this.performance
    const beat = mod(this.position, loopBeats(old.song))
    const { song } = next
    const commands: Command[] = []
    for (const [id, slot] of this.slots) {
      if (song.tracks[id]) continue
      this.sounding.delete(id)
      this.keys.delete(id)
      if (this.context) commands.push(["stop", slot, this.now])
    }
    this.project = next
    this.performance = score(song)
    assign(this.slots, song)
    if (!this.playing) this.pausedBeat = mod(beat, loopBeats(song))
    if (this.context) {
      if (players(song) > players(old.song)) commands.push(["reserve", this.crew])
      const moved = old.song.bpm !== song.bpm || loopBeats(old.song) !== loopBeats(song)
      if (moved) {
        this.epoch = this.now - Math.round(beat * this.clock.beat)
        commands.push(this.transport)
      }
      commands.push(...this.mixing())
      const frame = this.soon
      for (const id of this.playing ? trackIds(song) : [])
        if (moved || starts(old.song, song, id)) commands.push(...this.perform(id, frame))
        else if (edited(old.song, song, id, before, this.performance))
          commands.push(...this.perform(id, frame, before[id]))
      this.send(commands)
    }
    if (old.take !== next.take || voiceKey(old.song) !== voiceKey(song)) {
      if (old.take !== next.take) {
        this.voice = undefined
        if (this.context) this.send(this.hush(this.now))
      }
      this.prepareVoice()
    }
  }

  private prepareVoice() {
    const { take, song } = this.project
    const revision = ++this.voiceRevision
    this.preparingVoice =
      take &&
      prepareVocal(take, song, this.context?.sampleRate)
        .then((voice) => {
          if (revision !== this.voiceRevision) return
          this.voice = voice
          if (this.playing) this.send(this.perform("vocal", this.soon))
        })
        .catch((e) => {
          if (revision === this.voiceRevision) this.onError(e.message)
        })
  }

  countIn(at: number, accent: boolean) {
    const ctx = this.context!
    // Clicks do not cross the desk. Delay them by the same amount.
    at += this.latency
    const tone = ctx.createOscillator(),
      envelope = ctx.createGain()
    tone.frequency.value = accent ? 1320 : 880
    envelope.gain.setValueAtTime(house.click, at)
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
    this.send([["close"]])
    this.desk = undefined
    void this.context?.close()
  }
}

// Every key of a track.
const allKeys = 255

const players = (song: Song) => trackIds(song).filter((id) => audible(song, id)).length

// The song with a single track, perhaps with another sound.
const alone = (song: Song, id: TrackId, instrument = song.tracks[id].instrument) =>
  setTrack(song, id, { enabled: true, solo: true, instrument })

// A track that comes in, or changes instrument, starts afresh. The voice does
// it by itself when its new sound is ready.
function starts(old: Song, song: Song, id: TrackId) {
  const known = old.tracks[id]
  if (!known || audible(old, id) !== audible(song, id)) return true
  if (id === "vocal") return restText(old, id) !== restText(song, id)
  return known.instrument !== song.tracks[id].instrument
}
// Whatever changes the music, from the chords to another player, shows in the
// notes. The rest is how they are played.
const edited = (old: Song, song: Song, id: TrackId, before: Score, after: Score) =>
  id !== "vocal" &&
  (!sameNotes(before[id], after[id]) ||
    synthParams.some((param) => old.tracks[id][param] !== song.tracks[id][param]))
