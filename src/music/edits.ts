import { house } from "../audio/house.ts"
import { changeChords, restText } from "./bars.ts"
import { entry, type SynthSound } from "./catalog.ts"
import {
  drumLanes,
  inOrder,
  laneHit,
  lanesOf,
  maxNotes,
  readLane,
  readNotes,
  readPattern,
  writeLane,
  writeNotes,
  writePattern,
} from "./notation.ts"
import { wholePart } from "./score.ts"
import {
  addTrack,
  changeKey,
  duckOf,
  echoes,
  echoOf,
  feelOf,
  feels,
  instruments,
  isExtra,
  isPitched,
  isTrackId,
  loopBeats,
  mastering,
  masterParams,
  maxBars,
  removeTrack,
  repeatsOf,
  roleOf,
  session,
  setTrack,
  spaces,
  strip,
  stripParams,
  styleInfo,
  styles,
  swingsOf,
  synthesis,
  synthParams,
  trackIds,
  trackName,
  tracks,
  validFigure,
  type Channel,
  type Echo,
  type ExtraId,
  type Feel,
  type Instrument,
  type Note,
  type PlayedRole,
  type Song,
  type Style,
  type TrackId,
} from "./session.ts"
import { clamp, keyName, parseChord, plural } from "./theory.ts"

// What a request, its answer and the description of the song may weigh.
export const limits = { prompt: 2000, state: 48000, described: 40000, edits: 160, edit: 6000 }

const pct = (value: number) => clamp(value, 0, 100) / 100
const percent = (n: number) => Math.round(n * 100)
const number = (arg = "") => (/^-?\d{1,3}$/.test(arg) ? Number(arg) : NaN)
const isPercussion = (id: TrackId) => roleOf(id) === "drums" || roleOf(id) === "percussion"
const isKeyboard = (id: TrackId) => roleOf(id) === "piano" || roleOf(id) === "harmony"
export const isWritten = (c: Channel) => !!(c.notes || c.figure || c.pattern)
// As the knobs show them: the bands of the equalizer in dB, all the rest in percent.
const shown = (param: string, value: number, reach: number) => {
  if (!["low", "mid", "high"].includes(param)) return percent(value) + "%"
  const db = Math.round((value * 2 - 1) * reach * 10) / 10
  return (db < 0 ? "−" : db ? "+" : "") + Math.abs(db).toFixed(1) + " dB"
}

// A preset brings its feel. The tempo, the instruments and whatever has been
// written stay as they are.
export function applyStyle(song: Song, style: Style): Song {
  const { swing } = styleInfo[style]
  return { ...song, style, swing, swings: undefined, feel: undefined, duck: undefined }
}

// Drop an added track, or bring one of the first eight back to how it started.
// Settings left behind would bend the next part written there, unseen.
export function dropTrack(song: Song, id: TrackId): Song {
  if (isExtra(id)) return removeTrack(song, id)
  if (id === "vocal") return setTrack(song, id, { enabled: false, rests: undefined })
  return { ...song, tracks: { ...song.tracks, [id]: session().tracks[id] } }
}

// The hits of a hand percussion move to the matching ones of the next. One that
// has fewer of them does not make the others forgotten: whoever tries a few
// instruments always starts from the rhythm as it was written.
const origins = new WeakMap<Note[], { notes: Note[]; instrument: Instrument }>()
export function changeSound(song: Song, id: TrackId, instrument: Instrument): Partial<Channel> {
  const { notes } = song.tracks[id]
  if (!notes || roleOf(id) !== "percussion") return { instrument }
  const origin = origins.get(notes) ?? { notes, instrument: song.tracks[id].instrument }
  if (instrument === origin.instrument) return { instrument, notes: origin.notes }
  const [from, to] = [origin.instrument, instrument].map((sound) => [...lanesOf(sound).values()])
  const moved = (hit: number) => to[Math.max(0, from.indexOf(hit)) % to.length]
  const next = origin.notes.map((n) => ({ ...n, pitch: moved(n.pitch) }))
  origins.set(next, origin)
  return { instrument, notes: next }
}

