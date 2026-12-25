import { Engine } from "./audio/engine.ts"
import { renderMix, renderStems, warm, waveOf } from "./audio/bounce.ts"
import { zip } from "./audio/encoding.ts"
import { loopDelivery, type Delivery, type Depth, type Format } from "./audio/delivery.ts"
import { encodeMidi } from "./audio/midi.ts"
import { kindOf } from "./files.ts"
import { maxFile, named, parseProject, projectText, validateSong } from "./music/project.ts"
import { deleteSong, Held, loadProject, newId, saveProject, songTitles, watchSongs } from "./music/library.ts"
import { exampleSong, type ExampleName } from "./music/examples.ts"
import { removeBar, repeatBar, restBars, takeAfter } from "./music/bars.ts"
import { barsOf, sectionAt, songOf, written, type Section } from "./music/section.ts"
import { wholePart } from "./music/score.ts"
import { punchIn } from "./audio/vocal.ts"
import { changeOf } from "./music/changes.ts"
import type { SynthSound } from "./music/catalog.ts"
import {
  addTrack,
  copyName,
  session,
  setTrack,
  stemName,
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
import { fileTitle, nextTitle, tellApart, titleOf, type Titled } from "./music/title.ts"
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
// What a notice leads to: "details" are what Activity has to say about it.
type Action = "details" | { label: string; run: () => void }
export type Notice = { message: string; error?: boolean; detail?: string; action?: Action }
// How long one that asks for nothing stays, in milliseconds.
export const noticeTime = 2900
export type Download = "wav" | "stems" | "video" | "midi" | "project"
export type ExportSettings = {
  name?: string
  delivery?: Delivery
  // Of the mix. The depth is of a WAV.
  format?: Format
  depth?: Depth
  picture?: Picture
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = name
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 4000)
}

// A part that has just been sung is heard in every bar.
const withPiano = (song: Song, pattern: PianoPattern) =>
  setTrack(song, "piano", { enabled: true, pattern, octave: 0, rests: undefined })
const withMelody = (song: Song, target: MelodyTrack, notes: Note[]) =>
  setTrack(song, target, { enabled: true, notes, octave: 0, rests: undefined })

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

const identified = (project: Project): Project => (project.id ? project : { ...project, id: newId() })

// A song that brings no name is called like its file.
const nameOf = ({ name }: File) => named(name.replace(/\.\w+$/, ""))

function unsaved(error: unknown) {
  if (error instanceof Held) return error.message
  return error instanceof DOMException && error.name === "QuotaExceededError"
    ? "This browser has no space left for the song. Delete some songs, or save a copy to disk."
    : "This browser does not keep the song. Save a copy to disk before leaving."
}

const stepped = (redo: boolean, from: Project, to: Project) =>
  redo ? "Redone: " + changeOf(from, to) : "Undone: " + changeOf(to, from)
const kept = "Your last song is saved"

function message(error: unknown) {
  return error instanceof Error ? error.message : "The operation failed."
}

