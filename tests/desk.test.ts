import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import {
  amplitude,
  assign,
  clockOf,
  finishingOf,
  globals,
  mixOf,
  pack,
  readMeters,
  records,
  stripOf,
  strips,
  type Strip,
} from "../src/audio/desk.ts"
import { compOf, compression, driveOf, house, masterOf } from "../src/audio/house.ts"
import { synthEvent } from "../src/audio/instruments.ts"
import { silence } from "../src/audio/meters.ts"
import { levelOf } from "../src/audio/timbres.ts"
import {
  addTrack,
  masterParams,
  removeTrack,
  roles,
  session,
  setTrack,
  spaces,
  tracks,
  type PlayedRole,
  type Song,
} from "../src/music/session.ts"
import { onChannel } from "./audio-thread.ts"

const source = (name: string) => readFileSync(new URL("../dsp/src/" + name, import.meta.url)).toString()
const everyone = roles.reduce((song, id) => setTrack(song, id, { enabled: true }), session(true))
const near = (a: number, b: number, within = 1e-9) => assert.ok(Math.abs(a - b) <= within, `${a} ≠ ${b}`)

test("i nomi dei parametri hanno le posizioni del banco", () => {
  const camel = (name: string) => name.toLowerCase().replace(/_(.)/g, (_, letter) => letter.toUpperCase())
  const positions = (file: string, module: string) => {
    const body = source(file).split(`mod ${module} {`)[1].split("}")[0]
    return Object.fromEntries(
      Array.from(body.matchAll(/const (\w+): usize = (\d+)/g), ([, name, at]) => [camel(name), Number(at)]),
    )
  }
  assert.deepEqual({ ...globals }, positions("desk.rs", "global"))
  assert.deepEqual({ ...strips }, positions("desk/strip.rs", "param"))
  const places = source("space.rs").split("enum Place {")[1].split("}")[0]
  const names = Array.from(places.matchAll(/^\s*(\w+)(?: = \d+)?,/gm), ([, name]) => name)
  assert.deepEqual(names, ["Studio", ...spaces])
})

test("ogni numero di ogni strumento resta nei limiti del banco, anche agli estremi", () => {
  const limits = Array.from(
    source("desk/strip.rs")
      .split("RANGES: [[f32; 3]; STRIP] = [")[1]
      .split("];")[0]
      .matchAll(/\[(.+?)\]/g),
    ([, range]) => range.split(", ").map(Number),
  )
  assert.equal(limits.length, 32)
  const knobs = ["tone", "reverb", "delay", "motion", "low", "mid", "high", "comp", "drive", "volume"]
  for (const role of roles)
    for (const instrument of tracks[role].sounds)
      for (const x of [0, 1]) {
        const patch = { instrument, enabled: true, pan: 2 * x - 1 }
        const moved = Object.assign(patch, Object.fromEntries(knobs.map((name) => [name, x])))
        const song = { ...setTrack(everyone, role, moved), leslie: true, phaser: true }
        for (const [name, value] of Object.entries(stripOf(song, role))) {
          const [least, most] = limits[strips[name as keyof Strip]]
          assert.ok(value >= least && value <= most, `${role} · ${instrument} · ${name} = ${value}`)
        }
      }
})

test("una canzone di prima suona come vuole la casa, e a metà corsa nulla cambia", () => {
  const { low, mid, body, high, ...rest } = stripOf(everyone, "piano")
  assert.deepEqual([low, mid], [0, 0])
  const flat = setTrack(everyone, "piano", {
    low: 0.5,
    mid: 0.5,
    high: 0.5,
    comp: compOf(everyone, "piano"),
    drive: driveOf(everyone, "piano"),
  })
  assert.deepEqual(stripOf(flat, "piano"), { low, mid, body, high, ...rest })
  const ends = [0, 1].map((x) => stripOf(setTrack(everyone, "piano", { low: x, mid: x, high: x }), "piano"))
  for (const band of ["low", "mid", "high"] as const) {
    assert.equal(ends[0][band], stripOf(everyone, "piano")[band] - 12)
    assert.equal(ends[1][band], stripOf(everyone, "piano")[band] + 12)
  }

  const usual = finishingOf(everyone)
  assert.deepEqual(finishingOf({ ...everyone, master: masterOf(everyone) }), usual)
  assert.deepEqual([usual.low, usual.mid, usual.high, usual.width, usual.click], [0, 0, 0, 1, 0])
  near(usual.ceiling, amplitude(-1))
  assert.equal(usual.space, 1 + spaces.indexOf("Hall"))
  for (const param of masterParams) {
    const [least, most] = [0, 1].map((x) => finishingOf({ ...everyone, master: { [param]: x } })[param])
    assert.ok(least < usual[param] && usual[param] < most, param)
  }
  // Repeats are in beats: they follow the tempo.
  const slow: Song = { ...everyone, bpm: 60, echo: 1.5, repeats: 0.8, space: "Room" }
  const { echo, answer, repeats, space } = finishingOf(slow)
  assert.deepEqual([echo, answer, repeats, space], [1.5, 0.5, 0.8, 1])
})