// The other edits of an answer depend on this one: apply all of them or none.
class Blocking extends Error {}
function anotherTrack(song: Song, role: PlayedRole, id?: ExtraId) {
  try {
    return addTrack(song, role, {}, id)
  } catch (error) {
    throw new Blocking((error as Error).message)
  }
}
const chord = (symbol: string) => {
  const parsed = parseChord(symbol)
  if (!parsed) throw new Blocking("Unrecognized chord · " + symbol.slice(0, 20))
  return parsed.name
}

const switchedOn = (channel: Channel) => ({ enabled: true, volume: channel.volume || 0.7 })

const isAutomatic = (channel: Channel) => channel.enabled && !isWritten(channel)
type Player = (typeof styleInfo)[Style]["band"][number]
const plays = (song: Song, id: TrackId, [role, sound]: Player) =>
  roleOf(id) === role && song.tracks[id].instrument === sound && song.tracks[id].enabled

// The tracks that are the band of a preset, the largest one. It is still the
// same band if one of its players was turned off or given another instrument.
function currentBand(song: Song) {
  let largest: TrackId[] = []
  for (const style of styles) {
    const found: TrackId[] = []
    for (const player of styleInfo[style].band) {
      const id = trackIds(song).find((id) => !found.includes(id) && plays(song, id, player))
      if (id) found.push(id)
    }
    const { length } = styleInfo[style].band
    if (found.length >= (length > 4 ? length - 1 : length) && found.length > largest.length) largest = found
  }
  return largest
}

// The players of the preset join the song without replacing an instrument that
// somebody chose: each one takes a track that already plays that sound, or one
// that is off and unwritten, or a new one. Only a previous band makes room for
// the next, or trying two presets would pile up two bands. Its written parts
// stay, and so does the form of the song: who takes a place rests where the one
// before did.
export function playBand(song: Song) {
  const { band } = styleInfo[song.style]
  const leaving = new Set(currentBand(song).filter((id) => isAutomatic(song.tracks[id])))
  for (const player of band) {
    const stays = [...leaving].find((id) => plays(song, id, player))
    if (stays) leaving.delete(stays)
  }
  const form = new Map([...leaving].map((id) => [id, song.tracks[id].rests]))
  for (const id of leaving) song = dropTrack(song, id)
  const busy = new Set<TrackId>()
  for (const player of band) {
    const [role, sound] = player
    const others = trackIds(song).filter((id) => roleOf(id) === role && !busy.has(id))
    let id =
      others.find((id) => plays(song, id, player)) ??
      others.find((id) => !song.tracks[id].enabled && !isWritten(song.tracks[id]))
    if (!id) {
      ;({ song, id } = anotherTrack(song, role))
      // Two basses at full voice would cover everybody else.
      if (role === "bass") song = setTrack(song, id, { volume: 0.5 })
    }
    busy.add(id)
    if (isWritten(song.tracks[id])) continue
    const rests = form.get(id)
    song = setTrack(song, id, {
      instrument: sound,
      ...switchedOn(song.tracks[id]),
      ...(rests && { rests }),
    })
    // Two different bass lines would collide, so the second doubles the first.
    if (role === "bass") {
      const first = trackIds(song).find((id) => roleOf(id) === role && isAutomatic(song.tracks[id]))!
      song = setTrack(song, id, { variant: song.tracks[first].variant })
    }
  }
  return song
}

export const params = {
  volume: "Volume",
  pan: "Pan",
  tone: "Filter",
  reverb: "Reverb",
  delay: "Delay",
  ...strip,
  ...synthesis,
}
const isParam = (op: string): op is keyof typeof params => Object.hasOwn(params, op)
const isFinishing = (name: string): name is keyof typeof mastering => Object.hasOwn(mastering, name)
export const echoNames: Record<Echo, string> = {
  0.25: "1/16",
  0.5: "1/8",
  0.75: "1/8 dotted",
  1: "1/4",
  1.5: "1/4 dotted",
  2: "1/2",
}
export const targets = ["bass", "lead", "piano", "vocal"] as const
export type CaptureTarget = (typeof targets)[number]
const controls = ["play", "pause", "rewind", "undo", "redo", "stopListening"] as const
export type Control = (typeof controls)[number]
const arity = new Map<string, number>([
  ...["unsolo", "band", ...controls].map((op) => [op, 0] as const),
  ...[
    "on",
    "off",
    "remove",
    "solo",
    "up",
    "down",
    "vary",
    "bpm",
    "feel",
    "duck",
    "space",
    "leslie",
    "phaser",
    "key",
    "hum",
    "record",
  ].map((op) => [op, 1] as const),
  ...["sound", ...Object.keys(params)].map((op) => [op, 2] as const),
])
// These write a part, and give an added track its first sound.
const writing = ["notes", "add", "figure", "rhythm"]
const starting = ["sound", "on", ...writing]
const plain = (name: string) =>
  name
    .toLowerCase()
    .replaceAll("&", "and")
    .replace(/[^a-z]/g, "")

