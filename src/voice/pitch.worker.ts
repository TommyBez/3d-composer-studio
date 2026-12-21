import { detectNotes } from "./melody.ts"
import { detectStrikes } from "./rhythm.ts"

self.onmessage = (event: MessageEvent<{ samples: Float32Array; rate: number }>) => {
  const { samples, rate } = event.data
  const notes = detectNotes(samples, rate)
  self.postMessage({ notes, strikes: detectStrikes(samples, rate, notes) })
}
