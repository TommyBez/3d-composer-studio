import {
  audible,
  duckOf,
  echoOf,
  loopBeats,
  repeatsOf,
  roleOf,
  secondsPerBeat,
  spaceOf,
  spaces,
  trackIds,
  type Role,
  type Song,
  type TrackId,
} from "../music/session.ts"
import { entry, type SynthSound } from "../music/catalog.ts"
import { compOf, compression, driveOf, house, masterOf } from "./house.ts"
import type { SynthEvent } from "./instruments.ts"
import type { Meters } from "./meters.ts"
import { cutoffOf, gainOf, levelOf, places, timbreOf } from "./timbres.ts"

// A song as the desk of dsp/src/desk understands it: numbers in a fixed order.
// Nothing here knows about Web Audio, so that playback, exports and tests share
// one translation.
const order = <const T extends readonly string[]>(names: T) =>
  Object.fromEntries(names.map((name, i) => [name, i])) as { [K in T[number]]: number }
export const globals = order([
  "sum",
  "pump",
  "key",
  "space",
  "echo",
  "answer",
  "repeats",
  "drumGlue",
  "low",
  "mid",
  "high",
  "glue",
  "warmth",
  "width",
  "loudness",
  "volume",
  "ceiling",
  "click",
])
export const strips = order([
  "gain",
  "pan",
  "cutoff",
  "lowcut",
  "low",
  "lowHz",
  "body",
  "bodyHz",
  "bodyQ",
  "mid",
  "midHz",
  "midQ",
  "high",
  "highHz",
  "threshold",
  "ratio",
  "knee",
  "attack",
  "release",
  "makeup",
  "drive",
  "chorus",
  "phaser",
  "spin",
  "kick",
  "voice",
  "large",
  "small",
  "echo",
  "bus",
  "share",
  "source",
])
export type Finishing = Record<keyof typeof globals, number>
export type Strip = Record<keyof typeof strips, number>
const slotCount = 32
const globalSize = 24
const stripSize = 32

export const amplitude = (db: number) => 10 ** (db / 20)
// The lap and the beat in frames, of the whole song or of so many beats. The desk
// repeats whole frames, and everything else follows it, or the playhead would
// drift from what is heard.
export function clockOf(song: Song, rate: number, beats = loopBeats(song)) {
  const lap = Math.round(beats * secondsPerBeat(song) * rate)
  return { lap, beat: lap / beats }
}

// Every track keeps its strip for as long as it exists, whoever comes and goes.
export type Slots = Map<TrackId, number>
export function assign(slots: Slots, song: Song) {
  for (const id of slots.keys()) if (!song.tracks[id]) slots.delete(id)
  const taken = new Set(slots.values())
  let free = 0
  for (const id of trackIds(song)) {
    if (slots.has(id)) continue
    while (taken.has(free)) free++
    taken.add(free)
    slots.set(id, free)
  }
  return slots
}

const playing = (s: Song, role: Role) => trackIds(s).filter((id) => roleOf(id) === role && audible(s, id))
const loudest = (s: Song) => Math.max(0, ...playing(s, "drums").map((id) => s.tracks[id].volume))

// More players would push the glue and the limiter ever harder: turn the sum
// down instead, so that thirty tracks are as loud as eight and keep their
// dynamics. Parts that share a beat add up a little more than noise does.
export function makeRoom(s: Song) {
  const load = trackIds(s).reduce((sum, id) => sum + (audible(s, id) ? places[roleOf(id)].power : 0), 0)
  // The eight base tracks fill the room exactly, whatever their sum rounds to.
  return load > 1.001 ? load ** -house.crowd : 1
}

// One knob for the whole compressor of a channel, whose notes have this level.
// They lose what the knob says, and the make-up gives back the loudness.
export function squeeze(amount: number, level: number, role: Role) {
  const { knee } = compression
  const ratio = compression.ratio(amount)
  const taken = compression.reduction(amount)
  const slope = 1 - 1 / ratio
  const bent = Math.sqrt((2 * knee * taken) / slope) - knee / 2
  const over = slope ? (bent < knee / 2 ? bent : taken / slope) : 0
  const { attack, release, tail } = places[role]
  return { threshold: level - over, ratio, knee, attack, release, makeup: taken * (1 - tail * amount) }
}

