// Reference render for listening tests. Drive exactly the WASM shipped to
// the browser from score events, without Web Audio, mix effects or any PCM input.
import { readFileSync } from "node:fs"
import { joins, legato, synthEvent, type SynthEvent } from "../src/audio/instruments.ts"
import type { Song, TrackId, Note } from "../src/music/session.ts"

const module = new WebAssembly.Module(readFileSync(new URL("../public/instruments.wasm", import.meta.url)))
if (WebAssembly.Module.imports(module).length) throw new Error("The module requires external dependencies.")

type Kernel = WebAssembly.Exports & {
  memory: WebAssembly.Memory
  init: (rate: number) => number
  process: (count: number) => void
  expression: (pitch: number, pressure: number) => void
  note: (...args: number[]) => void
}

export function drySynth(
  song: Song,
  id: TrackId,
  notes: Note[],
  seconds: number,
  rate = 44100,
  quantum = 128,
) {
  const count = Math.round(seconds * rate)
  const data = [new Float32Array(count), new Float32Array(count)]
  const dsp = new WebAssembly.Instance(module).exports as Kernel
  const address = dsp.init(rate)
  const samples = new Float32Array(dsp.memory.buffer, address, 1024)
  const step = 60 / song.bpm
  const joined = joins(id, song.tracks[id].instrument)
  const events = notes.map((note, i) =>
    synthEvent(
      song.tracks[id],
      note,
      Math.round(note.at * rate * step),
      note.length * step,
      0,
      legato(joined ? notes[i - 1] : undefined, note, song.tracks[id].instrument),
    ),
  )
  function begin(e: SynthEvent) {
    for (const [pitch, pressure] of e.expression ?? []) dsp.expression(pitch, pressure)
    dsp.note(
      e.id,
      e.midi,
      e.velocity,
      e.duration,
      e.offset,
      e.glide,
      e.seed,
      e.attack,
      e.release,
      e.touch,
      e.motion,
    )
  }
  let index = 0,
    frame = 0
  while (frame < count) {
    while (events[index]?.frame === frame) begin(events[index++])
    const size = Math.min(quantum, 512, (events[index]?.frame ?? count) - frame, count - frame)
    if (size < 1) throw new Error("Invalid event sequence.")
    dsp.process(size)
    for (let i = 0; i < 2; i++) data[i].set(samples.subarray(i * size, (i + 1) * size), frame)
    frame += size
  }
  return data
}
