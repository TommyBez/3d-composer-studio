import type { Engine } from "../audio/engine.ts"
import type { CaptureTarget } from "../music/edits.ts"
import {
  loopBeats,
  secondsPerBeat,
  type Note,
  type PianoPattern,
  type Song,
  type Take,
} from "../music/session.ts"
import { songOf, type Section } from "../music/section.ts"
import { clamp, mod } from "../music/theory.ts"
import { PitchDetector } from "pitchy"
import { captureWindow, connectMic, intensity, prepareRecording, SpeechGate, type Chunk } from "./input.ts"
import { quantize, type MelodyTrack } from "./melody.ts"
import { pianoPattern } from "./rhythm.ts"
import { analysePhrase } from "./analysis.ts"
import { TakeMonitor, placeInLoop } from "./monitor.ts"
import type { Listener, Transcript } from "./service.ts"

type Recording = {
  start: number
  downbeat?: number
  duration: number
  offset: number
  chunks: Chunk[]
  clicks: OscillatorNode[]
  pending?: Chunk[]
  rolling: boolean
  monitor: TakeMonitor
  target: CaptureTarget
  // The bars that are being sung, and the song as if there were no others.
  lap: Section
  song: Song
}
type Callbacks = {
  changed: () => void
  error: (message: string) => void
  phrase: (data: Float32Array, rate: number, endAt: number, heard?: Promise<Transcript>) => void
  // Optional head start while listening. It may not change the session.
  listen?: (rate: number, signal: AbortSignal) => Listener
  // What was heard after that moment, on the clock of the audio, is not speech.
  cancelSpeech: (after: number) => void
  // Until the song can be written: another recording may have begun meanwhile.
  unlocked: (signal: AbortSignal) => Promise<void>
  // What has been recorded, and the bars it belongs to, if not to all of them.
  // A voice takes a while to join the one of the song.
  take: (take: Take, signal: AbortSignal, section?: Section) => void | Promise<void>
  piano: (phrase: PianoPattern, section?: Section) => void
  melody: (target: MelodyTrack, notes: Note[], section?: Section) => void
}

// Some audio devices work at four times the usual rate. A voice has nothing up
// there, and would weigh four times as much.
const highestRate = 96000
const usualRate = 48000
async function resampled(data: Float32Array, from: number, to: number) {
  const context = new OfflineAudioContext(1, Math.max(1, Math.round((data.length * to) / from)), to)
  const source = context.createBufferSource()
  source.buffer = context.createBuffer(1, data.length, from)
  source.buffer.getChannelData(0).set(data)
  source.connect(context.destination)
  source.start()
  return (await context.startRendering()).getChannelData(0)
}

// A take can start on any beat. Rotate it back to the timeline's origin so
// that the singer always hears the same chords underneath on the next lap.
function align(take: Float32Array, offset: number, beats: number) {
  const pos = Math.round((take.length * offset) / beats)
  if (!pos) return take
  const aligned = new Float32Array(take.length)
  aligned.set(take.subarray(0, take.length - pos), pos)
  aligned.set(take.subarray(take.length - pos))
  return aligned
}

export class Recorder {
  listening = false
  opening = false
  recording?: Recording
  level = 0
  get pitch() {
    return this.recording?.monitor.pitch ?? ""
  }
  get preview() {
    const part = this.recording?.monitor.part
    return part?.notes.length ? part : undefined
  }
  private release?: () => void
  private gate?: SpeechGate
  private revision = 0
  private callbacks: Callbacks
  private engine: Engine
  private detector?: PitchDetector<Float32Array>
  private window = new Float32Array(2048)
  // What has been recorded and is not in the song yet, one beside the other.
  private arrivals = new Map<AbortController, CaptureTarget>()
  private recent: Chunk[] = []
  private live?: {
    controller: AbortController
    listener: Listener
    words?: Promise<Transcript>
    lastSound: number
  }

  constructor(engine: Engine, callbacks: Callbacks) {
    this.callbacks = callbacks
    this.engine = engine
  }

