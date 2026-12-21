import { test } from "node:test"
import assert from "node:assert/strict"
import { detectNotes, quantize } from "../src/voice/melody.ts"
import { captureWindow, intensity, prepareRecording, resampleSpeech, SpeechGate } from "../src/voice/input.ts"
import { evidence } from "../src/voice/analysis.ts"
import { TakeMonitor, placeInLoop } from "../src/voice/monitor.ts"
import { session } from "../src/music/session.ts"
import { score } from "../src/music/score.ts"
import { drawField } from "../src/scene/field.ts"
import { melody, pitches } from "./sung-input.ts"

test("dodici note sintetiche con vibrato conservano ritmo e altezze in due frequenze di campionamento", () => {
  for (const rate of [44100, 48000]) {
    const input = melody(rate)
    const raw = detectNotes(input, rate)
    assert.ok(evidence(raw))
    assert.deepEqual(
      raw.map((n) => Math.round(n.midi)),
      pitches,
    )
    const part = quantize(raw, session(), "lead")
    assert.deepEqual(
      part.map((n) => n.pitch),
      pitches.map((p) => p + 12),
    )
    assert.deepEqual(
      part.map((n) => n.at),
      pitches.map((_, i) => i),
    )
    const offset = placeInLoop(part, 11, 16)
    assert.equal(offset[0].pitch, part[5].pitch)
    assert.equal(offset.at(-1)?.pitch, part[4].pitch)
    assert.equal(part[0].at, 0)
    assert.ok(part.every((n) => n.length > 0 && n.length <= 1))
  }
})

test("l’anteprima disegna le note prima del termine e non scrive nella sessione", () => {
  const song = session()
  const capture = new TakeMonitor("lead", 48000)
  const input = melody()
  for (let i = 0; i < 48000 * 3; i += 1024)
    capture.push({ at: i / 48000, samples: input.subarray(i, i + 1024) }, song, 0, 0)
  assert.ok(capture.part.notes.length >= 5)
  let shapes = 0
  drawField(
    { song },
    score(song),
    5,
    16 / 9,
    (_, id) => {
      assert.equal(id, "lead")
      shapes++
    },
    capture.part,
  )
  assert.ok(shapes > 0)
  assert.deepEqual(song, session())
  drawField({ song }, score(song), 5, 16 / 9, () =>
    assert.fail("Una presa scartata non deve rimanere in scena"),
  )
})

test("accenti ripetuti su una nota producono accordi di piano nelle battute successive", () => {
  const pulse = [0, 0.375, 0.75, 1.25, 1.5].map((start) => ({
    start,
    end: start + 0.14,
    midi: 62,
    level: 0.9,
  }))
  const part = quantize(pulse, session(true), "piano")
  assert.equal(part.filter((n) => n.at === 0).length, 4)
  assert.deepEqual([...new Set(part.filter((n) => n.at < 4).map((n) => n.at))], [0, 0.75, 1.5, 2.5, 3])
  assert.equal(part.filter((n) => n.at === 12).length, 3)
})

test("il rilevatore conserva l’attacco, chiude la frase e ignora il silenzio", () => {
  const rate = 48000,
    gate = new SpeechGate(rate),
    out: Float32Array[] = []
  for (let j = 0; j < 90; j++) {
    const samples = new Float32Array(960).fill(j >= 20 && j < 44 ? 0.15 : 0.0002)
    const audio = gate.push({ at: j * 0.02, samples }, intensity(samples))
    if (audio) out.push(audio)
  }
  assert.equal(out.length, 1)
  assert.ok(out[0].findIndex((x) => x > 0.1) > rate * 0.18)
  assert.ok(out[0].filter((x) => x > 0.1).length === 24 * 960)
  assert.equal(resampleSpeech(out[0], rate).length, Math.floor(out[0].length / 3))
  assert.equal(gate.flush(), undefined)
  assert.throws(() => prepareRecording(new Float32Array(rate), rate))
  const sparse = captureWindow(
    [
      { at: 0, samples: Float32Array.of(1, 2, 3, 4) },
      { at: 0.6, samples: Float32Array.of(5, 6, 7) },
    ],
    10,
    0.1,
    0.7,
  )
  assert.deepEqual([...sparse], [2, 3, 4, 0, 0, 5, 6])
})