// What each side gives to each side: the far one moves over to the near one,
// with equal power, as in dsp/src/desk/strip.rs.
export function panorama(pan: number) {
  const turn = (Math.PI / 2) * (1 - Math.abs(pan))
  const [stay, cross] = [Math.sin(turn), Math.cos(turn)]
  return pan > 0 ? [stay, 0, cross, 1] : [1, cross, 0, stay]
}

// The first chords always go through the cabinet of the organ and its phaser.
// Behind them only other keyboards do: a string section would not spin.
export const plugged = (song: Song, id: TrackId) =>
  id === "harmony" ||
  (roleOf(id) === "harmony" && entry(song.tracks[id].instrument as SynthSound).family === "Keyboards")

export function stripOf(song: Song, id: TrackId): Strip {
  const role = roleOf(id)
  const place = places[role]
  const channel = song.tracks[id]
  const { instrument, motion = 0.5, low = 0.5, mid = 0.5, high = 0.5 } = channel
  const { chorus, presence = place.presence, hall = 1 } = timbreOf(instrument)
  const organ = instrument === "organ"
  const phased = song.phaser && plugged(song, id)
  const level = amplitude(gainOf(role, instrument)) * (phased && organ ? house.phased : 1)
  const { phaser, cutoff, band } = house
  return {
    gain: audible(song, id) ? channel.volume * level : 0,
    pan: channel.pan,
    cutoff: Math.min(cutoff.open, cutoff.hz * 2 ** (channel.tone * cutoff.octaves)),
    // A solo piano needs the left hand. Carve out space only when a real bass
    // part is active, including when a channel is soloed.
    lowcut: cutoffOf(role, instrument, playing(song, "bass").length > 0),
    low: 2 * band * (low - 0.5),
    lowHz: place.low,
    body: place.body.db,
    bodyHz: place.body.hz,
    bodyQ: place.body.q,
    mid: 2 * band * (mid - 0.5),
    midHz: place.mid.hz,
    midQ: place.mid.q,
    high: presence + 2 * band * (high - 0.5),
    highHz: place.shelf,
    ...squeeze(compOf(song, id), levelOf(role, instrument), role),
    drive: driveOf(song, id),
    chorus: place.wide ? chorus * (house.chorus.still + house.chorus.moving * motion) : 0,
    phaser: phased ? (organ ? phaser.organ : phaser.keys) * (phaser.still + phaser.moving * motion) : 0,
    spin: Number(song.leslie && plugged(song, id)),
    kick: place.kick,
    voice: place.voice,
    large: channel.reverb * place.hall * hall,
    small: channel.reverb * place.studio,
    echo: channel.delay,
    bus: Number(role === "drums"),
    // Two kicks on the same beat push as much as the loudest.
    share: role === "drums" && audible(song, id) ? channel.volume / (loudest(song) || 1) : 0,
    source: Number(role === "vocal"),
  }
}

export function finishingOf(song: Song): Finishing {
  const step = secondsPerBeat(song)
  const { low, mid, high, glue, warmth, width, loudness } = masterOf(song)
  const { least, most } = house.loudness
  return {
    sum: makeRoom(song),
    pump: duckOf(song) * loudest(song),
    // The backing gives way to the voice in proportion to how loud it is meant to be.
    key: audible(song, "vocal") ? Math.min(1, house.voice * song.tracks.vocal.volume) : 0,
    // The first place of the desk is the studio, which every song has.
    space: spaces.indexOf(spaceOf(song)) + 1,
    echo: echoOf(song) * step,
    answer: house.answer * step,
    repeats: repeatsOf(song),
    drumGlue: house.drumGlue,
    low: 2 * house.tone * (low - 0.5),
    mid: 2 * house.tone * (mid - 0.5),
    high: 2 * house.tone * (high - 0.5),
    glue,
    warmth,
    width: 2 * width,
    loudness: amplitude(least + (most - least) * loudness),
    volume: song.volume,
    ceiling: amplitude(house.ceiling),
    click: 0,
  }
}