// What the compressor of dsp/src/dynamics.rs takes away from a steady level.
function reduction({ threshold, ratio, knee }: Strip, level: number) {
  const over = level - threshold
  const slope = 1 - 1 / ratio
  if (over <= -knee / 2) return 0
  return over < knee / 2 ? (slope * (over + knee / 2) ** 2) / (2 * knee) : slope * over
}

test("alla nota tipica il compressore toglie quanto dice la manopola, e di più a chi suona più forte", () => {
  for (const role of roles)
    for (const instrument of tracks[role].sounds) {
      const typical = levelOf(role, instrument)
      const label = `${role} · ${instrument}`
      let last = -1
      for (let comp = 0; comp <= 1; comp += 0.05) {
        const strip = stripOf(setTrack(everyone, role, { instrument, comp }), role)
        const taken = reduction(strip, typical)
        near(taken, compression.reduction(comp), 1e-6)
        assert.ok(taken > last, label)
        last = taken
        assert.ok(reduction(strip, typical - 12) <= taken && taken <= reduction(strip, typical + 6), label)
        // The make-up gives back no more than that, and nothing goes through the roof.
        assert.ok(strip.makeup <= taken + 1e-6 && strip.threshold <= 0, label)
      }
      assert.ok(
        last > 7 && stripOf(setTrack(everyone, role, { instrument, comp: 0 }), role).ratio === 1,
        label,
      )
    }
})

test("con i suoni veri la casa toglie da uno a tre decibel alle note, e la manopola non cambia il volume", () => {
  const median = (list: number[]) => list.toSorted((a, b) => a - b)[list.length >> 1]
  for (const role of roles) {
    if (role === "vocal") continue
    for (const instrument of tracks[role].sounds.slice(0, 2)) {
      // The usual level is that of these two styles together, one with soft
      // notes and one with hard ones.
      const heard = (["Neo soul", "Synth-pop"] as const).map((style) => {
        const song = setTrack({ ...session(), style }, role, { instrument, enabled: true, solo: true })
        return [0, undefined, 0.5].map((comp) => {
          const { threshold, ratio, makeup } = stripOf(setTrack(song, role, { comp }), role)
          return onChannel(song, role, { threshold, ratio, makeup })
        })
      })
      const mean = (read: (one: (typeof heard)[0]) => number) => (read(heard[0]) + read(heard[1])) / 2
      const taken = mean(([, usual]) => median(usual.notes))
      assert.ok(taken > 0.9 && taken < 3.1, `${role} · ${instrument}: ${taken.toFixed(1)} dB`)
      for (const knob of [1, 2])
        near(
          mean((one) => one[knob].loudness - one[0].loudness),
          0,
          1,
        )
    }
  }
})