// Songs are edited by copy: what has not been touched is the same object.
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false
  const [one, two] = [a, b] as Record<string, unknown>[]
  return Object.keys({ ...one, ...two }).every((key) => same(one[key], two[key]))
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
  exporting?: Download
  progress?: number
  private exportController?: AbortController
  history: LogEntry[] = []
  previous: Project[] = []
  future: Project[] = []
  // What the songs of this browser are called.
  private titles: Titled[] = []
  // The steps of the other songs that have been open in this page.
  private steps = new Map<string, Pick<Studio, "previous" | "future">>()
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
  // Requests are carried out one at a time, in the order in which they came.
  private tasks = Promise.resolve()
  private requests = new Set<{ controller: AbortController; endAt?: number }>()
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
        this.enqueue((signal) => this.spoken(samples, rate, endAt, signal, heard), endAt),
      listen,
      cancelSpeech: this.dropSpeech,
      unlocked: this.unlocked,
      melody: this.insertMelody,
      piano: this.insertPiano,
      take: this.insertTake,
    })
    this.ready = modelStatus().then((status) => {
      this.models = status
      this.changed()
    })
    this.unwatch = watchSongs(this.follow)
    void this.readTitles()
    window.addEventListener("pagehide", this.pageHidden)
    window.addEventListener("beforeunload", this.leaving)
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
  // The one name that the song has here, in the lists and in its files.
  get title() {
    const { id, name } = this.project
    if (name) return name
    const title = titleOf(this.project)
    const alike = this.titles.filter((other) => other.id !== id && other.title.startsWith(title))
    return tellApart([...alike, { id: id!, title }]).get(id!)!
  }
  private readTitles = async () => {
    this.titles = await songTitles().catch(() => [])
    this.changed()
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

  notify = (message: string, detail?: string, error = false, action?: Action) => {
    clearTimeout(this.hide)
    this.notice = { message, detail, error, action }
    this.hide = window.setTimeout(this.dismiss, action ? 8000 : error ? 5800 : noticeTime)
    this.changed()
  }
  dismiss = () => {
    clearTimeout(this.hide)
    this.notice = undefined
    this.changed()
  }
  error = (message: string) => this.notify(message, undefined, true)

  private pageHidden = () => {
    this.cancelExport()
    this.abortCommands()
    this.recorder.reset()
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
    // Not when it is written: an edit undone in the meantime would find its old
    // song still there, as if there were nothing to write.
    this.stored = project
    saveProject(project, state).then(
      () => {
        if (project !== this.project) return
        this.unsaved = false
        this.saved = "saved"
        this.changed()
      },
      (error) => {
        this.stored = undefined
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
    void this.readTitles()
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
    warm(next)
    window.clearTimeout(this.toSave)
    this.saved = "saving"
    this.toSave = window.setTimeout(this.save, 250)
    this.changed()
  }
  // Returns whether the song can be written.
  commit(next: Project, mergeKey?: string, shown: TrackId[] | undefined = this.tracks): boolean {
    if (this.locked) {
      this.error("Finish recording before changing the song.")
      return false
    }
    const { project } = this
    // Without an identifier it is still the same song.
    if (!next.id) next = { ...next, id: project.id }
    // What changes nothing is not a step, and leaves the ones ahead alone.
    if (next.id === project.id && next.take === project.take && next.name === project.name) {
      const gone = shown.length < this.tracks.length
      if (!gone && same(next.song, project.song)) {
        this.changed()
        return true
      }
    }
    const now = performance.now()
    const last = this.lastEdit?.key === mergeKey ? this.lastEdit?.time : undefined
    // What is played by hand, or typed in one go, is one edit whatever its rests.
    const whole = /^(take|name)-/.test(mergeKey ?? "")
    const merge = last !== undefined && (whole || now - last < 550 || last >= this.pressed)
    if (!merge) this.previous = [...this.previous.slice(-39), project]
    this.lastEdit = mergeKey ? { key: mergeKey, time: now } : undefined
    this.future = []
    onPage.set(next, tracksOnPage(next, shown))
    this.update(next)
    return true
  }
  edit(patch: Partial<Song>, mergeKey?: string) {
    this.commit({ ...this.project, song: { ...this.song, ...patch } }, mergeKey)
  }
  rename(name: string, mergeKey?: string) {
    const { name: _, ...project } = this.project
    this.commit({ ...project, ...named(name) }, mergeKey)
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
  // Without bars of their own, those around the playhead.
  toggleCycle = () => {
    const { engine, song } = this
    if (this.locked) return
    engine.repeat(engine.section ?? sectionAt(song, engine.position), !engine.cycling)
  }
  track(id: TrackId, patch: Partial<Channel>, mergeKey?: string) {
    if (id === "vocal" && !this.project.take) {
      if (patch.enabled) return void this.recorder.begin("vocal")
      // Alone, it would leave nothing to hear.
      if (patch.solo) return this.notify("No voice yet", "Record or import one to hear it alone.")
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
      return this.withTrack(song, id)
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
    const patch: Partial<Channel> = Object.fromEntries(settings)
    if (patch.name) patch.name = copyName(patch.name, this.song)
    try {
      const { song, id: copy } = addTrack(this.song, role, patch)
      return this.withTrack(song, copy)
    } catch (e) {
      this.error(message(e))
    }
  }
  // The new track is already the one in front of whoever hears of it.
  private withTrack(song: Song, id: TrackId) {
    const { selected } = this
    if (!this.locked) this.selected = id
    if (this.commit({ ...this.project, song })) return id
    this.selected = selected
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
  // A track is silent in some bars, counted from zero, or plays there again.
  rest(id: TrackId, bars: number[], on = true, mergeKey?: string) {
    this.selected = id
    this.commit({ ...this.project, song: restBars(this.song, id, bars, on) }, mergeKey)
  }
  applyStyle(style: Style) {
    this.commit({ ...this.project, song: applyStyle(this.song, style) })
  }
  removeTake() {
    const { take: _, ...project } = this.project
    const song = setTrack(this.song, "vocal", { enabled: false, rests: undefined })
    if (this.commit({ ...project, song })) this.notify("Recording removed")
  }
  repeatBar(at: number) {
    this.changeBars(at, "repeat")
  }
  removeBar(at: number) {
    this.changeBars(at, "remove")
  }
  private changeBars(at: number, what: "repeat" | "remove") {
    const { take } = this.project
    try {
      const song = (what === "repeat" ? repeatBar : removeBar)(this.song, at)
      if (song === this.song) return
      const count = this.song.progression.length
      this.commit({ ...this.project, song, ...(take && { take: takeAfter(take, count, at, what) }) })
    } catch (e) {
      this.error(message(e))
    }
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
    const { project } = this
    to.push(project)
    this.lastEdit = undefined
    this.update(target)
    this.notify(stepped(redo, project, target))
  }
  // Whatever was still under way was about the song that goes away, and so are
  // its steps, which wait for it to come back. Returns the way back to a song
  // that is kept among the others.
  private replaceProject(project: Project): Action | undefined {
    const { project: left, title, isNew, previous, future } = this
    this.abortCommands()
    this.recorder.reset()
    this.history = []
    this.engine.pause(true)
    this.selected = undefined
    this.lastEdit = undefined
    this.notice = undefined
    const next = identified(project)
    this.steps.set(left.id!, { previous, future })
    Object.assign(this, this.steps.get(next.id!) ?? { previous: [], future: [] })
    onPage.set(next, tracksOnPage(next))
    this.update(next)
    void this.readTitles()
    if (isNew || left === this.untouched) return
    return { label: "Back to " + title, run: () => void this.open(left.id!) }
  }
  // Another song takes the place of the open one, which stays among the others.
  newSession = () => {
    const back = this.replaceProject({ song: session() })
    this.untouched = this.project
    return back
  }
  newSong = () => {
    const back = this.newSession()
    if (back) this.notify("New song", kept, false, back)
  }
  // Another version, to work on while the first one stays as it is.
  duplicate = () => {
    const { project, selected } = this
    const name = nextTitle(this.title, [...tellApart(this.titles).values()])
    const back = this.replaceProject({ song: project.song, take: project.take, name })
    this.selected = selected
    this.notify("Song duplicated", "You are in " + name + " now", false, back)
  }
  example = (name: ExampleName = "Disco") => {
    const back = this.replaceProject({ song: exampleSong(name), name })
    this.untouched = this.project
    const { bpm, progression } = this.song
    this.notify(name + " · " + bpm + " BPM", back ? kept : progression.join(" · "), false, back)
    void this.play()
  }
  // The empty song gets its first music: nothing comes before it.
  begin(song: Song) {
    this.commit({ ...this.project, song })
    this.previous = []
    this.changed()
  }
  open = async (id: string) => {
    if (id === this.project.id) return
    try {
      const project = await loadProject(id)
      if (!project) throw new Error()
      this.replaceProject(project)
      this.stored = project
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

  // Until the song can be written again, when a recording is over.
  private unlocked = (signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      const check = () => {
        if (this.locked && !signal.aborted) return
        stop()
        resolve()
      }
      const stop = this.subscribe(check)
      check()
    })
  // One that comes during a recording waits for its end.
  private enqueue(task: (signal: AbortSignal) => Promise<void>, endAt?: number) {
    const request = { controller: new AbortController(), endAt }
    const { signal } = request.controller
    this.requests.add(request)
    if (this.locked) this.busy("Waiting for the recording…")
    this.tasks = this.tasks.then(async () => {
      try {
        await this.unlocked(signal)
        signal.throwIfAborted()
        await task(signal)
      } catch (e) {
        if (!signal.aborted) this.error(message(e))
      } finally {
        this.requests.delete(request)
        if (!signal.aborted) this.busy("")
      }
    })
  }
  private busy(working: string) {
    if (this.working === working) return
    this.working = working
    this.changed()
  }
  abortCommands() {
    this.requests.forEach(({ controller }) => controller.abort())
    this.requests.clear()
    this.recorder.dropArrivals()
    this.working = ""
    this.changed()
  }
  // What is sung to be recorded is not a request, even if it was taken for one.
  private dropSpeech = (after: number) => {
    for (const request of this.requests)
      if (request.endAt !== undefined && request.endAt > after) {
        request.controller.abort()
        this.requests.delete(request)
      }
  }
  private log(entry: Omit<LogEntry, "at">) {
    this.history = [{ ...entry, at: Date.now() }, ...this.history.slice(0, 39)]
    this.changed()
  }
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
    this.busy("Transcribing…")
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
    if (!text) return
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
    this.busy("Composing…")
    let inference: Inference
    try {
      inference = await generate(text, state, signal)
    } catch (e) {
      if (signal.aborted) return
      this.log({ ...trace, changes: [], error: message(e) })
      return this.notify(message(e), undefined, true, "details")
    }
    // Somebody may have begun to record while the music was being written.
    if (this.locked) this.busy("Waiting for the recording…")
    await this.unlocked(signal)
    if (signal.aborted) return
    // "Undo that and make it slower" is slower than it was before that.
    const asked = inference.edits.map((edit) => edit.trim())
    const redo = asked.includes("redo")
    const back = redo || asked.includes("undo")
    const target = back ? (redo ? this.future : this.previous).at(-1) : undefined
    const step = target && stepped(redo, this.project, target)
    const base = target ?? this.project
    const result = applyEdits(base.song, inference.edits, !!base.take)
    const { labels, capture, control, hum } = result
    const entry = { ...trace, inference, rejected: result.rejected, changes: labels }
    const error = scoreError(result)
    if (error) {
      this.log({ ...entry, changes: [], error })
      this.notify(error, "Song unchanged", true, "details")
      return
    }
    let { song, last } = result
    // What was hummed belongs to the same answer, and to the song it has made.
    if (phrase && hum) {
      const detected = phrase.notes
      const start = detected[0]?.start ?? 0
      const pattern = hum === "piano" && pianoPattern(phrase.strikes, song, 0, true)
      const notes = quantize(
        detected.map((n) => ({ ...n, start: n.start - start, end: n.end - start })),
        song,
        hum,
      )
      if (pattern) {
        labels.push(trackName("piano", song) + " · " + plural(pattern.strokes.length, "chord"))
        song = withPiano(song, pattern)
      } else if (notes.length) {
        labels.push(trackName(hum, song) + " · " + plural(notes.length, "note"))
        song = withMelody(song, hum, notes)
      } else result.rejected.push("hum " + hum)
      if (pattern || notes.length) last = hum
    }
    if (target) this.undo(redo)
    if (labels.length) {
      const selected = last ?? this.selected
      this.selected = selected && Object.hasOwn(song.tracks, selected) ? selected : undefined
      this.commit({ ...this.project, song })
    }
    if (step) labels.unshift(step)
    if (control && control !== "undo" && control !== "redo") labels.push(control)
    if (capture) labels.push("Recording · " + trackName(capture, song))
    this.log(entry)
    if (labels.length) {
      const count = result.rejected.length
      const detail = count
        ? (count === 1 ? "One change rejected" : count + " changes rejected") +
          (result.problem ? " · " + result.problem : "")
        : undefined
      this.notify(labels.slice(0, 4).join(" · "), detail, false, "details")
    }
    if (capture) {
      void this.recorder.begin(capture, phrase?.endAt)
      return
    }
    if (result.needsVoice) this.notify("No voice yet", "Record or import a voice to hear the effect.")
    if (control) this.control(control, phrase?.endAt)
    if (control && !back) return
    if (back) {
      if (!labels.length) this.notify(redo ? "Nothing to redo" : "Nothing to undo")
      return
    }
    if (!labels.length) {
      if (!phrase || result.rejected.length)
        this.notify(
          "No changes",
          result.rejected.length
            ? "The response contains invalid instructions."
            : "Try naming an instrument or describing a rhythm.",
          false,
          "details",
        )
      return
    }
    if (!startedPlaying && !this.playing && this.hasSound) void this.play()
  }

  // The steps back and ahead have come before everything else.
  private control(control: Control, endAt = Infinity) {
    switch (control) {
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
        this.dropSpeech(endAt)
        this.recorder.cancel()
        break
    }
  }

  // Whether what has been recorded is in the song, in front of whoever sang it.
  private insert(target: TrackId, song: Song, take = this.project.take) {
    const { selected } = this
    if (!this.locked) this.selected = target
    if (this.commit({ ...this.project, song, ...(take && { take }) })) return true
    this.selected = selected
    return false
  }
  private insertPiano = (pattern: PianoPattern, section?: Section) => {
    const { song } = this
    // The rhythm of a few bars is written out, with their chords.
    const next = section
      ? written(song, "piano", wholePart(withPiano(songOf(song, section), pattern), "piano"), section)
      : withPiano(song, pattern)
    if (!this.insert("piano", next)) return
    const name = trackName("piano", this.song)
    const detail = plural(pattern.strokes.length, "chord") + " · " + plural(pattern.period / 4, "bar")
    this.log({ text: "Rhythm · " + name, changes: [detail], source: "record" })
    this.notify(name, detail)
    if (!this.playing) void this.play()
  }
  private insertMelody = (target: MelodyTrack, notes: Note[], section?: Section) => {
    const { song } = this
    // Beside the other notes of the part it is moved by octaves like them.
    const up = song.tracks[target].octave * 12
    const sung = () => notes.map((n) => ({ ...n, pitch: n.pitch - up }))
    const next = section ? written(song, target, sung(), section) : withMelody(song, target, notes)
    if (!this.insert(target, next)) return
    const name = trackName(target, this.song)
    const labels = notes.map((n) => noteName(n.pitch))
    this.log({ text: "Singing · " + name, changes: labels, source: "record" })
    const count = plural(notes.length, "note")
    this.notify(name + " · " + count, labels.slice(0, 12).join("  "), false, "details")
    if (!this.playing) void this.play()
  }
  private insertTake = async (sung: Take, signal: AbortSignal, section?: Section): Promise<void> => {
    const { take: old } = this.project
    const take = section ? await punchIn(old, this.song, sung, section) : sung
    // After a change of tempo it takes seconds: there may be another song by now,
    // another recording under way, or one that has changed the voice to join.
    await this.unlocked(signal)
    if (signal.aborted) return
    if (section && this.project.take !== old) return this.insertTake(sung, signal, section)
    const song = section
      ? restBars(setTrack(this.song, "vocal", { enabled: true }), "vocal", barsOf(section), false)
      : setTrack(this.song, "vocal", { enabled: true, rests: undefined })
    if (!this.insert("vocal", song, take)) return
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
        this.replaceProject({ ...nameOf(file), ...project })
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
    const data = new Uint8Array(await file.arrayBuffer())
    const { song, bars, parts, left, meter } = readMidi(data)
    this.replaceProject({ song: validateSong(song), ...nameOf(file) })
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
    const { delivery = loopDelivery, format = "wav", depth = 24, picture } = settings
    const current = this.project
    const name = fileTitle(settings.name ?? this.title)
    // Ready at once, whatever else is being made.
    if (kind === "midi" || kind === "project") {
      const [content, type, extension] =
        kind === "midi"
          ? [encodeMidi(current.song), "audio/midi", "mid"]
          : [projectText(current), "application/json", "composer"]
      download(new Blob([content], { type }), name + "." + extension)
      return
    }
    if (this.exporting) {
      this.notify("One export at a time", "Wait for the one that is running, or cancel it.")
      return
    }
    const { signal } = (this.exportController = new AbortController())
    const progress = (fraction: number) => {
      const percent = Math.floor(fraction * 100)
      if (percent === this.progress) return
      this.progress = percent
      this.changed()
    }
    this.exporting = kind
    this.progress = 0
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
        const mp3 = format === "mp3"
        const part = mp3 ? (n: number) => progress(n / 2) : progress
        const { audio } = await renderMix(current, delivery, { signal, progress: part })
        if (mp3) {
          const { mp3Of } = await import("./audio/mp3.ts")
          const about = { title: this.title, song: current.song }
          file = await mp3Of(audio, about, { signal, progress: (n) => progress(0.5 + n / 2) })
        } else file = await waveOf(audio, depth)
        extension = format
      } else {
        const stems = await renderStems(current, delivery, { signal, progress })
        const files = stems.map(async ({ id, audio }, i) => {
          const name = String(i + 1).padStart(2, "0") + " " + stemName(id, current.song)
          return { name: name + ".wav", data: await waveOf(audio, depth) }
        })
        file = await zip(await Promise.all(files))
        extension = "zip"
      }
      if (!signal.aborted) download(file, name + "." + extension)
    } catch (error) {
      if (!signal.aborted) this.error(message(error))
    } finally {
      this.exporting = undefined
      this.progress = undefined
      this.exportController = undefined
      this.changed()
    }
  }

  dispose() {
    this.cancelExport()
    this.abortCommands()
    this.recorder.reset()
    this.engine.dispose()
    window.clearTimeout(this.hide)
    if (this.toSave) this.save()
    this.unwatch()
    window.removeEventListener("pagehide", this.pageHidden)
    window.removeEventListener("beforeunload", this.leaving)
    window.removeEventListener("pointerdown", this.press, true)
    window.removeEventListener("pointerup", this.press, true)
    window.removeEventListener("pointercancel", this.press, true)
    document.removeEventListener("fullscreenchange", this.syncFullscreen)
  }
}
