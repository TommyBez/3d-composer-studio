import { resampleSpeech } from "./input.ts"
import type { Articulation } from "./analysis.ts"

export type ModelStatus = { speech: boolean }
export type Transcript = { text: string; model: string; elapsedMs: number }
export type Inference = {
  edits: string[]
  model: string
  device: string
  elapsedMs: number
  usage?: { input: number; output: number; cost?: number }
}
export type AudioPhrase = Articulation & { duration: number; endAt: number }

export async function modelStatus(): Promise<ModelStatus> {
  try {
    const response = await fetch("/studio-api/status", { signal: AbortSignal.timeout(3500) })
    const data = await response.json()
    return { speech: !!data.speech }
  } catch {
    return { speech: false }
  }
}

const json = { "Content-Type": "application/json" }

async function send(
  path: string,
  body: BodyInit,
  signal: AbortSignal,
  headers: Record<string, string>,
  limit = 32000,
) {
  const response = await fetch("/studio-api/" + path, {
    method: "POST",
    body,
    headers: { "X-Studio": "1", ...headers },
    signal: AbortSignal.any([signal, AbortSignal.timeout(limit)]),
  })
  const data = await response.json().catch(() => {
    throw new Error("Start the studio with pnpm dev or pnpm start.")
  })
  if (!response.ok) throw new Error(data.error ?? "The local service is not responding.")
  return data
}

export type Listener = { push: (samples: Float32Array) => void; finish: () => Promise<Transcript> }

// Sends a phrase while it is being spoken, a tenth of a second at a time and
// in order. If any part fails, so does the phrase: never half of its words.
export function listen(rate: number, signal: AbortSignal): Listener {
  const id = crypto.randomUUID()
  let pending: Float32Array[] = []
  let size = 0
  let sent: Promise<Transcript> | undefined
  function flush(end = "") {
    const samples = new Float32Array(size)
    let at = 0
    for (const part of pending) {
      samples.set(part, at)
      at += part.length
    }
    pending = []
    size = 0
    const pcm = resampleSpeech(samples, rate)
    const post = (start = "") =>
      send("transcribe?id=" + id + start + end, pcm.buffer, signal, {
        "Content-Type": "application/octet-stream",
      })
    sent = sent ? sent.then(() => post()) : post("&start")
    sent.catch(() => {})
    return sent
  }
  return {
    push(samples) {
      pending.push(samples)
      size += samples.length
      if (size >= rate / 10) void flush()
    },
    finish: () => flush("&end"),
  }
}

export function recognize(data: Float32Array, rate: number, signal: AbortSignal) {
  const phrase = listen(rate, signal)
  phrase.push(data)
  return phrase.finish()
}

export function generate(prompt: string, state: string, signal: AbortSignal): Promise<Inference> {
  return send("compose", JSON.stringify({ prompt, state }), signal, json, 100000)
}
