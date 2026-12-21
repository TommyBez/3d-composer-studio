import { statSync } from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import { resolve } from "node:path"
import { createRequire } from "node:module"
import type { Connect, Plugin } from "vite"
import { modelPath, models } from "./models.ts"
import { transcribe } from "./speech.ts"
import { compose } from "./composer.ts"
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
function queue() {
  let next = Promise.resolve()
  let count = 0
  return function schedule<T>(fn: () => Promise<T>) {
    if (count >= 4) throw new RangeError("Coda piena")
    count++
    const job = next.then(fn)
    next = job
      .then(
        () => {},
        () => {},
      )
      .finally(() => {
        count--
      })
    return job
  }
}
const speech = queue(),
  composer = queue()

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
        const text = await speech(() => {
          signal.signal.throwIfAborted()
          return transcribe(pcm, code === "it" || code === "en" ? code : "auto")
        })
        return json(res, 200, {
          text,
          model: models.speech.file,
          elapsedMs: Math.round(performance.now() - start),
        })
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
            await composer(() => cloudCompose(key, input.provider, input.prompt, input.state, signal.signal)),
          )
        }
        if (input.provider !== "local") return json(res, 400, { error: "Modello non disponibile." })
        if (!ready("composer"))
          return json(res, 503, { error: "Installa il compositore con pnpm models composer." })
        const result = await composer(() => compose(input.prompt, input.state, signal.signal))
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
