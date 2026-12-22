import { statSync } from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import { resolve } from "node:path"
import { createRequire } from "node:module"
import type { Connect, Plugin } from "vite"
import { modelPath, models } from "./models.ts"
import { loadSpeech, transcribe } from "./speech.ts"
import { compose, readScore } from "./composer.ts"
import { cloudCompose, GatewayError } from "./cloud.ts"
import { isCloudModel, preferredModel } from "../src/music/models.ts"

const requireHere = createRequire(resolve("package.json"))
function ready(kind: keyof typeof models) {
  try {
    requireHere.resolve(kind === "speech" ? "@fugood/whisper.node" : "node-llama-cpp")
    return statSync(modelPath(kind)).size === models[kind].size
  } catch {
    return false
  }
}

function json(response: ServerResponse, status: number, value: unknown) {
  if (response.destroyed) return
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" })
  response.end(JSON.stringify(value))
}

async function body(req: IncomingMessage, limit: number) {
  const buffers: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > limit) throw new RangeError("Richiesta troppo grande")
    buffers.push(chunk)
  }
  return Buffer.concat(buffers)
}

// A native context processes one utterance at a time. Text and audio have
// independent queues, so a long arrangement never delays transcription.
export function queue() {
  let next = Promise.resolve()
  let count = 0
  return function schedule<T>(signal: AbortSignal, fn: () => Promise<T>) {
    if (count >= 4) throw new RangeError("Coda piena")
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
const speech = queue(),
  composer = queue()
// Only the newest reading of the score is worth keeping: older ones would take
// the places of real commands while the model loads.
let warming: AbortController | undefined

function routes(key: string): Connect.NextHandleFunction {
  return async (req, res, pass) => {
    const path = req.url?.split("?")[0]
    if (!path?.startsWith("/studio-api/")) return pass()
    const host = req.headers.host ?? ""
    if (
      !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(host) ||
      (req.headers.origin &&
        req.headers.origin !== "http://" + host &&
        req.headers.origin !== "https://" + host) ||
      (req.headers["sec-fetch-site"] && !["same-origin", "none"].includes(req.headers["sec-fetch-site"]))
    ) {
      return json(res, 403, { error: "Questo studio accetta solo richieste locali." })
    }
    if (path === "/studio-api/status" && req.method === "GET") {
      return json(res, 200, {
        speech: ready("speech"),
        composer: ready("composer"),
        localModel: models.composer.file,
        cloud: key ? preferredModel : undefined,
      })
    }
    if (req.method !== "POST" || req.headers["x-studio"] !== "1")
      return json(res, 400, { error: "Richiesta non valida." })
    const signal = new AbortController()
    res.on("close", () => signal.abort())
    const timeout = setTimeout(() => signal.abort(), 25000)
    try {
      if (path === "/studio-api/transcribe") {
        if (!ready("speech"))
          return json(res, 503, { error: "Installa il modello vocale con pnpm models speech." })
        const pcm = await body(req, 32000 * 20)
        if (!pcm.length || pcm.length % 2) return json(res, 400, { error: "Audio non valido." })
        const code = req.headers["x-language"]
        const start = performance.now()
        const text = await speech(signal.signal, () =>
          transcribe(pcm, code === "it" || code === "en" ? code : "auto", signal.signal),
        )
        return json(res, 200, {
          text,
          model: models.speech.file,
          elapsedMs: Math.round(performance.now() - start),
        })
      }
      // Sent once the microphone or the local composer is chosen, never on
      // page load, as the models occupy several gigabytes.
      if (path === "/studio-api/warm") {
        const input = JSON.parse((await body(req, 8000)).toString())
        const kind = input?.model
        const state = input?.state ?? ""
        if ((kind !== "speech" && kind !== "composer") || typeof state !== "string" || state.length > 4000)
          return json(res, 400, { error: "Richiesta non valida." })
        if (!ready(kind)) return json(res, 503, { error: "Modello locale non installato." })
        if (kind === "speech") await loadSpeech()
        else {
          warming?.abort()
          warming = signal
          await composer(signal.signal, () => readScore(state, signal.signal))
        }
        return json(res, 200, { ready: true })
      }
      if (path === "/studio-api/compose") {
        const input = JSON.parse((await body(req, 8000)).toString())
        if (
          typeof input?.prompt !== "string" ||
          input.prompt.length > 500 ||
          typeof input.state !== "string" ||
          input.state.length > 4000
        )
          return json(res, 400, { error: "Comando non valido." })
        if (isCloudModel(input.provider)) {
          return json(
            res,
            200,
            await composer(signal.signal, () =>
              cloudCompose(key, input.provider, input.prompt, input.state, signal.signal),
            ),
          )
        }
        if (input.provider !== "local") return json(res, 400, { error: "Modello non disponibile." })
        if (!ready("composer"))
          return json(res, 503, { error: "Installa il compositore con pnpm models composer." })
        const result = await composer(signal.signal, () => compose(input.prompt, input.state, signal.signal))
        return json(res, 200, result)
      }
      json(res, 404, { error: "Richiesta sconosciuta." })
    } catch (error) {
      if (error instanceof GatewayError) return json(res, error.code, { error: error.message })
      if (!signal.signal.aborted)
        console.warn("[Studio]", error instanceof Error ? error.name : "Model error")
      json(res, error instanceof RangeError ? 429 : 500, {
        error: "Non ho potuto elaborare il comando. Riprova con una frase più breve.",
      })
    } finally {
      clearTimeout(timeout)
    }
  }
}

export function studioApi(key: string): Plugin {
  const local = routes(key)
  return {
    name: "studio-local-models",
    configureServer({ middlewares }) {
      middlewares.use(local)
    },
    configurePreviewServer({ middlewares }) {
      middlewares.use(local)
    },
  }
}
