import { Engine, renderLoop } from "./audio/engine.ts"
import { asWave } from "./audio/encoding.ts"
import { encodeMidi } from "./audio/midi.ts"
import { parseProject, projectText, saveProject } from "./music/project.ts"
import { exampleSong, type ExampleName } from "./music/examples.ts"
import {
  session,
  setTrack,
  tracks,
  audible,
  trackIds,
  loopBeats,
  isNewProject,
  type Project,
  type TrackId,
  type Channel,
  type PianoPattern,
  type Song,
  type Note,
  type Take,
} from "./music/session.ts"
import { applyEdits, describe, scoreError, type Control, type CaptureTarget } from "./music/edits.ts"
import { Recorder } from "./voice/recorder.ts"
import {
  generate,
  modelStatus,
  recognize,
  composeAhead,
  warm,
  type Language,
  type ModelStatus,
  type Inference,
  type Transcript,
  type AudioPhrase,
} from "./voice/service.ts"
import { pianoPattern } from "./voice/rhythm.ts"
import { quantize, type MelodyTrack } from "./voice/melody.ts"
import { analysePhrase, evidence, type Articulation } from "./voice/analysis.ts"
import { providerName, isCloudModel, type Provider } from "./music/models.ts"
import { noteName } from "./music/theory.ts"

export type LogEntry = {
  text: string
  changes: string[]
  at: number
  source: "voice" | "text" | "record"
  state?: string
  provider?: Provider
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
  return error instanceof Error ? error.message : "Operazione non riuscita."
}

