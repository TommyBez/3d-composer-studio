import { PitchDetector } from "pitchy"
import type { CaptureTarget } from "../music/edits.ts"
import { loopBeats, secondsPerBeat, type LivePart, type Note, type Song } from "../music/session.ts"
import { clamp, midiPitch, mod, noteName } from "../music/theory.ts"
import { intensity, type Chunk } from "./input.ts"
import { quantize, type VocalNote } from "./melody.ts"

export function placeInLoop(notes: Note[], offset: number, beats: number, from = 0) {
  return notes
    .map((note) => {
      const at = mod(note.at + offset, beats)
      return { ...note, at: from + at, length: Math.min(note.length, beats - at) }
    })
    .sort((a, b) => a.at - b.at)
}

// A disposable view of the current take. The analyser used to commit the take
// still sees the entire unmodified recording, including consonants and rests.
export class TakeMonitor {
  part: LivePart
  pitch = ""
  private signal = new Float32Array(2048)
  private detector = PitchDetector.forFloat32Array(2048)
  private detected: VocalNote[] = []
  private last = -Infinity
  private lastBin = -1
  private rate: number
  // Where the bars that are sung begin in the song.
  private from: number

  constructor(target: CaptureTarget, rate: number, from = 0) {
    this.part = { target, notes: [] }
    this.rate = rate
    this.from = from
  }

  push(chunk: Chunk, song: Song, start: number, offset: number) {
    const { samples, at } = chunk
    const elapsed = at - start
    const beats = loopBeats(song)
    const target = this.part.target
    const step = secondsPerBeat(song)
    if (elapsed + samples.length / this.rate < 0 || elapsed >= beats * step) return
    if (target === "vocal") {
      const bin = Math.max(0, Math.floor((elapsed / step) * 6))
      const level = clamp(intensity(samples) * 5.5, 0, 1)
      if (bin !== this.lastBin) {
        this.lastBin = bin
        const at = this.from + mod(offset + bin / 6, beats)
        this.part.notes.push({ at, pitch: 60, length: 1 / 6, velocity: level })
      } else {
        const prev = this.part.notes.at(-1)!
        prev.velocity = Math.max(prev.velocity, level)
      }
      return
    }
    if (target !== "lead" && target !== "piano" && target !== "bass") return
    // At the highest sample rates a chunk is longer than the window.
    const latest = samples.subarray(-this.signal.length)
    this.signal.copyWithin(0, latest.length)
    this.signal.set(latest, this.signal.length - latest.length)
    if (at - this.last < 0.036) return
    this.last = at
    const level = intensity(samples)
    const [hz, clarity] = this.detector.findPitch(this.signal, this.rate)
    if (level < 0.003 || hz < 72 || hz > 1040 || clarity < 0.75) {
      this.pitch = ""
      return
    }
    const midi = midiPitch(hz)
    this.pitch = noteName(Math.round(midi))
    const prev = this.detected.at(-1)
    const end = elapsed + samples.length / this.rate
    if (prev && end - prev.end < 0.092 && Math.abs(prev.midi - midi) < 0.78) {
      prev.end = end
      prev.midi = prev.midi * 0.7 + midi * 0.3
    } else {
      this.detected.push({ start: Math.max(0, elapsed - 0.022), end, midi, level: Math.min(1, level * 5) })
    }
    const stable = this.detected.filter((n) => n.end - n.start >= 0.071)
    this.part.notes = placeInLoop(quantize(stable, song, target), offset, beats, this.from)
  }
}