// Bars counted from one, alone or in a row: 1-4 16.
function readRests(words: string[], count: number) {
  if (["none", "off"].includes(words.join())) return []
  const rows = words.join(" ").match(/[^\s,|]+/g)
  if (!rows) throw new Error("There are no bars")
  return rows.flatMap((row) => {
    const [, first, last = first] = /^(\d{1,3})(?:[-–](\d{1,3}))?$/.exec(row) ?? []
    if (!(Number(first) >= 1 && Number(last) >= Number(first)))
      throw new Error("Invalid bars · " + row.slice(0, 20))
    if (Number(last) > count) throw new Error(`Bar ${last} does not exist, the last one is ${count}`)
    return Array.from({ length: Number(last) - Number(first) + 1 }, (_, i) => Number(first) - 1 + i)
  })
}

export interface Changes {
  control?: Control
  capture?: CaptureTarget
  hum?: Exclude<CaptureTarget, "vocal">
  accepted: string[]
  rejected: string[]
  // Why the first rejected edit could not be read, and whether the others
  // depend on it.
  problem?: string
  blocked: boolean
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
    harmonyMuted = false,
    beat = false
  let control: Control | undefined, capture: CaptureTarget | undefined, hum: Changes["hum"]
  let problem: string | undefined,
    blocked = false
  const accepted: string[] = []
  const rejected: string[] = []
  const labels = new Set<string>()
  const unread = new Set<TrackId>()
  const removed = new Set<TrackId>()
  const add = (id: TrackId, patch: Partial<Channel>, label: string) => {
    if (id === "vocal" && (patch.enabled || patch.solo) && !hasVoice) {
      needsVoice = true
      patch.enabled = false
    }
    song = setTrack(song, id, patch)
    last = id
    labels.add(label)
  }
  const change = (patch: Partial<Song>, label: string) => {
    song = { ...song, ...patch }
    labels.add(label)
  }
  // What the track is playing, as notes. An automatic part counts only if it
  // was there before this answer: a new part starts from silence.
  function playing(id: TrackId): Note[] {
    const channel = song.tracks[id]
    if (channel.notes) return channel.notes
    const known = Object.hasOwn(original.tracks, id) && original.tracks[id].enabled && !removed.has(id)
    return isWritten(channel) || known ? wholePart(song, id) : []
  }
  function write(id: TrackId, notes: Note[], label: string) {
    if (notes.length > maxNotes) throw new Error(`A track can hold up to ${maxNotes} notes`)
    add(id, { enabled: true, notes }, label)
    if (isPercussion(id) && notes.length) beat = true
  }
  function rhythm(name: string, args: string[]) {
    const id = drumLanes.has(name) ? "drums" : (name as TrackId)
    const bars = song.progression.length
    const { instrument } = song.tracks[id]
    if (isKeyboard(id)) {
      const pattern = readPattern(args, bars)
      add(
        id,
        { enabled: true, pattern },
        trackName(id, song) + " · " + plural(pattern.strokes.length, "chord"),
      )
      return
    }
    if (!isPercussion(id)) throw new Error("A rhythm needs chords, drums or percussion")
    const [lane, ...rest] = id === name ? args : [name, ...args]
    let hit = laneHit(instrument, lane)
    let tokens = rest
    // An instrument with a single sound does not need its name.
    if (hit === undefined && lanesOf(instrument).size === 1) {
      hit = laneHit(instrument, "1")
      tokens = args
    }
    if (hit === undefined) throw new Error("Unknown lane · " + lane.slice(0, 20))
    if (!tokens.length) throw new Error("There are no hits")
    const others = playing(id).filter((n) => n.pitch !== hit && !(hit === 42 && n.pitch === 46))
    const notes = tokens.join() === "off" ? [] : readLane(tokens, bars, hit)
    write(id, inOrder([...others, ...notes]), trackName(id, song) + " · " + lane)
  }
  function clear(id: TrackId, first: string, second = first) {
    if (id === "vocal") throw new Error("A recorded voice has no written notes")
    const label = trackName(id, song) + " · Cleared"
    if (!first) return add(id, { notes: [] }, label)
    const [from, to] = [number(first) - 1, number(second)].map((bar) => bar * 4)
    if (!(from >= 0 && to > from && to <= loopBeats(song)))
      throw new Error("Invalid bars · " + first + " " + second)
    const notes = playing(id)
      .filter((n) => n.at < from || n.at >= to)
      .map((n) => (n.at < from && n.at + n.length > from ? { ...n, length: from - n.at } : n))
    add(id, { notes }, label)
  }
  function apply(edit: string) {
    const args = edit.trim().split(/\s+/)
    const [op, name, value, ...more] = args
    if (arity.has(op) && arity.get(op) !== args.length - 1) return false
    const n = number(name)
    if (controls.includes(edit as Control)) control = edit as Control
    else if (op === "record" && targets.includes(name as CaptureTarget)) capture = name as CaptureTarget
    else if (op === "hum" && (name === "lead" || name === "bass" || name === "piano")) hum = name
    else if (op === "style") {
      const style = styles.find((style) => plain(style) === plain(args.slice(1).join(" ")))
      if (!style) throw new Error("Unknown style · " + args.slice(1).join(" ").slice(0, 20))
      song = applyStyle(song, style)
      labels.add(style === "Free" ? "No style" : style)
    } else if (op === "band") {
      song = playBand(song)
      labels.add("Band · " + song.style)
    } else if (op === "bpm" && Number.isFinite(n)) {
      const bpm = clamp(n, 55, 200)
      change({ bpm }, bpm + " BPM")
    } else if (op === "master" && args.length < 4) {
      // Without a name it is the main volume.
      const param = value === undefined ? "volume" : name
      const level = pct(number(value ?? name))
      if (!Number.isFinite(level)) return false
      if (param === "volume") change({ volume: level }, "Volume " + percent(level) + "%")
      else if (isFinishing(param))
        change(
          { master: { ...song.master, [param]: level } },
          "Master · " + mastering[param] + " " + shown(param, level, house.tone),
        )
      else throw new Error("Unknown finishing · " + param.slice(0, 20))
    } else if (op === "space") {
      const space = spaces.find((space) => plain(space) === plain(name))
      if (!space) throw new Error("Unknown space · " + name.slice(0, 20))
      change({ space }, "Space · " + space)
    } else if (op === "echo" && name && !more.length) {
      // Any other number was meant as an amount, and would change the time.
      const echo = echoes.find((beats) => beats * 4 === n)
      if (!echo) throw new Error("Invalid echo · " + name.slice(0, 20))
      const label = "Echo " + echoNames[echo]
      const repeats = pct(number(value))
      if (value === undefined) change({ echo }, label)
      else if (Number.isFinite(repeats))
        change({ echo, repeats }, label + " · Repeats " + percent(repeats) + "%")
      else return false
    } else if (op === "swing" && Number.isFinite(n) && !more.length) {
      if (value && value !== "8" && value !== "16") return false
      change(
        { swing: pct(n), ...(value && { swings: value === "8" ? 8 : 16 }) },
        "Swing " + percent(pct(n)) + "%",
      )
    } else if (op === "feel" && feels.includes(name as Feel)) {
      change({ feel: name as Feel }, "Feel " + name)
    } else if (op === "duck" && Number.isFinite(n)) {
      change({ duck: pct(n) * 1.2 }, "Duck " + percent(pct(n)) + "%")
    } else if (op === "key" && name) {
      song = changeKey(song, chord(name))
      labels.add("Key " + keyName(song.progression[0]))
    } else if (op === "chords" && name) {
      const progression = args
        .slice(1)
        .filter((symbol) => symbol !== "|")
        .map(chord)
      if (progression.length > maxBars) throw new Blocking(`A song can have up to ${maxBars} bars`)
      if (!progression.length) return false
      const { piano, harmony } = song.tracks
      song = changeChords(song, progression)
      labels.add(progression.slice(0, 8).join(" · ") + (progression.length > 8 ? " …" : ""))
      chordEdit = true
      last = piano.enabled && !harmony.enabled ? "piano" : "harmony"
    } else if ((op === "leslie" || op === "phaser") && (name === "on" || name === "off")) {
      change(
        { [op]: name === "on" },
        (op === "leslie" ? "Leslie" : "Phaser") + (name === "off" ? " off" : ""),
      )
    } else if (op === "unsolo") {
      for (const id of trackIds(song)) if (song.tracks[id].solo) song = setTrack(song, id, { solo: false })
      labels.add("Full mix")
    } else if (op === "rhythm" && value && drumLanes.has(name)) rhythm(name, [value, ...more])
    else if (name && (starting.includes(op) || Object.hasOwn(song.tracks, name))) {
      if (!isTrackId(name)) throw new Error("Unknown track · " + name.slice(0, 20))
      const id = name
      if (!Object.hasOwn(song.tracks, id))
        ({ song } = anotherTrack(song, roleOf(id) as PlayedRole, id as ExtraId))
      const title = trackName(id, song)
      const current = song.tracks[id]
      const amount = number(value)
      const before = song
      switch (op) {
        case "on":
          add(id, switchedOn(current), title)
          break
        case "off":
          if (id === "harmony") harmonyMuted = true
          add(id, { enabled: false }, title + " off")
          break
        case "remove":
          if (id === "harmony") harmonyMuted = true
          song = dropTrack(song, id)
          removed.add(id)
          if (last === id) last = undefined
          labels.add(title + " removed")
          break
        case "solo":
          for (const other of trackIds(song))
            if (song.tracks[other].solo) song = setTrack(song, other, { solo: false })
          add(id, { solo: true, volume: current.volume || 0.7 }, title + " · Solo")
          break
        case "sound": {
          const instrument = value as Instrument
          if (!tracks[roleOf(id)].sounds.includes(instrument))
            throw new Error("Unavailable sound · " + value.slice(0, 20))
          add(id, { ...changeSound(song, id, instrument), ...switchedOn(current) }, instruments[instrument])
          break
        }
        case "vary":
          if (id !== "vocal")
            add(
              id,
              { variant: (current.variant + 1) % 12, enabled: true, notes: undefined },
              title + " · Variation",
            )
          break
        case "up":
        case "down":
          if (isPitched(id))
            add(
              id,
              { octave: clamp(current.octave + (op === "up" ? 1 : -1), -2, 2) },
              title + " · " + (op === "up" ? "+1" : "−1") + " octave",
            )
          break
        case "figure": {
          const bars = [value, ...more].filter((bar) => bar && bar !== "|")
          const figure = bars.join("")
          if (roleOf(id) === "drums" || id === "vocal") throw new Error("A figure needs a melodic track")
          if (!bars.every((bar) => bar.length % 16 === 0) || !validFigure(figure))
            throw new Error("Invalid figure, each bar has 16 characters")
          add(id, { enabled: true, figure }, title + " · New pattern")
          if (isPercussion(id)) beat = true
          break
        }
        case "notes":
        case "add": {
          if (id === "vocal") throw new Error("Notes need an instrument")
          if (!value) throw new Error("There are no notes")
          const notes = readNotes(
            [value, ...more],
            song.progression.length,
            isPercussion(id) ? current.instrument : undefined,
            op === "add" ? playing(id) : undefined,
          )
          write(id, notes, title + " · " + plural(notes.length, "note"))
          break
        }
        case "rhythm":
          if (!value) throw new Error("There are no attacks")
          rhythm(id, [value, ...more])
          break
        case "clear": {
          // 5-8 is the same as 5 8.
          const row = /^\d+-\d+$/.test(value) ? value.split("-") : [value]
          const [first, second, ...others] = [...row, ...more]
          if (others.length) return false
          clear(id, first, second)
          break
        }
        case "rest": {
          song = setTrack(song, id, { rests: readRests([value, ...more], song.progression.length) })
          last = id
          const bars = restText(song, id).replaceAll(" ", ", ")
          labels.add(
            title + " · " + (bars ? "Rests in bar" + (Number(bars) ? " " : "s ") + bars : "No rests"),
          )
          break
        }
        default:
          if (!isParam(op) || !Number.isFinite(amount)) break
          if (id === "vocal" && Object.hasOwn(synthesis, op)) break
          add(
            id,
            { [op]: op === "pan" ? pct(amount) * 2 - 1 : pct(amount) },
            params[op] + " · " + title + " " + shown(op, pct(amount), house.band),
          )
      }
      return before !== song
    } else return false
    return true
  }
  for (const [index, edit] of edits.entries()) {
    const before = song
    let done = false
    try {
      done = index < limits.edits && typeof edit === "string" && edit.length <= limits.edit && apply(edit)
    } catch (error) {
      problem ??= (error as Error).message
      const [op, name] = edit.trim().split(/\s+/)
      const id = drumLanes.has(name) ? "drums" : name
      if (writing.includes(op) && isTrackId(id)) unread.add(id)
      blocked ||= error instanceof Blocking
    }
    if (done) accepted.push(edit)
    else {
      song = before
      rejected.push(edit)
    }
  }
  // Never start an automatic part when the model actually wrote one but the
  // score reader could not represent it.
  for (const id of unread) {
    const was = Object.hasOwn(original.tracks, id) ? original.tracks[id] : undefined
    if (!Object.hasOwn(song.tracks, id) || isWritten(song.tracks[id])) continue
    if (was?.enabled && !removed.has(id)) continue
    song = was && !removed.has(id) ? { ...song, tracks: { ...song.tracks, [id]: was } } : dropTrack(song, id)
    if (last === id) last = undefined
  }
  if (unread.size && same(song, original)) {
    song = original
    labels.clear()
  }
  // A chord progression provides a default bed only if nobody plays it yet: no
  // keyboard, and no part that the composer has written. An answer that writes
  // a beat with its chords wants the length, not the bed.
  const played = trackIds(song).some((id) => {
    const channel = song.tracks[id]
    return channel.enabled && isPitched(id) && (isKeyboard(id) || isWritten(channel))
  })
  if (chordEdit && !played && !beat && !harmonyMuted && !unread.size)
    song = setTrack(song, "harmony", { enabled: true, volume: song.tracks.harmony.volume || 0.66 })
  return {
    song,
    labels: [...labels],
    last,
    needsVoice,
    control,
    capture,
    hum,
    accepted,
    rejected,
    problem,
    blocked,
  }
}