export class Studio {
  project: Project
  engine: Engine
  recorder: Recorder
  models: ModelStatus = { composer: false, speech: false }
  language: Language = "auto"
  notice?: Notice
  working = ""
  exporting = false
  progress?: number
  private exportController?: AbortController
  history: LogEntry[] = []
  previous: Project[] = []
  future: Project[] = []
  projection = false
  provider: Provider = "local"
  private last?: TrackId
  private lastEdit?: { key: string; time: number }
  private controller = new AbortController()
  private tasks = Promise.resolve()
  private hide?: number
  private toSave?: number
  private listeners = new Set<() => void>()
  private modelChosen = false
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
      speaking: () => this.warmComposer(),
      pausing: this.anticipate,
      cancelSpeech: () => this.abortCommands(),
      melody: this.insertMelody,
      piano: this.insertPiano,
      take: this.insertTake,
    })
    this.ready = modelStatus().then((status) => {
      this.models = status
      if (status.cloud && !this.modelChosen) {
        this.provider = status.cloud
        try {
          const selection = localStorage.getItem("studio.composer")
          if (selection === "local" || isCloudModel(selection)) this.provider = selection
          else if (selection !== null) localStorage.removeItem("studio.composer")
        } catch {
          /* browser storage may be disabled */
        }
      }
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
    return trackIds.some((id) =>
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
    saveProject(this.project).catch(() =>
      this.error("Salvataggio locale non disponibile. Scarica il progetto per conservarlo."),
    )
  }
  private update(next: Project) {
    this.project = next
    this.engine.setProject(next)
    window.clearTimeout(this.toSave)
    this.toSave = window.setTimeout(this.save, 250)
    this.changed()
  }
  commit(next: Project, mergeKey?: string) {
    if (this.locked) {
      this.error("Termina la registrazione prima di modificare il brano.")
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
  track(id: TrackId, patch: Partial<Channel>, mergeKey?: string) {
    if (id === "vocal" && patch.enabled && !this.project.take) {
      void this.recorder.begin("vocal")
      return
    }
    this.last = id
    this.commit({ ...this.project, song: setTrack(this.song, id, patch) }, mergeKey)
  }
  removeTake() {
    this.commit({ song: setTrack(this.song, "vocal", { enabled: false }) })
    this.notify("Registrazione rimossa")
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
    this.notify(redo ? "Modifica ripristinata" : "Modifica annullata")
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
    this.notify("Nuova sessione", "Aggiungi il primo strumento con la voce o il mixer.")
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
      this.error("Audio non disponibile. Controlla l’uscita e riprova.")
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
        this.isNew ? "Sessione vuota" : "Nessuna traccia udibile",
        this.isNew
          ? "Prova «aggiungi degli accordi disco»."
          : "Attiva una traccia con il mixer o con la voce.",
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

  setProvider = (provider: Provider) => {
    if (this.locked) return
    this.recorder.cancel()
    this.modelChosen = true
    this.provider = provider
    try {
      localStorage.setItem("studio.composer", provider)
    } catch {
      /* for this session only */
    }
    this.warmComposer()
    this.changed()
  }

  listen = async () => {
    await this.ready
    if (!this.models.speech && !this.recorder.listening) {
      this.models = await modelStatus()
      if (!this.models.speech) {
        this.error("Per i comandi vocali installa Whisper con pnpm models speech.")
        return
      }
    }
    if (!this.recorder.listening && !this.recorder.opening) {
      warm("speech")
      this.warmComposer()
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
  // Only the installed local model is prepared or asked ahead of time. A
  // cloud model is paid for each request, including those discarded.
  private get composesLocally() {
    return this.provider === "local" && this.models.composer
  }
  private warmComposer() {
    if (this.composesLocally) warm("composer", describe(this.song, this.last, !!this.project.take))
  }
  private anticipate = (samples: Float32Array, rate: number, cancelled: AbortSignal) => {
    const signal = AbortSignal.any([cancelled, this.controller.signal])
    const transcript = recognize(samples, rate, this.language, signal)
    if (this.composesLocally && !this.working)
      void Promise.all([transcript, analysePhrase(samples, rate, signal)])
        .then(([{ text }, sung]) => {
          if (signal.aborted || this.working || (!text && !evidence(sung.notes, sung.strikes))) return
          const request = this.request(text, sung)
          composeAhead(request.text, request.state, "local", signal)
        })
        .catch(() => {})
    return transcript
  }
  private request(raw: string, sung?: Articulation) {
    let state = describe(this.song, this.last, !!this.project.take)
    if (sung)
      state +=
        "\n" +
        (evidence(sung.notes, sung.strikes) ??
          "Microphone audio available. If just sung syllables, use hum. Ignore silence.")
    return { text: raw.slice(0, 500) || (sung ? "[Pitched microphone phrase without words]" : ""), state }
  }

  private async spoken(
    samples: Float32Array,
    rate: number,
    endAt: number,
    signal: AbortSignal,
    heard?: Promise<Transcript>,
  ) {
    this.working = "Trascrivo…"
    this.changed()
    const [transcript, { notes, strikes }] = await Promise.all([
      heard?.catch(() => recognize(samples, rate, this.language, signal)) ??
        recognize(samples, rate, this.language, signal),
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
    const provider = this.provider
    const { text, state } = this.request(raw, phrase)
    const source = phrase ? "voice" : "text"
    const audioSeconds = phrase?.duration
    const trace = {
      state,
      provider,
      text: raw || "Frase canticchiata",
      source,
      transcript,
      audioSeconds,
    } as const
    const startedPlaying = this.playing
    this.working = providerName(provider) + " sta componendo…"
    this.changed()
    let inference: Inference
    try {
      inference = await generate(text, state, provider, signal)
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
      this.notify(error, "Brano invariato · Vedi attività", true)
      return
    }
    if (labels.length) {
      this.last = result.last ?? this.last
      this.commit({ ...this.project, song: result.song })
    }
    if (control) labels.push(control)
    if (capture) labels.push("Registrazione · " + tracks[capture].name)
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
        labels.push("Piano · " + pattern.strokes.length + " accordi")
        this.insertPiano(pattern)
      } else if (notes.length) {
        labels.push(tracks[hum].name + " · " + notes.length + " note")
        this.insertMelody(hum, notes)
      } else result.rejected.push("hum " + hum)
    }
    this.log(entry)
    if (labels.length) {
      const count = result.rejected.length
      const detail = count
        ? (count === 1 ? "Una modifica scartata" : "Modifiche scartate · " + count) + " · Vedi attività"
        : phrase
          ? entry.text
          : undefined
      this.notify(labels.slice(0, 4).join(" · "), detail)
    }
    if (capture) {
      this.working = ""
      await this.recorder.begin(capture, phrase?.endAt)
      return
    }
    if (result.needsVoice) this.notify("Manca la voce", "Registra o importa una voce per sentire l’effetto.")
    if (control) {
      this.control(control)
      return
    }
    if (!labels.length) {
      if (!phrase || result.rejected.length)
        this.notify(
          "Nessuna modifica",
          result.rejected.length
            ? "La risposta contiene istruzioni non valide."
            : "Prova a indicare uno strumento o a descrivere un ritmo.",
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
    const detail =
      pattern.strokes.length +
      " accordi · " +
      (pattern.period === 4 ? "1 battuta" : pattern.period / 4 + " battute")
    this.log({ text: "Ritmo · Piano", changes: [detail], source: "record" })
    this.notify("Piano", detail)
    if (!this.playing) void this.play()
  }
  private insertMelody = (target: MelodyTrack, notes: Note[]) => {
    this.track(target, { enabled: true, notes, octave: 0 })
    const labels = notes.map((n) => noteName(n.pitch))
    this.log({ text: "Canto · " + tracks[target].name, changes: labels, source: "record" })
    this.notify(tracks[target].name + " · " + notes.length + " note", labels.slice(0, 12).join("  "))
    if (!this.playing) void this.play()
  }
  private insertTake = (take: Take) => {
    const song = setTrack(this.song, "vocal", { enabled: true })
    this.commit({ take, song })
    this.last = "vocal"
    this.log({ text: "Registrazione", changes: ["Loop vocale"], source: "record" })
    this.notify("Voce registrata")
    if (!this.playing) void this.play()
  }
  async openFile(file: File, target?: CaptureTarget) {
    try {
      if (this.locked) return
      if (target) {
        if (file.size > 60_000_000) throw new Error("Scegli un file audio più breve.")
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
        if (file.size > 20_000_000) throw new Error()
        const project = parseProject(await file.text())
        this.replaceProject(project)
        this.notify("Progetto aperto", file.name)
      }
    } catch {
      this.error(
        target
          ? "Non riesco a leggere questo audio. Usa un file WAV o MP3."
          : "Scegli un progetto .helium valido.",
      )
    }
  }
  cancelExport = () => this.exportController?.abort()
  async export(kind: Download) {
    if (this.exporting) return
    const current = this.project
    const name = "Helium-" + this.song.style + "-" + this.song.bpm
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
      else download(new Blob([projectText(current)], { type: "application/json" }), name + ".helium")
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
