import { Engine, renderLoop } from "./audio/engine.ts"
import { asWave } from "./audio/encoding.ts"
import { encodeMidi } from "./audio/midi.ts"
import { maxFile, named, parseProject, projectText, saveProject } from "./music/project.ts"
import { exampleSong, type ExampleName } from "./music/examples.ts"
import {
  addTrack,
  session,
  setTrack,
  trackName,
  audible,
  trackIds,
  loopBeats,
  isNewProject,
  roleOf,
  type Project,
  type TrackId,
  type Channel,
  type Instrument,
  type Master,
  type PianoPattern,
  type PlayedRole,
  type Song,
  type Style,
  type Note,
  type Take,
} from "./music/session.ts"
import {
  applyEdits,
  applyStyle,
  changeSound,
  describe,
  dropTrack,
  limits,
  scoreError,
  type Control,
  type CaptureTarget,
} from "./music/edits.ts"
import { Recorder } from "./voice/recorder.ts"
import {
  generate,
  modelStatus,
  listen,
  recognize,
  type ModelStatus,
  type Inference,
  type Transcript,
  type AudioPhrase,
} from "./voice/service.ts"
import { pianoPattern } from "./voice/rhythm.ts"
import { quantize, type MelodyTrack } from "./voice/melody.ts"
import { analysePhrase, evidence, type Articulation } from "./voice/analysis.ts"
import { noteName, plural } from "./music/theory.ts"

export type LogEntry = {
  text: string
  changes: string[]
  at: number
  source: "voice" | "text" | "record"
  state?: string
  inference?: Inference
  transcript?: Transcript
  rejected?: string[]
  error?: string
  audioSeconds?: number
}
type Notice = { message: string; error?: boolean; detail?: string }
type Download = "wav" | "midi" | "project" | "video"

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = name
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 4000)
}

function message(error: unknown) {
  return error instanceof Error ? error.message : "The operation failed."
}

export class Studio {
  project: Project
  engine: Engine
  recorder: Recorder
  models: ModelStatus = { speech: false }
  notice?: Notice
  working = ""
  // Whether the project in this browser is up to date.
  saved: "saved" | "saving" | "failed" = "saved"
  exporting = false
  progress?: number
  private exportController?: AbortController
  history: LogEntry[] = []
  previous: Project[] = []
  future: Project[] = []
  projection = false
  private last?: TrackId
  private lastEdit?: { key: string; time: number }
  private controller = new AbortController()
  private tasks = Promise.resolve()
  private hide?: number
  private toSave?: number
  private listeners = new Set<() => void>()
  private ready: Promise<void>

  constructor(initial?: Project) {
    this.project = initial ?? { song: session() }
    this.engine = new Engine(this.project)
    this.engine.onState = this.changed
    this.engine.onError = this.error
    this.recorder = new Recorder(this.engine, {
      changed: this.changed,
      error: this.error,
      phrase: (samples, rate, endAt, heard) =>
        this.enqueue((signal) => this.spoken(samples, rate, endAt, signal, heard)),
      listen: this.hear,
      cancelSpeech: () => this.abortCommands(),
      melody: this.insertMelody,
      piano: this.insertPiano,
      take: this.insertTake,
    })
    this.ready = modelStatus().then((status) => {
      this.models = status
      this.changed()
    })
    const idle = window.requestIdleCallback ?? ((run: () => void) => window.setTimeout(run, 200))
    idle(() => this.engine.prepare())
    window.addEventListener("pagehide", this.pageHidden)
    window.addEventListener("keydown", this.shortcuts)
    document.addEventListener("fullscreenchange", this.syncFullscreen)
  }

  get song() {
    return this.project.song
  }
  get locked() {
    return !!this.recorder.recording
  }
  get playing() {
    return this.engine.playing
  }
  get isNew() {
    return isNewProject(this.project)
  }
  get hasSound() {
    return trackIds(this.song).some((id) =>
      id === "vocal" ? this.project.take && audible(this.song, id) : this.engine.performance[id].length > 0,
    )
  }
  changed = () => this.listeners.forEach((listener) => listener())
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  notify = (message: string, detail?: string, error = false) => {
    clearTimeout(this.hide)
    this.notice = { message, detail, error }
    this.hide = window.setTimeout(
      () => {
        this.notice = undefined
        this.changed()
      },
      error ? 5800 : 2900,
    )
    this.changed()
  }
  error = (message: string) => this.notify(message, undefined, true)

