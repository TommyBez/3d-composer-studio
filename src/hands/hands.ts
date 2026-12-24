import { isPitched, secondsPerBeat, type Note, type TrackId } from "../music/session.ts"
import type { Section } from "../music/section.ts"
import { clamp, mod } from "../music/theory.ts"
import type { Studio } from "../studio.ts"
import { shownTrack } from "../ui/workspace.ts"
import { highest, lowest, noteFrom } from "./keys.ts"
import { Take } from "./take.ts"

// A key that is down: the beat it was struck on, from the start of what goes
// round, and the time.
type Held = { id: TrackId; pitch: number; velocity: number; from: number; lap: Section; since: number }
export type Midi = "missing" | "off" | "asking" | "refused" | "on"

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
  private taking?: Take
  // The song is about to play for the take that has begun.
  private starting = false
  private clicks: OscillatorNode[] = []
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
      if (studio.locked) this.rest()
      const { taking } = this
      if (!taking) return
      const alive = taking.part && (studio.playing || this.starting)
      if (studio.locked || taking.over || !alive) this.stop()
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
    if (this.taking) return this.taking.id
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
    // A place in the song of now, should a bar be added before the key is lifted.
    const beat = this.starting ? -Infinity : this.beat(when)
    const { lap } = this.studio.engine
    const from = beat < 0 ? beat : mod(beat, lap.to - lap.from)
    this.held = new Map(this.held).set(source, { id, pitch, velocity, from, lap, since: when })
    this.changed()
    if (Take.counts(from)) this.taking?.begin()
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
    if (this.taking) this.write(this.taking, key, when)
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
  // With the song stopped, four beats come before its first bar.
  async record() {
    const { studio: s, track } = this
    if (this.taking || !track || s.locked) return
    this.taking = new Take(s, track, this)
    const { engine } = s
    if (!this.adding) engine.withhold(track)
    if (s.playing && engine.away) engine.seek(engine.home)
    // Stopped and started again before the song has begun, it begins once.
    if (!s.playing && !this.starting) {
      this.starting = true
      this.changed()
      try {
        engine.seek(engine.home)
        await engine.play(4)
      } catch {
        this.taking = undefined
        s.error("Audio is unavailable. Check the output and try again.")
      }
      this.starting = false
      // Somebody may have changed their mind meanwhile.
      if (!this.taking || !s.playing) {
        this.taking = undefined
        engine.withhold()
        engine.pause(true)
      } else this.clicks = [0, 1, 2, 3].map((i) => engine.countIn(engine.beatTime(i - 4), !i))
    }
    this.changed()
  }
  stop() {
    const { taking, starting, studio: s } = this
    if (!taking) return
    // Nothing can be written while a voice is recorded: it ends after that.
    if (s.locked) {
      taking.over = true
      return
    }
    // Every note tells the studio, and the studio tells the hands.
    this.taking = undefined
    const now = performance.now()
    for (const key of this.held.values()) this.write(taking, key, now)
    taking.end()
    s.engine.withhold()
    for (const click of this.clicks) {
      try {
        click.stop()
      } catch {
        // It may have ended already.
      }
    }
    this.clicks = []
    // Given up during the count-in, the song does not start by itself.
    if (!starting && s.playing && this.now < 0) s.engine.pause(true)
    this.changed()
  }
  private write(take: Take, { id, pitch, velocity, from, lap, since }: Held, when: number) {
    if (id !== take.id || since < take.since || !Take.counts(from)) return
    // By the clock on the wall: the song may have been moved or stopped.
    const to = from + Math.max(0, when - since) / 1000 / secondsPerBeat(this.studio.song)
    take.add({ pitch, velocity, from, to }, lap, when)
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
    if (!data) return
    const id = this.track
    const [status, number, value] = data
    const source = "midi " + device + " " + number
    const kind = status & 0xf0
    if (kind === 0x90 && value) {
      const pitch = id && noteFrom(number, this.studio.song, id)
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
