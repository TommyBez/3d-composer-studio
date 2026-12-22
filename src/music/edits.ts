import { arrangeTrack } from "./score.ts"
import {
  changeKey,
  instruments,
  isPitched,
  loopBeats,
  setTrack,
  styles,
  synthesis,
  synthParams,
  trackIds,
  tracks,
  validFigure,
  type Channel,
  type Instrument,
  type Note,
  type PianoPattern,
  type Song,
  type Style,
  type TrackId,
} from "./session.ts"
import { clamp, keyName, parseChord, plural } from "./theory.ts"

const pct = (value: number) => clamp(value, 0, 100) / 100
const number = (arg: string) => (/^-?\d{1,3}$/.test(arg) ? Number(arg) : NaN)

function withVelocity(token: string, defaultLevel: number) {
  const [field, level, ...extra] = token.split("@")
  if (extra.length) return
  const velocity = level === undefined ? defaultLevel : number(level) / 127
  if (velocity > 0 && velocity <= 1) return { field, velocity }
}

function noteSequence(args: string[], beats: number, id: TrackId): Note[] {
  const part: Note[] = []
  if (args.length > 64) return []
  for (const token of args) {
    const value = withVelocity(token, 0.84)
    if (!value) return []
    const fields = value.field.split(":")
    if (fields.length !== 3) return []
    const [start, midi, duration] = fields.map(number)
    if (!(start >= 0 && start < beats * 4 && midi >= 21 && midi <= 108 && duration > 0)) return []
    part.push({
      at: start / 4,
      pitch: id === "bass" ? clamp(midi, 24, 57) : midi,
      length: Math.min(duration / 4, beats - start / 4),
      velocity: value.velocity,
    })
  }
  if (!part.length) return part
  const phraseBeats = Math.ceil(Math.max(...part.map((n) => n.at + n.length)) / 4) * 4
  const repeated = [...part]
  for (let offset = phraseBeats; offset < beats; offset += phraseBeats) {
    for (const n of part) {
      if (n.at + offset >= beats) continue
      repeated.push({ ...n, at: n.at + offset, length: Math.min(n.length, beats - n.at - offset) })
    }
  }
  return repeated.sort((a, b) => a.at - b.at)
}

// Absolute attacks inside each written bar. The duration and velocity
// belong to a gesture, so later key and chord changes revoice it intact.
function comping(tokens: string[]): PianoPattern | undefined {
  const strokes: PianoPattern["strokes"] = []
  let bar = 0,
    previous = -1
  for (const token of tokens) {
    if (token === "|") {
      if (previous < 0 || ++bar >= 8) return
      previous = -1
      continue
    }
    const value = withVelocity(token, 0.8)
    if (!value) return
    const [position, duration = "2", ...rest] = value.field.split(":")
    const step = number(position),
      length = number(duration)
    if (rest.length || !(step > previous && step < 16 && length > 0 && length <= 16)) return
    const at = 4 * bar + step / 4
    const last = strokes.at(-1)
    if (last) last.length = Math.min(last.length, (at - last.at) * 0.97)
    strokes.push({ at, length: Math.min(length, 16 - step) * 0.24, velocity: value.velocity })
    previous = step
  }
  if (previous >= 0) return { period: 4 * (bar + 1), strokes }
}

