import { Engine } from "./audio/engine.ts"
import { renderMix, renderStems } from "./audio/bounce.ts"
import { asWave, zip } from "./audio/encoding.ts"
import { loopDelivery, type Delivery, type Depth } from "./audio/delivery.ts"
import { encodeMidi } from "./audio/midi.ts"
import { kindOf } from "./files.ts"
import { maxFile, named, parseProject, projectText, validateSong } from "./music/project.ts"
import { deleteSong, Held, loadProject, saveProject, watchSongs } from "./music/library.ts"
import { exampleSong, type ExampleName } from "./music/examples.ts"
import { removeBar, repeatBar } from "./music/bars.ts"
import { catalog, type SynthSound } from "./music/catalog.ts"
import {
  addTrack,
  session,
  setTrack,
  trackName,
  audible,
  trackIds,
  loopBeats,
  isExtra,
  isFree,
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
import type { Picture } from "./scene/picture.ts"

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
export type Download = "wav" | "stems" | "video" | "midi" | "project"
export type ExportSettings = { delivery?: Delivery; depth?: Depth; picture?: Picture }

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = name
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 4000)
}

// The first track of each role is always in the song, but stays off the page
// until somebody turns it on. It is then there even when it is turned off.
const onPage = new WeakMap<Project, TrackId[]>()
function tracksOnPage(project: Project, before: TrackId[] = []) {
  const { song, take } = project
  const ids = trackIds(song).filter(
    (id) =>
      before.includes(id) ||
      isExtra(id) ||
      song.tracks[id].enabled ||
      !isFree(song, id) ||
      (id === "vocal" && take),
  )
  // The same list keeps its identity.
  return ids.join() === before.join() ? before : ids
}

const identified = (project: Project): Project =>
  project.id ? project : { ...project, id: crypto.randomUUID() }

