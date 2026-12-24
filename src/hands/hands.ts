import { arrangeTrack } from "../music/score.ts"
import { isPitched, secondsPerBeat, type Note, type TrackId } from "../music/session.ts"
import { clamp } from "../music/theory.ts"
import { maxNotes } from "../music/notation.ts"
import type { Studio } from "../studio.ts"
import { shownTrack } from "../ui/workspace.ts"
import { highest, lowest, nearestLine, noteFrom, withPlayed, type Played } from "./keys.ts"

type Held = { id: TrackId; pitch: number; velocity: number; from: number }
type Waiting = Played & { id: TrackId; due: number }
type Taking = {
  key: string
  // Notes played whose written end has not been reached yet. Written earlier,
  // the song would play them once more on top of the hand.
  waiting: Waiting[]
  // Tracks whose former part has made way for what is being played.
  fresh: Set<TrackId>
  clicks: OscillatorNode[]
  timer?: number
}
export type Midi = "missing" | "off" | "asking" | "refused" | "on"

let takes = 0

// Plays the selected track by hand, from the keys of the computer, those on the
// screen or a MIDI keyboard, and writes into the song what is played.
export class Hands {
  // The lowest note under the fingers.
  base = 60
  velocity = 0.8
  grid = 0.25
  // Whether a take adds to the part or starts it over.
  adding = false
  held: ReadonlyMap<string, Held> = new Map()
  midi: Midi = typeof navigator.requestMIDIAccess === "function" ? "off" : "missing"
  devices: string[] = []
  private taking?: Taking
  private access?: MIDIAccess
  // Keys let go while the pedal is down.
  private pedal = false
  private kept = new Set<string>()
  private studio: Studio
  private listeners = new Set<() => void>()