test("ogni traccia conserva la sua striscia mentre le altre vanno e vengono", () => {
  const add = (song: Song, role: PlayedRole) => addTrack(song, role).song
  let song = add(add(everyone, "lead"), "piano")
  const slots = assign(new Map(), song)
  assert.deepEqual([...slots.values()], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
  const [piano, lead] = [slots.get("piano2")!, slots.get("lead2")!]
  song = removeTrack(song, "lead2")
  assert.equal(assign(slots, song).get("lead2"), undefined)
  song = add(add(song, "arp"), "bass")
  assign(slots, song)
  assert.equal(slots.get("piano2"), piano)
  assert.deepEqual(new Set([slots.get("arp2"), slots.get("bass2")]), new Set([lead, 10]))

  // In the block of numbers each one is where its track has always been.
  const mix = mixOf(song, slots)
  assert.equal(mix.length, 24 + 32 * 32)
  near(mix[globals.volume], song.volume, 1e-6)
  for (const [id, slot] of slots) near(mix[24 + 32 * slot + strips.gain], stripOf(song, id).gain, 1e-6)
  assert.ok(mix.subarray(24 + 32 * 11).every((x) => x === 0))
})

test("una traccia spenta si apre solo per chi la prova", () => {
  const silent = setTrack(everyone, "lead", { enabled: false })
  const slots = assign(new Map(), silent)
  const gain = (mix: Float32Array) => mix[24 + 32 * slots.get("lead")! + strips.gain]
  assert.equal(gain(mixOf(silent, slots)), 0)
  const tried = new Map([["lead", setTrack(silent, "lead", { enabled: true, solo: true })]] as const)
  const [closed, open] = [mixOf(silent, slots), mixOf(silent, slots, tried)]
  assert.ok(gain(open) > 0)
  // Nothing else moves.
  const lead = 24 + 32 * slots.get("lead")!
  assert.ok(open.every((x, i) => x === closed[i] || (i >= lead && i < lead + 32)))
})

test("note e inflessioni arrivano in un solo blocco, nell’ordine del banco", () => {
  const bend = [
    [0, 90],
    [40, 110],
  ] as [number, number][]
  const note = { at: 1, length: 2, pitch: 64, velocity: 0.7 }
  const channel = { ...everyone.tracks.lead, attack: 0.1, release: 0.2, touch: 0.3, motion: 0.4 }
  const events = [
    synthEvent(channel, note, 48000, 1.5, 0, -2),
    synthEvent(channel, { ...note, expression: bend }, 96000, 1.5, 0.25, 0),
  ]
  const data = records(events)
  assert.equal(data.length, 2 * 14 + 2 * 2)
  const { id, seed } = events[0]
  const touch = [0.1, 0.2, 0.3, 0.4]
  assert.deepEqual([...data.slice(0, 14)], [48000, id, 64, 0.7, 1.5, 0, -2, seed, ...touch, 0, 0])
  assert.deepEqual([...data.slice(14, 28)], [96000, id, 64, 0.7, 1.5, 0.25, 0, seed, ...touch, 0, 2])
  assert.deepEqual([...data.slice(28)], bend.flat())
})

test("il giro ha un numero intero di fotogrammi a ogni tempo e a ogni frequenza", () => {
  for (const rate of [44100, 48000, 96000])
    for (let bpm = 40; bpm <= 240; bpm += 7) {
      const { lap, beat } = clockOf({ ...everyone, bpm }, rate)
      assert.ok(Number.isInteger(lap))
      near(beat * everyone.progression.length * 4, lap, 1e-6)
      near(beat, (60 / bpm) * rate, 0.05)
    }
})

test("i livelli arrivano sempre nello stesso oggetto", () => {
  const slots = assign(new Map(), everyone)
  const meters = silence()
  const levels = Float32Array.from({ length: 80 }, (_, i) => i)
  readMeters(meters, levels, slots)
  const { tracks } = meters
  const piano = tracks.get("piano")!
  assert.deepEqual([meters.left, meters.right, meters.limiter, meters.glue], [0, 1, 2, 3])
  assert.deepEqual([meters.momentary, meters.integrated, meters.correlation], [4, 6, 8])
  assert.ok(Math.abs(piano!.peak - 20 * Math.log10(16 + 2 * slots.get("piano")!)) < 1e-9)
  assert.equal(piano!.reduction, 17 + 2 * slots.get("piano")!)
  slots.delete("lead")
  readMeters(meters, levels.fill(0.5), slots)
  assert.ok(meters.tracks === tracks && tracks.get("piano") === piano && Math.abs(piano!.peak + 6.02) < 0.01)
  assert.ok(!tracks.has("lead"))
})

test("un pacco vuoto è un banco chiuso", () => {
  assert.ok(pack({}, []).every((x) => x === 0))
  assert.ok(house.ceiling < 0)
})