  // What is being done with it.
  get task() {
    const targets = [...this.arrivals.values()]
    if (targets.some((target) => target !== "vocal")) return "Finding the notes…"
    return targets.length ? "Preparing the voice…" : ""
  }
  get status() {
    const rec = this.recording
    if (!rec) return undefined
    const elapsed = (this.engine.context?.currentTime ?? 0) - rec.start
    return {
      count: elapsed < 0 ? Math.min(4, Math.ceil(-elapsed / secondsPerBeat(rec.song))) : 0,
      progress: clamp(elapsed / rec.duration, 0, 1),
      remaining: Math.ceil(rec.duration - Math.max(0, elapsed)),
      target: rec.target,
    }
  }

  private async open() {
    if (this.release) return true
    if (this.opening) return false
    const revision = ++this.revision
    this.opening = true
    this.callbacks.changed()
    try {
      const ctx = await this.engine.unlock()
      if (revision !== this.revision) return false
      this.gate = new SpeechGate(ctx.sampleRate)
      const release = await connectMic(
        ctx,
        this.engine.output,
        (chunk) => this.input(chunk),
        () => {
          this.cancel()
          this.callbacks.error("Microphone disconnected.")
        },
      )
      if (revision !== this.revision) {
        release()
        return false
      }
      this.release = release
      return true
    } catch (error) {
      if (revision !== this.revision) return false
      const code = error instanceof Error ? error.name : ""
      const message =
        code === "NotAllowedError"
          ? "Microphone blocked. Allow access in the site settings."
          : code === "NotFoundError"
            ? "No microphone connected."
            : "The microphone could not be opened. You can import an audio file."
      this.callbacks.error(message)
      return false
    } finally {
      if (revision === this.revision) {
        this.opening = false
        this.callbacks.changed()
      }
    }
  }

  // Send a phrase while it is spoken, and ask for its words during the silence
  // that confirms its end. Nothing is done with them until then, and if the
  // voice resumes the whole phrase is sent again.
  private follow(gate: SpeechGate, chunk: Chunk, rate: number) {
    // What seemed a voice may also turn out to be the music, or part of what was
    // sent may have been corrected since.
    if (!gate.voiced || chunk.corrected || (this.live?.words && !gate.pausing)) this.forget()
    if (!gate.voiced || this.live?.words) return
    if (this.live) this.live.listener.push(chunk.samples)
    else if (this.callbacks.listen) {
      const controller = new AbortController()
      const listener = this.callbacks.listen(rate, controller.signal)
      listener.push(gate.heard())
      this.live = { controller, listener, lastSound: 0 }
    }
    if (this.live && gate.pausing) {
      this.live.words = this.live.listener.finish()
      this.live.words.catch(() => {})
      this.live.lastSound = gate.lastSound
    }
  }
  private forget() {
    this.live?.controller.abort()
    this.live = undefined
  }
  private commit(gate: SpeechGate, samples: Float32Array, rate: number, endAt: number, last?: Chunk) {
    // The longest phrases may be cut on the very chunk where the voice resumes.
    // Their last sound may also turn out to be music: the words are still right.
    if (last?.corrected || (this.live?.words && this.live.lastSound < gate.lastSound)) this.forget()
    const live = this.live
    this.live = undefined
    if (live && !live.words && last) live.listener.push(last.samples)
    this.callbacks.phrase(samples, rate, endAt, live?.words ?? live?.listener.finish())
  }

  private close() {
    this.forget()
    ++this.revision
    this.release?.()
    this.release = undefined
    this.gate = undefined
    this.recent = []
    this.level = 0
    this.opening = false
  }

  async toggleListening() {
    if (this.recording || this.opening) {
      this.cancel()
      return
    }
    if (this.listening) {
      const gate = this.gate!
      const phrase = gate.flush()
      this.listening = false
      if (phrase) this.commit(gate, phrase, this.engine.context!.sampleRate, this.engine.context!.currentTime)
      this.close()
    } else {
      this.listening = await this.open()
    }
    this.callbacks.changed()
  }

