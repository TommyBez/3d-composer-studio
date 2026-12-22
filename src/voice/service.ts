import type { Provider, CloudModel } from "../music/models.ts"
import { resampleSpeech } from "./input.ts"
import type { Articulation } from "./analysis.ts"

export type Language = "it" | "en" | "auto"
export type ModelStatus = { composer: boolean; speech: boolean; cloud?: CloudModel; localModel?: string }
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
    return {
      composer: !!data.composer,
      speech: !!data.speech,
      cloud: data.cloud,
      localModel: data.localModel,
    }
  } catch {
    return { composer: false, speech: false }
  }
}

const json = { "Content-Type": "application/json" }

async function send(path: string, body: BodyInit, signal: AbortSignal, headers: Record<string, string>) {
  const response = await fetch("/studio-api/" + path, {
    method: "POST",
    body,
    headers: { "X-Studio": "1", ...headers },
    signal: AbortSignal.any([signal, AbortSignal.timeout(32000)]),
  })
  const data = await response.json().catch(() => {
    throw new Error("Start the studio with pnpm dev or pnpm start.")
  })
  if (!response.ok) throw new Error(data.error ?? "The local service is not responding.")
  return data
}

export async function recognize(
  data: Float32Array,
  rate: number,
  lang: Language,
  signal: AbortSignal,
): Promise<Transcript> {
  const pcm = resampleSpeech(data, rate)
  const reply = await send("transcribe", pcm.buffer, signal, {
    "Content-Type": "application/octet-stream",
    "X-Language": lang,
  })
  return reply
}

export async function generate(
  prompt: string,
  state: string,
  provider: Provider,
  signal: AbortSignal,
): Promise<Inference> {
  const body = JSON.stringify({ prompt, state, provider })
  const early = ahead
  ahead = undefined
  if (early?.body !== body) early?.cancel()
  else {
    signal.addEventListener("abort", early.cancel, { once: true })
    try {
      return await early.reply
    } catch (error) {
      // Ask again only if the early request was withdrawn, not if it failed.
      if (!early.signal.aborted) throw error
    }
  }
  return send("compose", body, signal, json)
}

// Best effort: load a local model, and let the composer read the current
// score, once the user has chosen to need them.
export function warm(model: "speech" | "composer", state = "") {
  void send("warm", JSON.stringify({ model, state }), AbortSignal.timeout(32000), json).catch(() => {})
}

let ahead: { body: string; reply: Promise<Inference>; signal: AbortSignal; cancel: () => void } | undefined

// Compose during the silence that confirms the end of a phrase. The answer is
// only ever used by generate(), for exactly the same words, score and model.
export function composeAhead(prompt: string, state: string, provider: Provider, signal: AbortSignal) {
  ahead?.cancel()
  const controller = new AbortController()
  const body = JSON.stringify({ prompt, state, provider })
  const either = AbortSignal.any([signal, controller.signal])
  const reply: Promise<Inference> = send("compose", body, either, json)
  // Nobody may ever wait for it.
  reply.catch(() => {})
  ahead = { body, reply, signal: either, cancel: () => controller.abort() }
}
