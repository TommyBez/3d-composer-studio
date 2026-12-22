import { test } from "node:test"
import assert from "node:assert/strict"
import { finish, polish, presenceKey, vocalLoudness } from "../src/audio/polish.ts"
import { readPhrase, scaleOf, sing } from "../src/audio/tuning.ts"
import { trackPitch } from "../src/audio/pitch.ts"
import { errors, pitches, singer } from "./sung-input.ts"

const setting = { bpm: 120, progression: ["C", "C", "Am", "G"] }
const mean = (values: number[]) => values.reduce((sum, n) => sum + n, 0) / values.length
const rms = (x: Float32Array) => 10 * Math.log10(x.reduce((sum, v) => sum + v * v, 0) / x.length)

// Pitches in the steady part of each note, away from its edges.
function heard(samples: Float32Array, rate: number) {
  const frames = trackPitch(samples, rate)
  return pitches.map((_, i) =>
    frames
      .filter((f) => f.time > i / 2 + 0.09 && f.time < i / 2 + 0.38 && f.clarity > 0.7)
      .map((f) => f.pitch),
  )
}
const spread = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length * 0.95)] - sorted[Math.floor(sorted.length * 0.05)]
}

test("la voce torna intonata e conserva il vibrato", () => {
  for (const rate of [44100, 48000]) {
    const input = singer(rate)
    const before = heard(input, rate)
    const after = heard(sing(readPhrase(input, rate, setting)), rate)
    const miss = (notes: number[][]) => mean(notes.map((n, i) => Math.abs(mean(n) - pitches[i])))
    assert.ok(miss(before) > 0.28)
    assert.ok(miss(after) < 0.07, "errore " + miss(after))
    for (const [i, note] of after.entries()) {
      assert.ok(Math.abs(mean(note) - pitches[i]) < 0.13, "nota " + i)
      assert.ok(spread(note) > 0.6 * spread(before[i]), "vibrato " + i)
    }
  }
})

test("senza correzioni la risintesi restituisce gli stessi campioni", () => {
  const input = singer()
  const phrase = readPhrase(input, 48000, setting)
  const output = sing({ ...phrase, correction: phrase.correction.map(() => 0) })
  for (let i = 0; i < input.length; i++) assert.ok(Math.abs(output[i] - input[i]) < 1e-6)
})

test("chi canta sempre calante resta sulla propria melodia e un cromatismo netto non viene spostato", () => {
  const flat = readPhrase(
    singer(
      48000,
      errors.map(() => -0.44),
    ),
    48000,
    setting,
  )
  assert.deepEqual(
    flat.notes.map((n) => n.target),
    pitches,
  )
  const sharp = readPhrase(
    singer(
      48000,
      errors.map((_, i) => (i === 2 ? 1 : 0)),
    ),
    48000,
    setting,
  )
  assert.equal(sharp.notes[2].target, pitches[2] + 1)
})

test("la scala segue gli accordi del brano", () => {
  const white = [0, 2, 4, 5, 7, 9, 11]
  for (const chords of ["C", "Am F C G", "Dm7 Fmaj7 G", "C C C C"])
    assert.deepEqual(
      [...scaleOf(chords.split(" "))].sort((a, b) => a - b),
      white,
    )
  assert.ok(scaleOf(["Am"]).includes(5))
  assert.ok(scaleOf(["Em", "D"]).includes(6))
})

test("tempo e registro cambiano da soli, senza toccarsi", () => {
  const rate = 48000
  const input = singer(rate)
  const phrase = readPhrase(input, rate, setting)
  const before = heard(input, rate)
  for (const stretch of [0.8, 1.25]) {
    const output = sing(phrase, { tuning: 0, stretch })
    assert.equal(output.length, Math.round(input.length * stretch))
    const frames = trackPitch(output, rate)
    for (const [i, note] of before.entries()) {
      const same = frames
        .filter((f) => f.pitch && f.time > (i / 2 + 0.09) * stretch && f.time < (i / 2 + 0.38) * stretch)
        .map((f) => f.pitch)
      assert.ok(Math.abs(mean(same) - mean(note)) < 0.1, stretch + " nota " + i)
    }
  }
  for (const semitones of [-12, 12]) {
    const after = heard(sing(phrase, { tuning: 0, semitones }), rate)
    for (const [i, note] of after.entries())
      assert.ok(Math.abs(mean(note) - mean(before[i]) - semitones) < 0.1, semitones + " nota " + i)
  }
})

test("le armonie sono note dell’accordo sopra e sotto la melodia", () => {
  const phrase = readPhrase(singer(), 48000, setting)
  for (const harmony of ["above", "below"] as const) {
    const part = heard(sing(phrase, { harmony }), 48000)
    for (const [i, note] of part.entries()) {
      const pitch = mean(note)
      const chord = phrase.notes[i].chord
      const distance = pitch - pitches[i]
      assert.ok(harmony === "above" ? distance > 2.8 : distance < -2.8, harmony + " " + i)
      assert.ok(chord.includes(((Math.round(pitch) % 12) + 12) % 12), "accordo " + i)
      assert.ok(Math.abs(pitch - Math.round(pitch)) < 0.2)
    }
  }
})

test("il canale voce riduce i dislivelli e il rumore nelle pause e porta tutte le prese allo stesso volume", () => {
  const rate = 48000
  const input = singer(rate)
  const level = (x: Float32Array, i: number) => rms(x.subarray((i / 2 + 0.1) * rate, (i / 2 + 0.36) * rate))
  const range = (x: Float32Array) => {
    const notes = pitches.map((_, i) => level(x, i))
    return Math.max(...notes) - Math.min(...notes)
  }
  const pause = (x: Float32Array) => rms(x.subarray(rate * 6.6, rate * 7.8)) - level(x, 0)
  const voice = polish(input, rate)
  assert.ok(range(input) > 11)
  assert.ok(range(voice) < range(input) * 0.5, range(voice) + " dB")
  assert.ok(pause(voice) < pause(input) - 3)
  const far = polish(
    input.map((x) => x * 0.1),
    rate,
  )
  const results = [voice, far].map((x) => {
    const channels = [x.slice(), x.slice()]
    assert.ok(finish(channels, rate))
    assert.ok(channels[0].every((v) => Math.abs(v) < 0.93))
    return rms(channels[0].subarray(0, 6 * rate))
  })
  assert.ok(Math.abs(results[0] - results[1]) < 0.5)
  assert.ok(Math.abs(results[0] - vocalLoudness) < 3)
  assert.equal(finish([new Float32Array(rate)], rate), false)
  const key = presenceKey([voice], rate)
  assert.equal(key.length, 8 * 8000)
  assert.ok(key[0.3 * 8000] < -0.8)
  assert.ok(key[7.5 * 8000] > -0.05)
})
