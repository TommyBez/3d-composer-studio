import assert from "node:assert/strict"
import { test } from "node:test"
import { drySynth } from "../scripts/dry-synth.ts"
import { auditionNotes, score } from "../src/music/score.ts"
import { session, setTrack, synthParams, trackIds, tracks, type Instrument } from "../src/music/session.ts"

test("tutti i 19 strumenti rispondono ai quattro parametri nel WASM distribuito", () => {
  const seen = new Set<Instrument>()
  for (const id of trackIds) {
    if (id === "vocal") continue
    for (const instrument of tracks[id].sounds) {
      if (seen.has(instrument)) continue
      seen.add(instrument)
      const song = setTrack(session(), id, { instrument, enabled: true })
      const pitch = id === "percussion" ? (instrument === "tamb" ? 54 : 70) : id === "bass" ? 38 : 64
      const notes = [0, 0.65].map((at, i) => ({
        at,
        length: 0.31,
        velocity: i ? 0.57 : 0.87,
        pitch: id === "drums" ? (i ? 38 : 36) : pitch,
      }))
      for (const param of synthParams) {
        const render = (v: number) => drySynth(setTrack(song, id, { [param]: v }), id, notes, 0.88)
        const a = render(0),
          b = render(1)
        let power = 0,
          delta = 0
        for (let ear = 0; ear < 2; ear++)
          for (let i = 0; i < a[ear].length; i++) {
            const left = a[ear][i],
              right = b[ear][i]
            power += left * left + right * right
            delta += (left - right) ** 2
          }
        // Reject silence, non-finite output and placeholder parameters
        // whose residual is more than 35 dB below the combined signal.
        assert.ok(
          Number.isFinite(power) && power > 0.01 && delta / power > 10 ** -3.5,
          instrument + " · " + param + " · " + 10 * Math.log10(delta / power) + " dB",
        )
      }
    }
  }
  assert.equal(seen.size, 19)
})

test("gli eventi e i rilasci attraversano i confini dei blocchi senza cambiare la forma d’onda", () => {
  const song = session(true)
  const part = score(song)
  for (const id of ["piano", "lead", "bass", "drums"] as const) {
    const small = drySynth(song, id, part[id], 1.22, 48000, 61)
    const full = drySynth(song, id, part[id], 1.22, 48000, 512)
    for (let i = 0; i < 2; i++)
      assert.ok(Buffer.from(small[i].buffer).equals(Buffer.from(full[i].buffer)), id)
  }
})

test("il preascolto riprende dalla battuta corrente e mantiene dinamica e ottava", () => {
  const song = setTrack(session(true), "lead", { octave: -1 })
  const original = structuredClone(song)
  const opening = auditionNotes(song, "lead", 0)
  const next = auditionNotes(song, "lead", 6.5)
  assert.equal(opening[0].pitch, 69)
  assert.equal(next[0].pitch, 64)
  assert.equal(next[0].at, 0)
  const note = { pitch: 70, velocity: 0.85, at: 0.75, length: 0.5 }
  assert.deepEqual(auditionNotes(song, "lead", 0, note), [{ ...note, pitch: 58, at: 0 }])
  assert.deepEqual(auditionNotes(song, "vocal", 0, note), [])
  assert.deepEqual(song, original)
})
