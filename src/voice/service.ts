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

async function send(path: string, body: BodyInit, signal: AbortSignal, headers: Record<string, string>) {
  const response = await fetch("/studio-api/" + path, {
    method: "POST",
    body,
    headers: { "X-Studio": "1", ...headers },
    signal: AbortSignal.any([signal, AbortSignal.timeout(32000)]),
  })
  const data = await response.json().catch(() => {
    throw new Error("Avvia lo studio con pnpm dev o pnpm start.")
  })
  if (!response.ok) throw new Error(data.error ?? "Il servizio locale non risponde.")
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
  return send("compose", body, signal, { "Content-Type": "application/json" })
}
