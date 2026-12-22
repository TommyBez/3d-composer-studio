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
  if (!key) throw new GatewayError(503, "Set AI_GATEWAY_API_KEY on the server or choose the local model.")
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
        ? "The AI key is invalid, has expired or has no access to the model."
        : status === 402
          ? "Credit or budget exhausted. You can choose the local model."
          : status === 429
            ? "Request limit reached. Try again shortly."
            : "The gateway did not process the request (" + status + ").",
    )
  }
  const reply = await response.json()
  const choice = reply.choices?.[0]
  if (choice?.finish_reason !== "stop" || typeof choice.message?.content !== "string") {
    throw new GatewayError(502, "The model did not complete its response. Try a shorter request.")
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