  private pageHidden = () => {
    this.cancelExport()
    this.abortCommands()
    this.recorder.cancel()
    this.engine.pause()
    if (this.toSave) this.save()
  }
  private save = () => {
    clearTimeout(this.toSave)
    this.toSave = undefined
    const { project } = this
    saveProject(project).then(
      () => {
        if (project !== this.project) return
        this.saved = "saved"
        this.changed()
      },
      () => {
        this.saved = "failed"
        this.error("Local saving is unavailable. Download the project to keep it.")
      },
    )
  }
  private update(next: Project) {
    this.project = next
    this.engine.setProject(next)
    window.clearTimeout(this.toSave)
    this.saved = "saving"
    this.toSave = window.setTimeout(this.save, 250)
    this.changed()
  }
  commit(next: Project, mergeKey?: string) {
    if (this.locked) {
      this.error("Finish recording before changing the song.")
      return
    }
    const now = performance.now()
    const merge = this.lastEdit && this.lastEdit.key === mergeKey && now - this.lastEdit.time < 550
    if (!merge) this.previous = [...this.previous.slice(-39), this.project]
    this.lastEdit = mergeKey ? { key: mergeKey, time: now } : undefined
    this.future = []
    this.update(next)
  }
  edit(patch: Partial<Song>, mergeKey?: string) {
    this.commit({ ...this.project, song: { ...this.song, ...patch } }, mergeKey)
  }
  rename(name: string) {
    const { name: _, ...project } = this.project
    this.commit({ ...project, ...named(name) }, "name")
  }
  // The finishing of the mix. An undefined value returns to the usual one.
  master(patch: Master, mergeKey?: string) {
    const entries = Object.entries({ ...this.song.master, ...patch }).filter(
      ([, value]) => value !== undefined,
    )
    this.edit({ master: entries.length ? Object.fromEntries(entries) : undefined }, mergeKey)
  }
  setMetronome(on: boolean) {
    this.engine.metronome = on
    this.changed()
  }
  track(id: TrackId, patch: Partial<Channel>, mergeKey?: string) {
    if (id === "vocal" && patch.enabled && !this.project.take) {
      void this.recorder.begin("vocal")
      return
    }
    // A panel may still show a track that has just been removed.
    if (!Object.hasOwn(this.song.tracks, id)) return
    this.last = id
    if (patch.instrument) patch = { ...changeSound(this.song, id, patch.instrument), ...patch }
    this.commit({ ...this.project, song: setTrack(this.song, id, patch) }, mergeKey)
  }
  addTrack(role: PlayedRole, sound?: Instrument): TrackId | undefined {
    try {
      const { song, id } = addTrack(this.song, role, sound && { instrument: sound })
      this.commit({ ...this.project, song })
      if (this.locked) return
      this.last = id
      return id
    } catch (e) {
      this.error(message(e))
    }
  }
  // The same player once more, with the same part and settings.
  duplicateTrack(id: TrackId): TrackId | undefined {
    const role = roleOf(id)
    if (role === "vocal" || !Object.hasOwn(this.song.tracks, id)) return
    // A part that is only named, without a value, would still replace the others.
    const settings = Object.entries(this.song.tracks[id]).filter(([, value]) => value !== undefined)
    try {
      const { song, id: copy } = addTrack(this.song, role, Object.fromEntries(settings))
      this.commit({ ...this.project, song })
      if (this.locked) return
      this.last = copy
      return copy
    } catch (e) {
      this.error(message(e))
    }
  }
  removeTrack(id: TrackId) {
    if (!Object.hasOwn(this.song.tracks, id)) return
    if (this.last === id) this.last = undefined
    this.commit({ ...this.project, song: dropTrack(this.song, id) })
  }
  applyStyle(style: Style) {
    this.commit({ ...this.project, song: applyStyle(this.song, style) })
  }
  removeTake() {
    const { take: _, ...project } = this.project
    this.commit({ ...project, song: setTrack(this.song, "vocal", { enabled: false }) })
    this.notify("Recording removed")
  }
  undo = (redo = false) => {
    if (this.locked) return
    const from = redo ? this.future : this.previous
    const to = redo ? this.previous : this.future
    const target = from.pop()
    if (!target) return
    this.abortCommands()
    to.push(this.project)
    this.lastEdit = undefined
    this.update(target)
    this.notify(redo ? "Change restored" : "Change undone")
  }
  private replaceProject(project: Project) {
    this.recorder.cancel()
    this.history = []
    this.engine.pause(true)
    this.last = undefined
    this.commit(project)
  }
  newSession = () => {
    this.replaceProject({ song: session() })
    this.notify("New session", "Add the first instrument with your voice or the mixer.")
  }
  example = (name: ExampleName = "Disco") => {
    this.replaceProject({ song: exampleSong(name) })
    this.notify(name + " · " + this.song.bpm + " BPM", this.song.progression.join(" · "))
    void this.play()
  }