  private input(chunk: Chunk) {
    const rate = this.engine.context!.sampleRate
    const rms = intensity(chunk.samples)
    this.level = Math.max(this.level * 0.83, Math.min(1, Math.sqrt(rms) * 2.65))
    const rec = this.recording
    if (rec) {
      // Some devices report zero output latency until the audio pipeline
      // has warmed up. Follow it through the count-in, never during a take.
      if (rec.downbeat !== undefined) rec.start = rec.downbeat + this.engine.monitorDelay
      if (rec.pending && chunk.at < rec.start) {
        this.checkEarlyStart(rec, chunk, rate)
        if (!rec.pending) return
      }
      if (chunk.at + chunk.samples.length / rate <= rec.start) return
      rec.pending = undefined
      rec.downbeat = undefined
      rec.chunks.push(chunk)
      rec.monitor.push(chunk, rec.song, rec.start, rec.offset)
      if (chunk.at + chunk.samples.length / rate >= rec.start + rec.duration) this.finish()
    } else if (this.listening && this.gate) {
      const gate = this.gate
      this.recent.push(chunk)
      while (this.recent.length > 1 && chunk.at - this.recent[0].at > 16) this.recent.shift()
      const samples = gate.push(chunk)
      if (samples) this.commit(gate, samples, rate, chunk.at + chunk.samples.length / rate, chunk)
      else this.follow(gate, chunk, rate)
    }
  }

  // Someone may start singing as soon as they ask to record. A short pitched
  // onset during the model response or count-in takes precedence over clicks.
  // This is only armed by an explicit record action while already listening.
  private checkEarlyStart(rec: Recording, chunk: Chunk, rate: number) {
    const pending = rec.pending!
    pending.push(chunk)
    if (pending.length < 6) return
    const window = pending.slice(-6)
    // Music not yet removed from the microphone is no one singing.
    if (window.some((c) => (c.level ?? intensity(c.samples)) < Math.max(0.006, c.masking ?? 0))) return
    for (const { samples } of window.slice(-2)) {
      const latest = samples.subarray(-this.window.length)
      this.window.copyWithin(0, latest.length)
      this.window.set(latest, this.window.length - latest.length)
    }
    this.detector ??= PitchDetector.forFloat32Array(2048)
    const [pitch, clarity] = this.detector.findPitch(this.window, rate)
    if (clarity < 0.77 || pitch < 72 || pitch > 950) return
    for (const click of rec.clicks) click.stop()
    rec.clicks = []
    rec.start = window[0].at - 0.035
    rec.downbeat = undefined
    rec.chunks = pending.slice(-8)
    rec.pending = undefined
    if (rec.rolling) {
      const position =
        (rec.start - this.engine.monitorDelay - this.engine.beatTime(0)) / secondsPerBeat(rec.song)
      rec.offset = mod(Math.round(position * 4) / 4, loopBeats(rec.song))
    } else {
      rec.offset = 0
      this.engine.seek(
        rec.lap.from +
          Math.max(0, this.engine.context!.currentTime + this.engine.monitorDelay - rec.start) /
            secondsPerBeat(rec.song),
      )
    }
    for (const captured of rec.chunks) rec.monitor.push(captured, rec.song, rec.start, rec.offset)
    this.callbacks.changed()
  }

  async begin(target: CaptureTarget, afterPhrase?: number) {
    if (this.recording || !(await this.open())) return
    this.gate?.reset()
    this.forget()
    if (afterPhrase !== undefined) this.callbacks.cancelSpeech(afterPhrase)
    const ticket = this.revision
    try {
      const rolling = this.engine.playing
      // Nobody sings along with the part that is about to go.
      this.engine.withhold(target)
      if (!rolling || this.engine.away) this.engine.seek(this.engine.home)
      if (!rolling) await this.engine.play(4)
      if (ticket !== this.revision) return
      const { lap } = this.engine
      const song = songOf(this.engine.song, lap)
      const step = secondsPerBeat(song)
      const beat = rolling ? Math.ceil(this.engine.elapsed + 0.03 / step) + 4 : 0
      const downbeat = this.engine.beatTime(beat)
      // Input is timestamped when received. Align it with the downbeat the
      // musician hears, accounting for output buffering on the current device.
      const start = downbeat + this.engine.monitorDelay
      const clicks = Array.from({ length: 4 }, (_, i) =>
        this.engine.countIn(downbeat - (4 - i) * step, i === 0),
      )
      this.window.fill(0)
      const carry = this.listening && afterPhrase !== undefined
      const rec: Recording = {
        start,
        downbeat,
        duration: loopBeats(song) * step,
        offset: mod(beat, loopBeats(song)),
        target,
        chunks: [],
        clicks,
        lap,
        song,
        rolling,
        pending: carry ? [] : undefined,
        monitor: new TakeMonitor(target, this.engine.context!.sampleRate, lap.from),
      }
      this.recording = rec
      if (carry)
        for (const chunk of this.recent) {
          if (chunk.at < afterPhrase - 0.14) continue
          if (rec.pending) this.checkEarlyStart(rec, chunk, this.engine.context!.sampleRate)
          else {
            rec.chunks.push(chunk)
            rec.monitor.push(chunk, rec.song, rec.start, rec.offset)
          }
        }
      this.recent = []
      this.callbacks.changed()
    } catch {
      this.cancel()
      this.callbacks.error("Recording could not start.")
    }
  }