const drums: Record<string, number> = { kick: 36, snare: 38, hat: 42, open: 46, tom: 41, rim: 37, crash: 49 }
function beatPattern(song: Song, lane: string, tokens: string[]) {
  const pitch = drums[lane]
  const bars = [new Map<number, number>()]
  for (const token of tokens) {
    const bar = bars.at(-1)!
    if (token === "|") {
      if (bars.length >= 8 || !bar.size) return
      bars.push(new Map())
      continue
    }
    const value = withVelocity(token, pitch === 42 ? 0.64 : 0.93)
    if (!value) return
    const step = number(value.field)
    if (!(step >= 0 && step < 16) || bar.has(step)) return
    bar.set(step, value.velocity)
  }
  if (!bars.at(-1)!.size) return
  const notes = arrangeTrack(song, "drums").filter(
    (n) => n.pitch !== pitch && !(pitch === 42 && n.pitch === 46),
  )
  for (let step = 0; step < loopBeats(song) * 4; step++) {
    const velocity = bars[Math.floor(step / 16) % bars.length].get(step % 16)
    if (!velocity) continue
    notes.push({ at: step / 4, pitch, length: pitch === 46 ? 0.46 : pitch === 49 ? 1.5 : 0.24, velocity })
  }
  return notes.sort((a, b) => a.at - b.at)
}

const params = {
  volume: "Volume",
  pan: "Pan",
  tone: "Filter",
  reverb: "Reverb",
  delay: "Delay",
  ...synthesis,
}
export const targets = ["bass", "lead", "piano", "vocal"] as const
export type CaptureTarget = (typeof targets)[number]
const controls = ["play", "pause", "rewind", "undo", "redo", "stopListening"] as const
export type Control = (typeof controls)[number]
const arity = new Map<string, number>([
  ...["unsolo", ...controls].map((op) => [op, 0] as const),
  ...[
    "on",
    "off",
    "solo",
    "up",
    "down",
    "vary",
    "bpm",
    "style",
    "master",
    "swing",
    "leslie",
    "phaser",
    "key",
    "hum",
    "record",
  ].map((op) => [op, 1] as const),
  ...["sound", ...Object.keys(params)].map((op) => [op, 2] as const),
])

export interface Changes {
  control?: Control
  capture?: CaptureTarget
  hum?: Exclude<CaptureTarget, "vocal">
  accepted: string[]
  rejected: string[]
  song: Song
  labels: string[]
  last?: TrackId
  needsVoice: boolean
}

