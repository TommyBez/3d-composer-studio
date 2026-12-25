import { EchoCanceller, type Heard } from "./echo.ts"

// Removing the music from the microphone is steady work, a quarter of the time
// there is. It goes on in a worker, so the studio stays smooth while somebody
// sings. The canceller also improves blocks already sent, once it recognises
// the music in them: those changes travel with the next block.

export type Block = { at: number; samples: Float32Array; left?: Float32Array; right?: Float32Array }
type Change = { ago: number; samples?: Float32Array; level: number; masking: number }
export type Cleaned = { at: number; heard: Heard; changes: Change[] }

// More blocks than the canceller ever goes back.
const kept = 160

// In the worker.
export class Cleaner {
  private echo: EchoCanceller
  private sent: { heard: Heard; level: number }[] = []

  // The room learnt with one microphone still holds when it is opened again.
  constructor(rate: number, room?: Cleaner) {
    this.echo = new EchoCanceller(rate, room?.echo)
  }

  clean({ at, samples, left, right }: Block): Cleaned {
    const { sent } = this
    const heard = this.echo.process(samples, left, right)
    const changes: Change[] = []
    sent.forEach((past, i) => {
      const { samples, level, masking } = past.heard
      if (heard.corrected) changes.push({ ago: sent.length - i, samples, level, masking })
      else if (level !== past.level) changes.push({ ago: sent.length - i, level, masking })
      past.level = level
    })
    sent.push({ heard, level: heard.level })
    if (sent.length > kept) sent.shift()
    return { at, heard, changes }
  }
}

// In the studio, whose recordings hold the very chunks that change here.
export function receiver(onChunk: (chunk: Heard & { at: number }) => void) {
  const chunks: (Heard & { at: number })[] = []
  return ({ at, heard, changes }: Cleaned) => {
    for (const { ago, samples, level, masking } of changes) {
      const past = chunks[chunks.length - ago]
      if (samples) past.samples.set(samples)
      past.level = level
      past.masking = masking
    }
    const chunk = Object.assign(heard, { at })
    chunks.push(chunk)
    if (chunks.length > kept) chunks.shift()
    onChunk(chunk)
  }
}