  constructor(studio: Studio) {
    this.studio = studio
    // Whoever has already said yes finds the keyboard ready.
    if (this.midi === "off")
      void navigator.permissions
        ?.query({ name: "midi" } as unknown as PermissionDescriptor)
        .then(({ state }) => (state === "granted" ? this.connect() : undefined))
        .catch(() => {})
    window.addEventListener("blur", this.rest)
    studio.subscribe(() => {
      if (this.taking && !this.starting && !studio.playing) this.stop()
      if (studio.locked && this.held.size) this.rest()
    })
  }
  private changed() {
    this.listeners.forEach((listener) => listener())
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  set(patch: Partial<Pick<Hands, "base" | "velocity" | "grid" | "adding">>) {
    Object.assign(this, patch)
    this.base = clamp(this.base, lowest, highest - 11)
    this.velocity = clamp(this.velocity, 0.1, 1)
    this.changed()
  }

  // The track under the hands. The voice is not played but sung.
  get track(): TrackId | undefined {
    const { song, selected } = this.studio
    const id = shownTrack(song, selected)
    return id === "vocal" ? undefined : id
  }

  get now() {
    return this.beat(performance.now())
  }
  // Beats since the song started, at the moment somebody heard and touched
  // something. Negative during the count-in.
  private beat(when: number) {
    const { engine, song } = this.studio
    const now = (engine.context?.currentTime ?? 0) - engine.monitorDelay
    const late = clamp((performance.now() - when) / 1000, 0, 0.25)
    return (now - late - engine.beatTime(0)) / secondsPerBeat(song)
  }

  press(source: string, pitch: number, velocity = this.velocity, when = performance.now()) {
    const id = this.track
    if (!id || this.studio.locked) return
    this.end(source, when)
    this.studio.engine.press(id, pitch, velocity)
    this.held = new Map(this.held).set(source, { id, pitch, velocity, from: this.beat(when) })
    this.changed()
    if (this.taking && !this.adding) this.startOver(id)
  }
  lift(source: string, when = performance.now()) {
    if (this.pedal && source.startsWith("midi")) this.kept.add(source)
    else this.end(source, when)
  }
  private end(source: string, when: number) {
    const key = this.held.get(source)
    this.kept.delete(source)
    if (!key) return
    const held = new Map(this.held)
    held.delete(source)
    this.held = held
    // The same note may be under a finger of the other hand.
    if (![...held.values()].some(({ id, pitch }) => id === key.id && pitch === key.pitch))
      this.studio.engine.lift(key.id, key.pitch)
    this.note(key, when)
    this.changed()
  }
  // Nothing goes on sounding when the page no longer hears the keys.
  rest = () => {
    this.pedal = false
    for (const source of this.held.keys()) this.end(source, performance.now())
  }
  dispose() {
    this.rest()
    this.stop()
    window.removeEventListener("blur", this.rest)
    if (this.access) for (const input of this.access.inputs.values()) input.onmidimessage = null
  }

  /* What is played becomes part of the song */

  get writing() {
    return !!this.taking
  }
  private starting = false
  // With the song stopped, four beats come before its first bar.
  async record() {
    const { studio: s } = this
    if (this.taking || !this.track || s.locked) return
    const taking: Taking = { key: "take-" + ++takes, waiting: [], fresh: new Set(), clicks: [] }
    this.taking = taking
    if (!s.playing) {
      this.starting = true
      this.changed()
      try {
        s.engine.seek()
        await s.engine.play(4)
        for (let i = 0; i < 4; i++) taking.clicks.push(s.engine.countIn(s.engine.beatTime(i - 4), !i))
      } catch {
        this.taking = undefined
        s.error("Audio is unavailable. Check the output and try again.")
      } finally {
        this.starting = false
      }
    }
    this.changed()
  }
  stop() {
    const { taking } = this
    if (!taking) return
    for (const source of [...this.held.keys()]) this.note(this.held.get(source)!, performance.now())
    this.write(Infinity)
    for (const click of taking.clicks) {
      try {
        click.stop()
      } catch {
        // It may have ended already.
      }
    }
    this.taking = undefined
    this.changed()
  }

  private startOver(id: TrackId) {
    const { taking, studio: s } = this
    if (!taking || taking.fresh.has(id)) return
    taking.fresh.add(id)
    s.track(id, { enabled: true, notes: this.beyond(id) }, taking.key)
  }
  // Bars left out of a shorter progression keep their notes.
  private beyond(id: TrackId): Note[] {
    const { song } = this.studio
    return (song.tracks[id].notes ?? []).filter((n) => n.at >= song.progression.length * 4)
  }
  private note({ id, pitch, velocity, from }: Held, when: number) {
    const { taking, studio: s } = this
    const to = this.beat(when)
    // Trying a note during the count-in is not part of the take, but the first
    // one may come a little early. After a seek the end may precede the start.
    if (!taking || !s.playing || from < -0.3 || to <= from) return
    const step = secondsPerBeat(s.song)
    const end = this.grid ? nearestLine(s.song, from, this.grid) + Math.max(this.grid, to - from) : to
    const due = when + Math.max(0, end + this.grid / 2 - to) * step * 1000 + 40
    taking.waiting.push({ id, pitch, velocity, from, to, due })
    this.plan()
  }
  private plan() {
    const { taking } = this
    if (!taking) return
    window.clearTimeout(taking.timer)
    if (!taking.waiting.length) return
    const next = Math.min(...taking.waiting.map(({ due }) => due))
    taking.timer = window.setTimeout(() => this.write(performance.now() + 5), next - performance.now())
  }
  private write(until: number) {
    const { taking, studio: s } = this
    if (!taking) return
    const ready = taking.waiting.filter(({ due }) => due <= until)
    taking.waiting = taking.waiting.filter(({ due }) => due > until)
    for (const id of new Set(ready.map((played) => played.id))) {
      if (!Object.hasOwn(s.song.tracks, id)) continue
      const played = ready.filter((one) => one.id === id)
      const part = s.song.tracks[id].notes ?? (taking.fresh.has(id) ? [] : arrangeTrack(s.song, id))
      const notes = withPlayed(s.song, id, part, played, this.grid)
      if (notes.length > maxNotes) s.error(`A track can hold up to ${maxNotes} notes.`)
      else s.track(id, { enabled: true, notes }, taking.key)
    }
    this.plan()
  }

  /* MIDI keyboards */

  async connect() {
    if (this.midi === "missing" || this.midi === "asking" || this.access) return
    this.midi = "asking"
    this.changed()
    try {
      this.access = await navigator.requestMIDIAccess()
      this.access.onstatechange = this.plug
      this.midi = "on"
      this.plug()
    } catch {
      this.midi = "refused"
      this.changed()
    }
  }
  private plug = () => {
    const inputs = [...this.access!.inputs.values()].filter(({ state }) => state === "connected")
    for (const input of inputs) input.onmidimessage = (e) => this.message(input.id, e)
    this.devices = inputs.map(({ name }) => name || "MIDI keyboard")
    // The keys of a cable pulled out are never let go.
    for (const source of [...this.held.keys()])
      if (source.startsWith("midi") && !inputs.some(({ id }) => source.startsWith("midi " + id)))
        this.end(source, performance.now())
    this.changed()
  }
  private message(device: string, { data, timeStamp }: MIDIMessageEvent) {
    const id = this.track
    if (!data || !id) return
    const [status, number, value] = data
    const source = "midi " + device + " " + number
    const kind = status & 0xf0
    if (kind === 0x90 && value) {
      const pitch = noteFrom(number, this.studio.song, id)
      if (pitch !== undefined) this.press(source, pitch, value / 127, timeStamp)
    } else if (kind === 0x80 || kind === 0x90) this.lift(source, timeStamp)
    else if (kind === 0xb0 && number === 64) {
      this.pedal = value >= 64
      if (!this.pedal) for (const kept of [...this.kept]) this.end(kept, timeStamp)
    }
  }
}

// Where the hands go on a track: around the notes it already has, or where the
// instrument usually plays.
export function homeOf(notes: Note[], id: TrackId) {
  if (!isPitched(id)) return 60
  const usual = id.startsWith("bass") ? 36 : 60
  if (!notes.length) return usual
  const middle = notes.reduce((sum, { pitch }) => sum + pitch, 0) / notes.length
  return clamp(Math.round((middle - 7) / 12) * 12, lowest, 96)
}