function unsaved(error: unknown) {
  if (error instanceof Held) return error.message
  return error instanceof DOMException && error.name === "QuotaExceededError"
    ? "This browser has no space left for the song. Delete some songs, or save a copy to disk."
    : "This browser does not keep the song. Save a copy to disk before leaving."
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
  // The track in front of the user, which "it" means in a request.
  selected?: TrackId
  // An empty song or an example, as long as nobody has changed it.
  private untouched?: Project
  // The project as the store holds it: a song that was only opened is not
  // written again.
  private stored?: Project
  // The last edits could not be written.
  private unsaved = false
  private unwatch: () => void
  private lastEdit?: { key: string; time: number }
  // Since when a pointer is held down: all that a drag changes is one edit.
  private pressed = Infinity
  private controller = new AbortController()
  private tasks = Promise.resolve()
  private hide?: number
  private toSave?: number
  private listeners = new Set<() => void>()
  private ready: Promise<void>

  constructor(initial?: Project) {
    this.project = identified(initial ?? { song: session() })
    if (!initial) this.untouched = this.project
    if (initial?.id) this.stored = initial
    onPage.set(this.project, tracksOnPage(this.project))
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
    this.unwatch = watchSongs(this.follow)
    window.addEventListener("pagehide", this.pageHidden)
    window.addEventListener("beforeunload", this.leaving)
    window.addEventListener("keydown", this.shortcuts)
    window.addEventListener("pointerdown", this.press, true)
    window.addEventListener("pointerup", this.press, true)
    window.addEventListener("pointercancel", this.press, true)
    document.addEventListener("fullscreenchange", this.syncFullscreen)
  }
  private press = ({ type }: PointerEvent) => {
    this.pressed = type === "pointerdown" ? performance.now() : Infinity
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
  // The tracks to show, in order.
  get tracks() {
    return onPage.get(this.project)!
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
  private leaving = (e: BeforeUnloadEvent) => {
    if (this.unsaved) e.preventDefault()
  }
  private save = () => {
    clearTimeout(this.toSave)
    this.toSave = undefined
    const { project } = this
    const state = { draft: project === this.untouched, stored: project === this.stored }
    saveProject(project, state).then(
      () => {
        if (project !== this.project) return
        this.stored = project
        this.unsaved = false
        this.saved = "saved"
        this.changed()
      },
      (error) => {
        // Said once, and tried again: the reason may go away by itself.
        if (!this.unsaved) this.error(unsaved(error))
        this.unsaved = true
        this.saved = "failed"
        this.toSave ??= window.setTimeout(this.save, 4000)
        this.changed()
      },
    )
  }
  // The same song may be open in another tab. What is written there is seen
  // here too, or the next edit would cancel it.
  private follow = async () => {
    const busy = () => !!this.toSave || this.locked
    const { project } = this
    if (busy()) return
    const written = await loadProject(project.id, { since: project }).catch(() => undefined)
    if (!written || busy() || this.project !== project) return
    this.previous = [...this.previous.slice(-39), project]
    this.future = []
    this.lastEdit = undefined
    onPage.set(written, tracksOnPage(written, this.tracks))
    this.stored = written
    this.project = written
    this.engine.setProject(written)
    this.changed()
  }
  private update(next: Project) {
    // The last edits of a song that makes way for another one.
    if (this.toSave && next.id !== this.project.id) this.save()
    this.project = next
    this.engine.setProject(next)
    window.clearTimeout(this.toSave)
    this.saved = "saving"
    this.toSave = window.setTimeout(this.save, 250)
    this.changed()
  }
  commit(next: Project, mergeKey?: string, shown: TrackId[] | undefined = this.tracks) {
    if (this.locked) {
      this.error("Finish recording before changing the song.")
      return
    }
    // Without an identifier it is still the same song.
    if (!next.id) next = { ...next, id: this.project.id }
    const now = performance.now()
    const last = this.lastEdit?.key === mergeKey ? this.lastEdit?.time : undefined
    // What is played by hand is one edit too, whatever the rests in it.
    const take = mergeKey?.startsWith("take-")
    const merge = last !== undefined && (take || now - last < 550 || last >= this.pressed)
    if (!merge) this.previous = [...this.previous.slice(-39), this.project]
    this.lastEdit = mergeKey ? { key: mergeKey, time: now } : undefined
    this.future = []
    onPage.set(next, tracksOnPage(next, shown))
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
    this.selected = id
    if (patch.instrument) patch = { ...changeSound(this.song, id, patch.instrument), ...patch }
    this.commit({ ...this.project, song: setTrack(this.song, id, patch) }, mergeKey)
  }
  addTrack(role: PlayedRole, sound?: Instrument): TrackId | undefined {
    try {
      const { song, id } = addTrack(this.song, role, sound && { instrument: sound })
      this.commit({ ...this.project, song })
      if (this.locked) return
      this.selected = id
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
      this.selected = copy
      return copy
    } catch (e) {
      this.error(message(e))
    }
  }
  select(id?: TrackId) {
    if (this.selected === id) return
    this.selected = id
    this.changed()
  }
  removeTrack(id: TrackId) {
    if (!Object.hasOwn(this.song.tracks, id)) return
    if (this.selected === id) this.selected = undefined
    const shown = this.tracks.filter((other) => other !== id)
    if (id !== "vocal") this.commit({ ...this.project, song: dropTrack(this.song, id) }, undefined, shown)
    else {
      const { take: _, ...project } = this.project
      const { vocal } = session().tracks
      this.commit(
        { ...project, song: { ...this.song, tracks: { ...this.song.tracks, vocal } } },
        undefined,
        shown,
      )
    }
  }
  applyStyle(style: Style) {
    this.commit({ ...this.project, song: applyStyle(this.song, style) })
  }
  removeTake() {
    const { take: _, ...project } = this.project
    this.commit({ ...project, song: setTrack(this.song, "vocal", { enabled: false }) })
    this.notify("Recording removed")
  }
  repeatBar(at: number) {
    try {
      this.commit({ ...this.project, song: repeatBar(this.song, at) })
    } catch (e) {
      this.error(message(e))
    }
  }
  removeBar(at: number) {
    this.commit({ ...this.project, song: removeBar(this.song, at) })
  }
  // A sound for a track, or a new track that plays it.
  chooseSound(sound: SynthSound, role: PlayedRole, replace?: TrackId): TrackId | undefined {
    if (replace) this.track(replace, { instrument: sound, enabled: true })
    // The first track of a part comes before any other, if nobody plays it yet.
    else if (isFree(this.song, role)) this.track(role, { instrument: sound, enabled: true })
    else return this.addTrack(role, sound)
    return replace ?? role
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
    this.selected = undefined
    this.commit(identified(project), undefined, [])
  }
  // Another song takes the place of the open one, which stays among the others.
  newSession = () => {
    this.replaceProject({ song: session() })
    this.untouched = this.project
  }
  example = (name: ExampleName = "Disco") => {
    this.replaceProject({ song: exampleSong(name), name })
    this.untouched = this.project
    this.notify(name + " · " + this.song.bpm + " BPM", this.song.progression.join(" · "))
    void this.play()
  }
  open = async (id: string) => {
    if (id === this.project.id) return
    try {
      const project = await loadProject(id)
      if (!project) throw new Error()
      this.stored = project
      this.replaceProject(project)
    } catch {
      this.error("This song could not be opened.")
    }
  }
  // Resolves to the way back.
  deleteSong = async (id: string) => {
    const open = id === this.project.id
    const project = open ? this.project : await loadProject(id).catch(() => undefined)
    if (open) this.newSession()
    await deleteSong(id)
    return async () => {
      if (project) await saveProject(project, { current: false })
    }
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
    else if (key === "c") this.setMetronome(!this.engine.metronome)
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
    let state = describe(this.song, this.selected, !!this.project.take)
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
      this.selected = result.last ?? this.selected
      if (this.selected && !Object.hasOwn(result.song.tracks, this.selected)) this.selected = undefined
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
    this.selected = "vocal"
    this.log({ text: "Recording", changes: ["Vocal loop"], source: "record" })
    this.notify("Voice recorded")
    if (!this.playing) void this.play()
  }
  // A song, or the sound of a voice. Without a target the voice is sung as it is.
  async openFile(file: File, target?: CaptureTarget) {
    if (this.locked) return
    const kind = target ? "audio" : kindOf(file)
    try {
      if (kind === "audio") await this.openAudio(file, target ?? "vocal")
      else if (kind === "midi") await this.openMidi(file)
      else {
        if (file.size > maxFile) throw new Error()
        const project = parseProject(await file.text())
        this.replaceProject(project)
        this.notify("Project opened", file.name)
      }
    } catch {
      this.error(
        {
          audio: "This audio could not be read. Use a WAV or MP3 file.",
          midi: "This MIDI file has no music that can be read.",
          project: "Choose a .composer project or a MIDI file.",
        }[kind],
      )
    }
  }
  private async openAudio(file: File, target: CaptureTarget) {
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
  }
  private async openMidi(file: File) {
    if (file.size > 20_000_000) throw new Error("Choose a smaller MIDI file.")
    const { readMidi } = await import("./audio/midi-reader.ts")
    const { song, bars, parts, left, meter } = readMidi(new Uint8Array(await file.arrayBuffer()))
    const name = file.name.replace(/\.midi?$/i, "")
    this.replaceProject({ song: validateSong(song), ...named(name) })
    const kept = song.progression.length
    const about = [
      plural(parts - left, "track"),
      song.bpm + " BPM",
      bars > kept ? `first ${kept} of ${bars} bars` : plural(kept, "bar"),
      left > 0 && plural(left, "part") + " left out",
      meter && `written in ${meter}, counted in 4/4`,
    ]
    this.notify("MIDI file opened", about.filter(Boolean).join(" · "))
  }
  cancelExport = () => this.exportController?.abort()
  async export(kind: Download, settings: ExportSettings = {}) {
    if (this.exporting) return
    const { delivery = loopDelivery, depth = 24, picture } = settings
    const current = this.project
    // Characters that a file system may refuse.
    const title = current.name?.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").trim()
    const name = title || "3d-composer-" + this.song.style + "-" + this.song.bpm
    const { signal } = (this.exportController = new AbortController())
    const progress = (fraction: number) => {
      const percent = Math.floor(fraction * 100)
      if (percent === this.progress) return
      this.progress = percent
      this.changed()
    }
    this.exporting = true
    if (kind !== "midi" && kind !== "project") this.progress = 0
    this.changed()
    try {
      let file: Blob
      let extension: string
      if (kind === "video") {
        const { audio } = await renderMix(current, delivery, { signal, progress: (n) => progress(n * 0.1) })
        const { renderVideo } = await import("./scene/export.ts")
        const video = await renderVideo(current, audio, {
          picture,
          laps: delivery.ending === "ring" ? delivery.repeats : undefined,
          signal,
          progress: (n) => progress(0.1 + n * 0.9),
        })
        file = video.blob
        extension = video.extension
      } else if (kind === "wav") {
        file = asWave((await renderMix(current, delivery, { signal, progress })).audio, depth)
        extension = "wav"
      } else if (kind === "stems") {
        const stems = await renderStems(current, delivery, { signal, progress })
        const files = stems.map(({ id, audio }, i) => {
          const { instrument } = current.song.tracks[id]
          const sound = instrument in catalog ? " - " + catalog[instrument as SynthSound].name : ""
          const number = String(i + 1).padStart(2, "0")
          return { name: number + " " + trackName(id) + sound + ".wav", data: asWave(audio, depth) }
        })
        file = await zip(files)
        extension = "zip"
      } else if (kind === "midi") {
        file = new Blob([encodeMidi(current.song)], { type: "audio/midi" })
        extension = "mid"
      } else {
        file = new Blob([projectText(current)], { type: "application/json" })
        extension = "composer"
      }
      if (!signal.aborted) download(file, name + (kind === "stems" ? " - stems" : "") + "." + extension)
    } catch (error) {
      if (!signal.aborted) this.error(message(error))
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
    this.unwatch()
    window.removeEventListener("pagehide", this.pageHidden)
    window.removeEventListener("beforeunload", this.leaving)
    window.removeEventListener("keydown", this.shortcuts)
    window.removeEventListener("pointerdown", this.press, true)
    window.removeEventListener("pointerup", this.press, true)
    window.removeEventListener("pointercancel", this.press, true)
    document.removeEventListener("fullscreenchange", this.syncFullscreen)
  }
}
