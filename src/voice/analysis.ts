import type { Strike } from "./rhythm.ts"
import type { VocalNote } from "./melody.ts"

export type Articulation = { notes: VocalNote[]; strikes: Strike[] }

// A private worker per recording. Terminating it cancels CPU work as well as
// the eventual message, even when a new project is opened mid-analysis.
export function analysePhrase(samples: Float32Array, rate: number, signal: AbortSignal) {
  return new Promise<Articulation>((resolve, reject) => {
    signal.throwIfAborted()
    const worker = new Worker(new URL("./pitch.worker.ts", import.meta.url), {
      type: "module",
      name: "Melody",
    })
    const close = () => {
      signal.removeEventListener("abort", cancel)
      worker.terminate()
    }
    const cancel = () => {
      close()
      reject(signal.reason)
    }
    signal.addEventListener("abort", cancel, { once: true })
    worker.onmessage = (message: MessageEvent<Articulation>) => {
      close()
      resolve(message.data)
    }
    worker.onerror = () => {
      close()
      reject(new Error("Analisi della melodia non disponibile. Riprova."))
    }
    // Never detach storage used by recognition, playback or undo.
    const copy = samples.slice()
    worker.postMessage({ samples: copy, rate }, [copy.buffer])
  })
}

export function evidence(notes: VocalNote[], strikes: Strike[] = []) {
  // A repeated piano rhythm may contain many consonants on one pitch.
  if (strikes.length >= 3)
    return (
      "Local analysis found " +
      strikes.length +
      " distinct attacks on a repeated pitch. For rhythmic syllables use hum piano to play the existing chords with those attacks. Follow an explicitly requested target. Ignore unrelated speech."
    )
  if (notes.length < 2) return
  const lengths = notes.map((n) => n.end - n.start)
  const span = notes.at(-1)!.end - notes[0].start
  const fraction = lengths.reduce((a, b) => a + b, 0) / Math.max(span, 0.01)
  if (fraction < 0.61 || !(lengths.some((n) => n > 0.49) || lengths.filter((n) => n > 0.21).length >= 4))
    return
  return (
    "Local pitch analysis detected a sustained pitched phrase (" +
    notes.length +
    " notes). If this is humming or sung syllables, use hum to turn this audio into music. Do not start a new recording for an existing tune."
  )
}