// The parameters in the layout of the desk. Whatever is not mentioned is zero.
export function pack(
  finishing: Partial<Finishing>,
  channels: Iterable<readonly [slot: number, strip: Partial<Strip>]>,
) {
  const values = new Float32Array(globalSize + slotCount * stripSize)
  const write = <T extends object>(from: number, places: Record<keyof T, number>, numbers: T) => {
    for (const name in numbers) values[from + places[name]] = numbers[name] as number
  }
  write(0, globals, finishing)
  for (const [slot, strip] of channels) write(globalSize + slot * stripSize, strips, strip)
  return values
}

// The whole song on the desk. Tracks tried out of turn sound as they would in
// another version of it.
export function mixOf(song: Song, slots: Slots, tried?: Map<TrackId, Song>) {
  const channels = [...slots].map(([id, slot]) => [slot, stripOf(tried?.get(id) ?? song, id)] as const)
  return pack(finishingOf(song), channels)
}

// What the desk is told, in the order in which it has to happen. A command is
// its name and its arguments: public/synthesis.js runs it.
export const modes = { replace: 0, blend: 1, overlay: 2, gate: 3 }
export type Command =
  | ["mix", values: Float32Array<ArrayBuffer>, immediate: number]
  | [
      "part",
      slot: number,
      frame: number,
      period: number,
      beat: number,
      mode: number,
      records: Float64Array<ArrayBuffer>,
      events: number,
    ]
  | ["stop", slot: number, frame: number]
  | ["voice", slot: number, frame: number, on: number]
  | ["transport", epoch: number, period: number, beat: number, playing: number]
  | ["press", slot: number, sound: number, midi: number, velocity: number, seed: number, ...touch: number[]]
  | ["lift", slot: number, midi: number]
  | ["reserve", players: number]
  | ["measure", on: number]
  | ["meters_reset"]
  | ["open", players: number, rate: number]
  | ["close"]

const eventSize = 14
// The events in the layout of the desk, followed by the points of every
// sung note: cents and pressure.
export function records(events: SynthEvent[]) {
  const points = events.reduce((sum, { expression }) => sum + (expression?.length ?? 0), 0)
  const data = new Float64Array(events.length * eventSize + points * 2)
  let next = 0
  for (const [i, e] of events.entries()) {
    const bends = e.expression ?? []
    data.set(
      [e.frame, e.id, e.midi, e.velocity, e.duration, e.offset, e.glide, e.seed].concat(
        [e.attack, e.release, e.touch, e.motion],
        [next, bends.length],
      ),
      i * eventSize,
    )
    data.set(bends.flat(), events.length * eventSize + next * 2)
    next += bends.length
  }
  return data
}
export function part(
  slot: number,
  events: SynthEvent[],
  { frame, period, beat, mode }: { frame: number; period: number; beat: number; mode: number },
): Command {
  return ["part", slot, frame, period, beat, mode, records(events), events.length]
}
// The memory that travels with the commands instead of being copied.
export const luggage = (commands: Command[]) =>
  commands.flatMap((command) => (command[0] === "part" ? [command[6].buffer] : []))

// What the desk says: that it is ready, with its latency in frames, whether
// anything can be heard, and the levels.
export type Answer =
  ["ready", latency: number] | ["sounding", something: boolean] | ["meters", levels: Float32Array]

const perSlot = 16
// The levels in the layout of the desk, into an object that is always the same.
export function readMeters(meters: Meters, levels: Float32Array, slots: Slots) {
  ;[meters.left, meters.right, meters.limiter, meters.glue] = levels
  ;[meters.momentary, meters.short, meters.integrated, meters.truePeak, meters.correlation] =
    levels.subarray(4)
  for (const id of meters.tracks.keys()) if (!slots.has(id)) meters.tracks.delete(id)
  for (const [id, slot] of slots) {
    let track = meters.tracks.get(id)
    if (!track) meters.tracks.set(id, (track = { peak: 0, reduction: 0 }))
    track.peak = 20 * Math.log10(levels[perSlot + 2 * slot])
    track.reduction = levels[perSlot + 2 * slot + 1]
  }
}