const same = ({ tracks: a, ...one }: Song, { tracks: b, ...two }: Song) =>
  Object.keys({ ...one, ...two }).every(
    (key) => one[key as keyof typeof one] === two[key as keyof typeof two],
  ) && Object.keys({ ...a, ...b }).every((id) => a[id as TrackId] === b[id as TrackId])

// Inspect individual edits for diagnostics, then validate their dependencies
// before committing any change or starting playback. A part that could not be
// read leaves the others in place, unless there is nothing else.
export function scoreError({ problem, blocked, labels }: Changes): string | undefined {
  if (blocked || !labels.length) return problem
}

// The part of a track in the words of the composer, ready to be written again.
function describePart(song: Song, id: TrackId) {
  const { notes, figure, pattern, variant, instrument } = song.tracks[id]
  const bars = song.progression.length
  if (id === "vocal") return ""
  if (figure) return "figure " + id + " " + figure.match(/.{16}/g)!.join(" ")
  if (pattern) return "rhythm " + id + " " + writePattern(pattern, bars)
  if (!notes) {
    // The lanes that stay when only some of them are rewritten.
    const hits = new Set(isPercussion(id) ? wholePart(song, id).map((n) => n.pitch) : [])
    const lanes = [...lanesOf(instrument)].filter(([, hit]) => hits.has(hit)).map(([name]) => name)
    return (
      `automatic part, ${song.style} preset, variation ${variant}` +
      (lanes.length ? ", lanes: " + lanes.join(" ") : "")
    )
  }
  const sounding = notes.filter((n) => n.at < loopBeats(song))
  if (!sounding.length) return "clear " + id
  if (!isPercussion(id)) return "notes " + id + " " + writeNotes(sounding, bars)
  return [...lanesOf(instrument)]
    .map(([name, hit]) => [name, writeLane(sounding, bars, hit)])
    .filter(([, hits]) => hits)
    .map(([name, hits]) => ["rhythm", id, name, hits].join(" "))
    .join("\n")
}