// This interpreter receives model output only, never natural language. No files, code, network or
// permission changes are exposed to the language model.
export function applyEdits(original: Song, edits: string[], hasVoice = false): Changes {
  let song = original
  let last: TrackId | undefined,
    needsVoice = false
  let chordEdit = false,
    harmonyMuted = false
  let control: Control | undefined, capture: CaptureTarget | undefined, hum: Changes["hum"]
  const accepted: string[] = []
  const rejected: string[] = []
  const labels = new Set<string>()
  const add = (id: TrackId, patch: Partial<Channel>, label: string) => {
    if (id === "vocal" && patch.enabled && !hasVoice) {
      needsVoice = true
      patch.enabled = false
    }
    song = setTrack(song, id, patch)
    last = id
    labels.add(label)
  }
  function apply(edit: string) {
    const args = edit.trim().split(/\s+/)
    const [op, name, value, ...more] = args
    if (arity.has(op) && arity.get(op) !== args.length - 1) return false
    const n = number(name)
    if (controls.includes(edit as Control)) control = edit as Control
    else if (op === "record" && targets.includes(name as CaptureTarget)) capture = name as CaptureTarget
    else if (op === "hum" && (name === "lead" || name === "bass" || name === "piano")) hum = name
    else if (op === "style" && styles.includes(name as Style)) {
      song = { ...song, style: name as Style }
      labels.add(name)
    } else if (op === "bpm" && Number.isFinite(n)) {
      song = { ...song, bpm: clamp(n, 55, 200) }
      labels.add(song.bpm + " BPM")
    } else if (op === "master" && Number.isFinite(n)) {
      song = { ...song, volume: pct(n) }
      labels.add("Volume " + Math.round(song.volume * 100) + "%")
    } else if (op === "swing" && Number.isFinite(n)) {
      song = { ...song, swing: pct(n) }
      labels.add("Swing " + Math.round(song.swing * 100) + "%")
    } else if (op === "key" && name && parseChord(name)) {
      song = changeKey(song, name)
      labels.add("Key " + keyName(song.progression[0]))
    } else if (op === "chords" && name) {
      const chords = [name, ...(value ? [value] : []), ...more].map(parseChord)
      if (chords.length > 8 || !chords.every((c) => c !== null)) return false
      song = { ...song, progression: chords.map((c) => c.name) }
      chordEdit = true
      last = song.tracks.piano.enabled && !song.tracks.harmony.enabled ? "piano" : "harmony"
      labels.add(song.progression.join(" · "))
    } else if ((op === "leslie" || op === "phaser") && (name === "on" || name === "off")) {
      song = { ...song, [op]: name === "on" }
      labels.add((op === "leslie" ? "Leslie" : "Phaser") + (name === "off" ? " off" : ""))
    } else if (op === "unsolo") {
      for (const id of trackIds) if (song.tracks[id].solo) song = setTrack(song, id, { solo: false })
      labels.add("Full mix")
    } else if (op === "rhythm" && (name === "piano" || name === "harmony") && value) {
      const pattern = comping([value, ...more])
      if (!pattern) return false
      add(
        name,
        { enabled: true, pattern },
        tracks[name].name + " · " + plural(pattern.strokes.length, "chord"),
      )
    } else if (op === "rhythm" && Object.hasOwn(drums, name) && value) {
      const notes = beatPattern(song, name, [value, ...more])
      if (!notes) return false
      add("drums", { enabled: true, notes }, "Drums · " + name)
    } else if (trackIds.includes(name as TrackId)) {
      const id = name as TrackId
      const target = tracks[id]
      const current = song.tracks[id]
      const amount = number(value)
      const before = song
      switch (op) {
        case "on":
          add(id, { enabled: true, volume: current.volume || 0.7 }, target.name)
          break
        case "off":
          if (id === "harmony") harmonyMuted = true
          add(id, { enabled: false }, target.name + " off")
          break
        case "solo":
          for (const other of trackIds)
            if (song.tracks[other].solo) song = setTrack(song, other, { solo: false })
          add(id, { enabled: true, solo: true }, target.name + " · Solo")
          break
        case "sound":
          if (target.sounds.includes(value as Instrument)) {
            const instrument = value as Instrument
            add(id, { instrument, enabled: true, volume: current.volume || 0.7 }, instruments[instrument])
          }
          break
        case "vary":
          if (id !== "vocal")
            add(
              id,
              { variant: (current.variant + 1) % 12, enabled: true, notes: undefined },
              target.name + " · Variation",
            )
          break
        case "up":
        case "down":
          if (isPitched(id))
            add(
              id,
              { octave: clamp(current.octave + (op === "up" ? 1 : -1), -2, 2) },
              target.name + " · " + (op === "up" ? "+1" : "−1") + " octave",
            )
          break
        case "figure": {
          if (!value || id === "drums" || id === "vocal") break
          const bars = [value, ...more]
          const figure = bars.join("")
          if (bars.every((bar) => bar.length % 16 === 0) && validFigure(figure)) {
            add(id, { enabled: true, figure }, target.name + " · New pattern")
          }
          break
        }
        case "notes": {
          if (!value || !isPitched(id)) break
          const notes = noteSequence([value, ...more], loopBeats(song), id)
          if (notes.length)
            add(id, { enabled: true, notes }, target.name + " · " + plural(notes.length, "note"))
          break
        }
        case "volume":
        case "reverb":
        case "tone":
        case "pan":
        case "delay":
        case "attack":
        case "release":
        case "touch":
        case "motion":
          if (!Number.isFinite(amount) || (id === "vocal" && Object.hasOwn(synthesis, op))) break
          add(
            id,
            { [op]: op === "pan" ? pct(amount) * 2 - 1 : pct(amount) },
            params[op] + " · " + target.name + " " + Math.round(pct(amount) * 100) + "%",
          )
          break
      }
      return before !== song
    } else return false
    return true
  }
  for (const [index, edit] of edits.entries()) {
    if (index >= 24 || typeof edit !== "string" || edit.length > 950 || !apply(edit)) rejected.push(edit)
    else accepted.push(edit)
  }
  // A chord progression provides a default bed only if the arrangement
  // has no keyboard. In particular, "chords" + "sound piano" is one part.
  if (chordEdit && !song.tracks.harmony.enabled && !song.tracks.piano.enabled && !harmonyMuted) {
    song = setTrack(song, "harmony", { enabled: true, volume: song.tracks.harmony.volume || 0.66 })
  }
  return { song, labels: [...labels], last, needsVoice, control, capture, hum, accepted, rejected }
}

