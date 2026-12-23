import { editSchema, instructions, parseCommands, userMessage } from "./prompt.ts"

export class GatewayError extends Error {
  code: number
  constructor(code: number, message: string) {
    super(message)
    this.code = code
  }
}

// The one composer. The browser neither names it nor chooses it.
export const model = "google/gemini-helium"

export function gatewayBody(request: string, state: string) {
  return {
    model,
    messages: [
      { role: "system", content: instructions },
      { role: "user", content: userMessage(request, state) },
    ],
    max_tokens: 16384,
    reasoning_effort: "minimal",
    response_format: {
      type: "json_schema",
      json_schema: { name: "score_change", schema: editSchema, strict: true },
    },
  }
}

// Every request leaves for the same address, with no custom URL and no redirect.
export async function gateway(
  key: string,
  path: string,
  body: unknown,
  signal?: AbortSignal,
  headers?: Record<string, string>,
) {
  if (!key) throw new GatewayError(503, "Set AI_GATEWAY_API_KEY on the server.")
  const response = await fetch("https://ai-gateway.vercel.sh" + path, {
    method: "POST",
    signal,
    redirect: "error",
    headers: { ...headers, Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    const status = response.status
    await response.body?.cancel()
    throw new GatewayError(
      status,
      status === 401 || status === 403
        ? "The AI key is invalid, has expired or has no access to the model."
        : status === 402
          ? "Credit or budget exhausted."
          : status === 429
            ? "Request limit reached. Try again shortly."
            : "The gateway did not process the request (" + status + ").",
    )
  }
  return response.json()
}

function readCommands(content: string) {
  try {
    return parseCommands(JSON.parse(content).edits)
  } catch {
    throw new GatewayError(502, "The model gave an answer that cannot be read as music. Try again.")
  }
}

// Only server-generated text messages may be sent. There is deliberately no
// pass-through payload, file reference, audio or executable tool.
export async function cloudCompose(key: string, request: string, state: string, signal?: AbortSignal) {
  const start = performance.now()
  const reply = await gateway(key, "/v1/chat/completions", gatewayBody(request, state), signal)
  const choice = reply.choices?.[0]
  if (choice?.finish_reason === "length")
    throw new GatewayError(
      502,
      "The piece was too long for one answer. Ask for fewer bars or instruments, then add the rest.",
    )
  if (choice?.finish_reason !== "stop" || typeof choice.message?.content !== "string")
    throw new GatewayError(502, "The model did not complete its response. Try again.")
  const edits = readCommands(choice.message.content)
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