  async play() {
    try {
      await this.engine.play()
    } catch {
      this.error("Audio is unavailable. Check the output and try again.")
    }
  }
  toggle = () => {
    if (this.locked) {
      this.recorder.finish()
      return
    }
    if (this.playing) this.engine.pause()
    else if (!this.hasSound)
      this.notify(
        this.isNew ? "Empty session" : "No audible tracks",
        this.isNew ? "Try “add some disco chords”." : "Turn on a track with the mixer or your voice.",
      )
    else void this.play()
  }

  private syncFullscreen = () => {
    // Fullscreen entry can finish after a second press of F or Escape.
    // Honour the most recent request instead of hiding the controls again.
    if (document.fullscreenElement) {
      if (!this.projection) void document.exitFullscreen().catch(() => {})
    } else if (this.projection) {
      this.projection = false
      this.changed()
    }
  }
  toggleProjection = () => {
    this.projection = !this.projection
    if (this.projection) void document.documentElement.requestFullscreen?.().catch(() => {})
    else if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    this.changed()
  }

  private shortcuts = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat || event.isComposing) return
    const el = event.target as HTMLElement
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) || el.isContentEditable) return
    const key = event.key.toLowerCase()
    if (event.metaKey || event.ctrlKey) {
      if (key === "z") {
        event.preventDefault()
        this.undo(event.shiftKey)
      }
      return
    }
    if (event.altKey) return
    if (key === "escape") {
      if (this.recorder.listening || this.locked || this.recorder.opening) this.recorder.cancel()
      else if (this.working) this.abortCommands()
      else if (this.projection) this.toggleProjection()
      return
    }
    if (key === " " && el.tagName === "BUTTON") return
    if (key === " ") this.toggle()
    else if (key === "m") void this.listen()
    else if (key === "h" || key === "v") {
      if (this.locked) this.recorder.finish()
      else void this.recorder.begin(key === "h" ? "lead" : "vocal")
    } else if (key === "f") this.toggleProjection()
    else if (key === "home" && !this.locked) this.engine.seek()
    else return
    event.preventDefault()
  }

  listen = async () => {
    await this.ready
    if (!this.models.speech && !this.recorder.listening) {
      this.models = await modelStatus()
      if (!this.models.speech) {
        this.error("To use voice commands, set AI_GATEWAY_API_KEY on the server.")
        return
      }
    }
    await this.recorder.toggleListening()
  }

  private enqueue(task: (signal: AbortSignal) => Promise<void>) {
    const signal = this.controller.signal
    this.tasks = this.tasks.then(async () => {
      if (signal.aborted || this.locked) return
      try {
        await task(signal)
      } catch (e) {
        if (!signal.aborted) this.error(message(e))
      } finally {
        if (!signal.aborted) {
          this.working = ""
          this.changed()
        }
      }
    })
  }
  abortCommands() {
    this.controller.abort()
    this.controller = new AbortController()
    this.working = ""
    this.tasks = Promise.resolve()
    this.changed()
  }
  private log(entry: Omit<LogEntry, "at">) {
    this.history = [{ ...entry, at: Date.now() }, ...this.history.slice(0, 39)]
    this.changed()
  }
  // Transcribe a phrase while it is spoken.
  private hear = (rate: number, cancelled: AbortSignal) =>
    listen(rate, AbortSignal.any([cancelled, this.controller.signal]))
  private request(raw: string, sung?: Articulation) {
    let state = describe(this.song, this.last, !!this.project.take)
    if (sung)
      state +=
        "\n" +
        (evidence(sung.notes, sung.strikes) ??
          "Microphone audio available. If just sung syllables, use hum. Ignore silence.")
    return {
      text: raw.slice(0, limits.prompt) || (sung ? "[Pitched microphone phrase without words]" : ""),
      state,
    }
  }

  private async spoken(
    samples: Float32Array,
    rate: number,
    endAt: number,
    signal: AbortSignal,
    heard?: Promise<Transcript>,
  ) {
    this.working = "Transcribing…"
    this.changed()
    const [transcript, { notes, strikes }] = await Promise.all([
      heard?.catch(() => recognize(samples, rate, signal)) ?? recognize(samples, rate, signal),
      analysePhrase(samples, rate, signal),
    ])
    if (!transcript.text && !evidence(notes, strikes)) return
    const phrase = { notes, strikes, duration: samples.length / rate, endAt }
    if (!signal.aborted) await this.execute(transcript.text, signal, phrase, transcript)
  }

  submit = (input: string) => {
    const text = input.trim()
    if (!text || this.locked) return
    void this.engine.unlock().catch(() => {})
    this.enqueue((signal) => this.execute(text, signal))
  }

  private async execute(raw: string, signal: AbortSignal, phrase?: AudioPhrase, transcript?: Transcript) {
    await this.ready
    signal.throwIfAborted()
    const { text, state } = this.request(raw, phrase)
    const source = phrase ? "voice" : "text"
    const audioSeconds = phrase?.duration
    const trace = {
      state,
      text: raw || "Hummed phrase",
      source,
      transcript,
      audioSeconds,
    } as const
    const startedPlaying = this.playing
    this.working = "Composing…"
    this.changed()
    let inference: Inference
    try {
      inference = await generate(text, state, signal)
    } catch (e) {
      if (!signal.aborted) this.log({ ...trace, changes: [], error: message(e) })
      throw e
    }
    if (signal.aborted || this.locked) return
    const result = applyEdits(this.song, inference.edits, !!this.project.take)
    const { labels, capture, control, hum } = result
    const entry = { ...trace, inference, rejected: result.rejected, changes: labels }
    const error = scoreError(result)
    if (error) {
      this.log({ ...entry, changes: [], error })
      this.notify(error, "Song unchanged · See activity", true)
      return
    }
    if (labels.length) {
      this.last = result.last ?? this.last
      if (this.last && !Object.hasOwn(result.song.tracks, this.last)) this.last = undefined
      this.commit({ ...this.project, song: result.song })
    }
    if (control) labels.push(control)
    if (capture) labels.push("Recording · " + trackName(capture))
    if (phrase && hum) {
      const detected = phrase.notes
      const start = detected[0]?.start ?? 0
      const pattern = hum === "piano" && pianoPattern(phrase.strikes, this.song, 0, true)
      const notes = quantize(
        detected.map((n) => ({ ...n, start: n.start - start, end: n.end - start })),
        this.song,
        hum,
      )
      if (pattern) {
        labels.push("Piano · " + plural(pattern.strokes.length, "chord"))
        this.insertPiano(pattern)
      } else if (notes.length) {
        labels.push(trackName(hum) + " · " + plural(notes.length, "note"))
        this.insertMelody(hum, notes)
      } else result.rejected.push("hum " + hum)
    }
    this.log(entry)
    if (labels.length) {
      const count = result.rejected.length
      const detail = count
        ? (count === 1 ? "One change rejected" : count + " changes rejected") +
          " · " +
          (result.problem ?? "See activity")
        : undefined
      this.notify(labels.slice(0, 4).join(" · "), detail)
    }
    if (capture) {
      this.working = ""
      await this.recorder.begin(capture, phrase?.endAt)
      return
    }
    if (result.needsVoice) this.notify("No voice yet", "Record or import a voice to hear the effect.")
    if (control) {
      this.control(control)
      return
    }
    if (!labels.length) {
      if (!phrase || result.rejected.length)
        this.notify(
          "No changes",
          result.rejected.length
            ? "The response contains invalid instructions."
            : "Try naming an instrument or describing a rhythm.",
        )
      return
    }
    if (!startedPlaying && !this.playing && this.hasSound) await this.play()
  }

  private control(control: Control) {
    switch (control) {
      case "undo":
      case "redo":
        this.undo(control === "redo")
        break
      case "play":
        if (!this.playing) this.toggle()
        break
      case "pause":
        this.engine.pause()
        break
      case "rewind":
        this.engine.seek()
        break
      case "stopListening":
        this.recorder.cancel()
        break
    }
  }

  private insertPiano = (pattern: PianoPattern) => {
    this.track("piano", { enabled: true, pattern, octave: 0 })
    const detail = plural(pattern.strokes.length, "chord") + " · " + plural(pattern.period / 4, "bar")
    this.log({ text: "Rhythm · Piano", changes: [detail], source: "record" })
    this.notify("Piano", detail)
    if (!this.playing) void this.play()
  }
  private insertMelody = (target: MelodyTrack, notes: Note[]) => {
    this.track(target, { enabled: true, notes, octave: 0 })
    const labels = notes.map((n) => noteName(n.pitch))
    this.log({ text: "Singing · " + trackName(target), changes: labels, source: "record" })
    this.notify(trackName(target) + " · " + plural(notes.length, "note"), labels.slice(0, 12).join("  "))
    if (!this.playing) void this.play()
  }
  private insertTake = (take: Take) => {
    const song = setTrack(this.song, "vocal", { enabled: true })
    this.commit({ ...this.project, take, song })
    this.last = "vocal"
    this.log({ text: "Recording", changes: ["Vocal loop"], source: "record" })
    this.notify("Voice recorded")
    if (!this.playing) void this.play()
  }
  async openFile(file: File, target?: CaptureTarget) {
    try {
      if (this.locked) return
      if (target) {
        if (file.size > 60_000_000) throw new Error("Choose a shorter audio file.")
        const context = await this.engine.unlock()
        const audio = await context.decodeAudioData(await file.arrayBuffer())
        const mono = new Float32Array(
          Math.min(audio.length, Math.round((audio.sampleRate * loopBeats(this.song) * 60) / this.song.bpm)),
        )
        for (let i = 0; i < audio.numberOfChannels; i++) {
          const samples = audio.getChannelData(i)
          for (let j = 0; j < mono.length; j++) mono[j] += samples[j] / audio.numberOfChannels
        }
        await this.recorder.insert(mono, audio.sampleRate, target)
      } else {
        if (file.size > maxFile) throw new Error()
        const project = parseProject(await file.text())
        this.replaceProject(project)
        this.notify("Project opened", file.name)
      }
    } catch {
      this.error(
        target ? "This audio could not be read. Use a WAV or MP3 file." : "Choose a valid .composer project.",
      )
    }
  }
  cancelExport = () => this.exportController?.abort()
  async export(kind: Download) {
    if (this.exporting) return
    const current = this.project
    // Characters that a file system may refuse.
    const title = current.name?.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").trim()
    const name = title || "3d-composer-" + this.song.style + "-" + this.song.bpm
    const controller = (this.exportController = new AbortController())
    this.exporting = true
    if (kind === "video") this.progress = 0
    this.changed()
    try {
      if (kind === "video") {
        const audio = renderLoop(current)
        audio.catch(() => {})
        const { renderVideo } = await import("./scene/export.ts")
        const { blob, extension } = await renderVideo(
          current,
          audio,
          (n) => {
            this.progress = n
            this.changed()
          },
          controller.signal,
        )
        if (!controller.signal.aborted) download(blob, name + "." + extension)
      } else if (kind === "wav") download(asWave(await renderLoop(current)), name + ".wav")
      else if (kind === "midi")
        download(new Blob([encodeMidi(current.song)], { type: "audio/midi" }), name + ".mid")
      else download(new Blob([projectText(current)], { type: "application/json" }), name + ".composer")
    } catch (error) {
      if (!controller.signal.aborted) this.error(message(error))
    } finally {
      this.exporting = false
      this.progress = undefined
      this.exportController = undefined
      this.changed()
    }
  }

  dispose() {
    this.cancelExport()
    this.recorder.cancel()
    this.engine.dispose()
    window.clearTimeout(this.hide)
    if (this.toSave) this.save()
    window.removeEventListener("pagehide", this.pageHidden)
    window.removeEventListener("keydown", this.shortcuts)
    document.removeEventListener("fullscreenchange", this.syncFullscreen)
  }
}