// Inspect individual edits for diagnostics, then validate their dependencies
// before committing any change or starting playback.
export function scoreError({ rejected }: Changes): string | undefined {
  // A failed progression changes the available time range for every track.
  // Never start an unrelated default pattern when the model actually wrote
  // a part but the score reader couldn't represent it.
  for (const edit of rejected) {
    if (typeof edit !== "string") continue
    const [op, ...fields] = edit.trim().split(/\s+/)
    if (!["chords", "key", "notes", "figure", "rhythm"].includes(op)) continue
    const bad = op === "chords" || op === "key" ? fields.find((s) => !parseChord(s)) : undefined
    const error = bad ? "Unrecognized chord · " + bad.slice(0, 20) : "Invalid musical sequence"
    return error
  }
}

function describePattern({ period, strokes }: PianoPattern) {
  const bars = Array.from({ length: period / 4 }, () => [] as string[])
  for (const stroke of strokes.slice(0, 20)) {
    const bar = Math.floor(stroke.at / 4)
    bars[bar].push(
      Math.min(15, Math.round((stroke.at % 4) * 4)) +
        ":" +
        Math.max(1, Math.round(stroke.length * 4)) +
        "@" +
        Math.round(stroke.velocity * 127),
    )
  }
  return (
    "rhythm/" +
    bars.length +
    " bars " +
    bars.map((b) => b.join(" ")).join(" | ") +
    (strokes.length > 20 ? " …" : "")
  )
}

export function describe(song: Song, last?: TrackId, hasVoice = false) {
  const percent = (n: number) => Math.round(n * 100)
  const parts = trackIds
    .filter((id) => song.tracks[id].enabled)
    .map((id) => {
      const c = song.tracks[id]
      const notes = c.notes
        ?.slice(0, 20)
        .map((n) => {
          const note = [Math.round(n.at * 4), n.pitch, Math.max(1, Math.round(n.length * 4))].join(":")
          return n.velocity === 0.84 ? note : note + "@" + Math.round(n.velocity * 127)
        })
        .join(" ")
      const params = synthParams
        .filter((key) => c[key] !== undefined)
        .map((key) => key + "=" + percent(c[key]!))
      const bars = c.figure?.match(/.{16}/g)?.join(" ")
      return [
        id,
        c.instrument,
        c.solo ? "SOLO" : "",
        "volume=" + percent(c.volume),
        "tone=" + percent(c.tone),
        "reverb=" + percent(c.reverb),
        "delay=" + percent(c.delay),
        "pan=" + percent((c.pan + 1) / 2),
        "octave=" + c.octave,
        ...params,
        c.pattern ? describePattern(c.pattern) : bars || notes || "",
      ]
        .filter(Boolean)
        .join(" ")
    })
  return [
    song.style +
      ", " +
      song.bpm +
      " BPM, swing " +
      percent(song.swing) +
      ", master " +
      percent(song.volume) +
      ".",
    "Chords: " +
      song.progression.join(" ") +
      ". Leslie " +
      (song.leslie ? "on" : "off") +
      ", phaser " +
      (song.phaser ? "on" : "off") +
      ".",
    "Active tracks: " + (parts.join("; ") || "none") + ".",
    "Recorded vocal: " + (hasVoice ? "yes" : "no") + ". Last track: " + (last ?? "harmony") + ".",
  ].join("\n")
}
