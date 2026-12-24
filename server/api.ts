import type { IncomingMessage, ServerResponse } from "node:http"
import type { Connect, Plugin } from "vite"
import { listen, speechModel } from "./speech.ts"
import { cloudCompose, GatewayError } from "./cloud.ts"
import { limits } from "../src/music/edits.ts"

function json(response: ServerResponse, status: number, value: unknown) {
  if (response.destroyed) return
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" })
  response.end(JSON.stringify(value))
}

// 20 seconds of 16-bit mono PCM at 16 kHz.
const audioLimit = 32000 * 20
// A long piece takes the composer over a minute to write.
const composeTime = 90000

async function body(req: IncomingMessage, limit: number) {
  const buffers: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > limit) throw new GatewayError(413, "The request is too large.")
    buffers.push(chunk)
  }
  return Buffer.concat(buffers)
}

// The composer edits one request at a time, in order.
export function queue() {
  let next = Promise.resolve()
  let count = 0
  return function schedule<T>(signal: AbortSignal, fn: () => Promise<T>) {
    if (count >= 4) throw new RangeError("Queue full")
    count++
    let waiting = true
    // A cancelled request gives up its place at once, not when its turn comes.
    const leave = () => {
      if (waiting) count--
      waiting = false
    }
    signal.addEventListener("abort", leave, { once: true })
    const job = next.then(() => {
      signal.throwIfAborted()
      signal.removeEventListener("abort", leave)
      return fn()
    })
    next = job.then(leave, leave)
    return job
  }
}
const composer = queue()

// Phrases being spoken. Each arrives as a series of short requests: the first
// opens it, the last is answered with its words.
type Phrase = { stream: ReturnType<typeof listen>; bytes: number; idle?: NodeJS.Timeout }
const phrases = new Map<string, Phrase>()

function hangUp(id: string) {
  const phrase = phrases.get(id)
  clearTimeout(phrase?.idle)
  phrase?.stream.close()
  phrases.delete(id)
}

function receive(key: string, id: string, first: boolean, pcm: Buffer) {
  if (first && !phrases.has(id)) {
    if (phrases.size >= 8) throw new RangeError("Too many phrases")
    phrases.set(id, { stream: listen(key), bytes: 0 })
  }
  // A phrase that has lost its beginning is not continued.
  const phrase = phrases.get(id)
  if (!phrase) return
  phrase.bytes += pcm.length
  if (phrase.bytes > audioLimit) {
    hangUp(id)
    throw new RangeError("Phrase too long")
  }
  phrase.stream.push(pcm)
  clearTimeout(phrase.idle)
  phrase.idle = setTimeout(hangUp, 5000, id)
  return phrase
}

function routes(key: string): Connect.NextHandleFunction {
  return async (req, res, pass) => {
    const [path, query] = req.url?.split("?") ?? []
    if (!path?.startsWith("/studio-api/")) return pass()
    const host = req.headers.host ?? ""
    if (
      !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(host) ||
      (req.headers.origin &&
        req.headers.origin !== "http://" + host &&
        req.headers.origin !== "https://" + host) ||
      (req.headers["sec-fetch-site"] && !["same-origin", "none"].includes(req.headers["sec-fetch-site"]))
    ) {
      return json(res, 403, { error: "This studio only accepts local requests." })
    }
    if (path === "/studio-api/status" && req.method === "GET") {
      return json(res, 200, { speech: !!key })
    }
    if (req.method !== "POST" || req.headers["x-studio"] !== "1")
      return json(res, 400, { error: "Invalid request." })
    const signal = new AbortController()
    res.on("close", () => signal.abort())
    const composing = path === "/studio-api/compose"
    let late = false
    const timeout = setTimeout(
      () => {
        late = true
        signal.abort()
      },
      composing ? composeTime : 25000,
    )
    try {
      if (path === "/studio-api/transcribe") {
        const options = new URLSearchParams(query)
        const id = options.get("id") ?? ""
        const pcm = await body(req, audioLimit)
        if (!/^[\w-]{1,64}$/.test(id) || pcm.length % 2) return json(res, 400, { error: "Invalid audio." })
        const phrase = receive(key, id, options.has("start"), pcm)
        if (!phrase) return json(res, 410, { error: "The phrase was interrupted. Try again." })
        if (!options.has("end")) return json(res, 200, {})
        // From here the request, with its own time limit, decides when to stop.
        clearTimeout(phrase.idle)
        signal.signal.addEventListener("abort", () => hangUp(id))
        if (signal.signal.aborted) hangUp(id)
        const start = performance.now()
        try {
          const text = await phrase.stream.finish()
          return json(res, 200, {
            text,
            model: speechModel,
            elapsedMs: Math.round(performance.now() - start),
          })
        } finally {
          hangUp(id)
        }
      }
      if (composing) {
        const input = JSON.parse((await body(req, 256 * 1024)).toString())
        if (
          typeof input?.prompt !== "string" ||
          typeof input.state !== "string" ||
          input.state.length > limits.state
        )
          return json(res, 400, { error: "Invalid command." })
        if (input.prompt.length > limits.prompt)
          return json(res, 400, { error: `Keep the request under ${limits.prompt} characters.` })
        return json(
          res,
          200,
          await composer(signal.signal, () => cloudCompose(key, input.prompt, input.state, signal.signal)),
        )
      }
      json(res, 404, { error: "Unknown request." })
    } catch (error) {
      if (error instanceof GatewayError) return json(res, error.code, { error: error.message })
      if (late && composing)
        return json(res, 504, {
          error: "The composer took too long. Ask for fewer bars or instruments, then add the rest.",
        })
      if (!signal.signal.aborted)
        console.warn("[Studio]", error instanceof Error ? error.name : "Model error")
      json(res, error instanceof RangeError ? 429 : 500, {
        error: "The command could not be processed. Try again with a shorter phrase.",
      })
    } finally {
      clearTimeout(timeout)
    }
  }
}

export function studioApi(key: string): Plugin {
  const local = routes(key)
  return {
    name: "studio-api",
    configureServer({ middlewares }) {
      middlewares.use(local)
    },
    configurePreviewServer({ middlewares }) {
      middlewares.use(local)
    },
  }
}