  finish() {
    const rec = this.recording
    if (!rec) return
    this.endRecording()
    if (!rec.chunks.length) {
      if (!rec.rolling) this.engine.pause(true)
      this.engine.withhold()
      return
    }
    const rate = this.engine.context!.sampleRate
    const samples = captureWindow(rec.chunks, rate, rec.start, rec.duration)
    // The old part comes back only if there is nothing to take its place.
    void this.insert(samples, rate, rec.target, rec.offset, rec.lap).finally(() => {
      if (!this.recording) this.engine.withhold()
    })
  }

  async insert(data: Float32Array, rate: number, target: CaptureTarget, offset = 0, lap?: Section) {
    const controller = new AbortController()
    const { signal } = controller
    this.arrivals.set(controller, target)
    this.callbacks.changed()
    try {
      const { song: whole } = this.engine
      const song = lap ? songOf(whole, lap) : whole
      const section = song === whole ? undefined : lap
      const beats = loopBeats(song)
      if (rate > highestRate) {
        data = await resampled(data, rate, usualRate)
        rate = usualRate
      }
      const length = Math.round(beats * secondsPerBeat(song) * rate)
      const samples = new Float32Array(length)
      samples.set(data.subarray(0, length))
      const clean = prepareRecording(samples, rate)
      if (target === "vocal") {
        const sung = { samples: align(clean, offset, beats), sampleRate: rate, bpm: song.bpm, beats }
        await this.callbacks.take(sung, signal, section)
        return
      }
      const { notes: raw, strikes } = await analysePhrase(clean, rate, signal)
      await this.callbacks.unlocked(signal)
      if (signal.aborted) return
      if (target === "piano") {
        const chords = pianoPattern(strikes, song, offset)
        if (chords) {
          this.callbacks.piano(chords, section)
          return
        }
      }
      const notes = quantize(raw, song, target)
      if (!notes.length) throw new Error("No steady notes detected. Try humming closer to the microphone.")
      this.callbacks.melody(target, placeInLoop(notes, offset, beats), section)
    } catch (error) {
      if (!signal.aborted) this.callbacks.error(error instanceof Error ? error.message : "Invalid recording.")
    } finally {
      this.arrivals.delete(controller)
      this.callbacks.changed()
    }
  }
  dropArrivals() {
    if (!this.arrivals.size) return
    for (const controller of this.arrivals.keys()) controller.abort()
    this.arrivals.clear()
    // Nothing takes the place of the old part any more.
    if (!this.recording) this.engine.withhold()
  }

  private endRecording() {
    this.recording?.clicks.forEach((tone) => tone.stop())
    this.recording = undefined
    this.gate?.reset()
    this.forget()
    if (!this.listening) this.close()
    this.callbacks.changed()
  }

  // The recording, or the microphone. What has been recorded before, and asked
  // before, goes on.
  cancel(keepListening = false) {
    if (this.recording && !this.recording.rolling) this.engine.pause(true)
    this.recent = []
    if (!keepListening) this.listening = false
    this.endRecording()
    this.engine.withhold()
  }
  reset() {
    this.dropArrivals()
    this.cancel()
  }
}
