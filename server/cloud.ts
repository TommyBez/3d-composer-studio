import type { CloudModel } from "../src/music/models.ts"
import { editSchema, instructions, parseCommands, userMessage } from "./prompt.ts"

export class GatewayError extends Error {
  code: number
  constructor(code: number, message: string) {
    super(message)
    this.code = code
  }
}

export function gatewayBody(model: CloudModel, request: string, state: string) {
  const effort: Record<CloudModel, "minimal" | "none" | "low"> = {
    "google/gemini-helium": "minimal",
    "mistral/mistral-5-flash": "low",
    "deepseek/deepseek-v4.1-flash-1214": "none",
    "zai/glm-5.4": "low",
    "amazon/ergo-1.0": "low",
    "minimax/minimax-m4": "low",
    "alibaba/qwen4-35b-a3b": "none",
    "tencent/hy4": "none",
    "meta/muse-glimmer-1.5": "low",
  }
  return {
    model,
    messages: [
      { role: "system", content: instructions },
      { role: "user", content: userMessage(request, state) },
    ],
    max_tokens: 2048,
    reasoning_effort: effort[model],
    response_format: {
      type: "json_schema",
      json_schema: { name: "score_change", schema: editSchema, strict: true },
    },
  }
}

// Only server-generated text messages may be sent. There is deliberately no
// pass-through payload, custom URL, file reference, audio or executable tool.
export async function cloudCompose(
  key: string,
  model: CloudModel,
  request: string,
  state: string,
  signal?: AbortSignal,
) {
  if (!key) throw new GatewayError(503, "Configura AI_GATEWAY_API_KEY sul server o scegli il modello locale.")
  const start = performance.now()
  const response = await fetch("https://ai-gateway.vercel.sh/v1/chat/completions", {
    method: "POST",
    signal,
    redirect: "error",
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify(gatewayBody(model, request, state)),
  })
  if (!response.ok) {
    const status = response.status
    await response.body?.cancel()
    throw new GatewayError(
      status,
      status === 401 || status === 403
        ? "La chiave AI non è valida, è scaduta o non ha accesso al modello."
        : status === 402
          ? "Credito o budget esaurito. Puoi scegliere il modello locale."
          : status === 429
            ? "Limite di richieste raggiunto. Riprova tra poco."
            : "Il gateway non ha elaborato la richiesta (" + status + ").",
    )
  }
  const reply = await response.json()
  const choice = reply.choices?.[0]
  if (choice?.finish_reason !== "stop" || typeof choice.message?.content !== "string") {
    throw new GatewayError(
      502,
      "Il modello non ha completato la risposta. Prova con una richiesta più breve.",
    )
  }
  const edits = parseCommands(JSON.parse(choice.message.content).edits)
  return {
    edits,
    model: reply.model ?? model,
    device: "Vercel AI Gateway",
    elapsedMs: Math.round(performance.now() - start),
    usage: {
      input: reply.usage?.prompt_tokens,
      output: reply.usage?.completion_tokens,
      cost: reply.usage?.cost,
    },
  }
}