// The state the model works on. If the whole score does not fit, the parts that
// matter least are summed up first: silent tracks, then the added ones.
export function describe(song: Song, last?: TrackId, hasVoice = false) {
  const focus = last && Object.hasOwn(song.tracks, last) ? last : "harmony"
  const bars = song.progression.length
  const parts = trackIds(song)
    .filter(
      (id) =>
        song.tracks[id].enabled ||
        song.tracks[id].solo ||
        isWritten(song.tracks[id]) ||
        isExtra(id) ||
        restText(song, id),
    )
    .map((id) => {
      const c = song.tracks[id]
      const levels = [...stripParams, ...synthParams]
        .filter((key) => c[key] !== undefined)
        .map((key) => key + "=" + percent(c[key]!))
      const rests = restText(song, id)
      const head = [
        id,
        c.name ? JSON.stringify(c.name) : "",
        c.instrument + (id === "vocal" ? "" : ` (${entry(c.instrument as SynthSound).family})`),
        c.enabled ? "" : "OFF",
        c.solo ? "SOLO" : "",
        "volume=" + percent(c.volume),
        "tone=" + percent(c.tone),
        "reverb=" + percent(c.reverb),
        "delay=" + percent(c.delay),
        "pan=" + percent((c.pan + 1) / 2),
        c.octave ? "octave=" + c.octave : "",
        ...levels,
        c.notes?.some((n) => n.expression) ? "sung" : "",
      ]
      const weight = !c.enabled ? 0 : id === focus ? 3 : isExtra(id) ? 1 : 2
      return {
        id,
        head: head.filter(Boolean).join(" ") + (rests && `\nrest ${id} ${rests}`),
        part: describePart(song, id),
        weight,
      }
    })
  // Only what somebody has chosen, in the words that change it.
  const { space, echo, repeats, master } = song
  const whole = [
    space && "space " + space.toLowerCase(),
    (echo ?? repeats) !== undefined && `echo ${echoOf(song) * 4} ${percent(repeatsOf(song))}`,
    ...masterParams.map((key) => master?.[key] !== undefined && `master ${key} ${percent(master[key])}`),
  ].filter(Boolean)
  const header = [
    `${song.bpm} BPM, swing ${percent(song.swing)} on ${swingsOf(song)}ths, feel ${feelOf(song)}, duck ${percent(duckOf(song) / 1.2)}, master ${percent(song.volume)}.`,
    song.style === "Free" ? "Style: Free, no preset." : "Style preset: " + song.style + ".",
    `Chords, ${plural(bars, "bar")}: ${song.progression.join(" ")}.`,
    `Leslie ${song.leslie ? "on" : "off"}, phaser ${song.phaser ? "on" : "off"}.`,
    ...(whole.length ? [`Whole song: ${whole.join(", ")}.`] : []),
    `Recorded vocal: ${hasVoice ? "yes" : "no"}. Last track: ${focus}.`,
    parts.some(({ id }) => song.tracks[id].enabled) ? "Active tracks:" : "Active tracks: none.",
  ]
  const blocks = parts.map(({ head, part }) => head + (part && "\n" + part))
  let size = [...header, ...blocks].join("\n").length
  for (const [i, { id, head }] of [...parts.entries()].sort(
    ([i, a], [j, b]) => a.weight - b.weight || j - i,
  )) {
    if (size <= limits.described) break
    const { notes, pattern } = song.tracks[id]
    if (!notes && !pattern) continue
    const content = pattern ? plural(pattern.strokes.length, "attack") : plural(notes!.length, "note")
    const short = `${head}\nwritten part of ${content}, left out here for lack of space: add, clear FIRST-LAST and rest keep it, notes and rhythm replace it`
    if (short.length >= blocks[i].length) continue
    size += short.length - blocks[i].length
    blocks[i] = short
  }
  return [...header, ...blocks].join("\n")
}
