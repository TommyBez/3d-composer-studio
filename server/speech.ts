import { gateway, GatewayError } from "./cloud.ts"

const speechModel = "google/gemini-transcribe-live-1"

// The live model only takes a stream. This one takes a whole phrase.
const phraseModel = "google/gemini-transcribe-1"

const address = "wss://ai-gateway.vercel.sh/v4/ai/transcription-model?ai-model-id=" + speechModel
const format = { type: "audio/pcm", rate: 16000 }
const frame = 64 * 1024

// Sounds are described in brackets or with notes, and are not words.
function wordsOf(text: unknown) {
  return String(text ?? "")
    .replace(/\[.*?\]|\(.*?\)|[♫♪]/g, "")
    .trim()
}

function wav(pcm: Buffer) {
  const header = Buffer.alloc(44)
  header.write("RIFF", 0)
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write("WAVEfmt ", 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(format.rate, 24)
  header.writeUInt32LE(format.rate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write("data", 36)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

async function transcribe(key: string, pcm: Buffer, signal: AbortSignal) {
  try {
    const reply = await gateway(
      key,
      "/v4/ai/transcription-model",
      { audio: wav(pcm).toString("base64"), mediaType: "audio/wav" },
      signal,
      {
        "ai-gateway-protocol-version": "0.0.1",
        "ai-transcription-model-specification-version": "4",
        "ai-model-id": phraseModel,
      },
    )
    return wordsOf(reply.text)
  } catch (error) {
    if (error instanceof GatewayError) throw error
    throw new GatewayError(502, "The voice service cannot be reached. Check the connection.")
  }
}

// Transcribes 16-bit mono PCM at 16 kHz while it is still being spoken, so
// that the words are ready soon after the last one. Some proxies, such as those
// of cloud workspaces, do not let WebSockets through: the phrase is then sent
// whole, over HTTPS, once it is over.
export function listen(key: string) {
  if (!key) throw new GatewayError(503, "Set AI_GATEWAY_API_KEY on the server.")
  // A WebSocket carries its credentials as a subprotocol.
  const socket = new WebSocket(address, ["ai-gateway-transcription.v1", "ai-gateway-auth." + key])
  const waiting: (string | Uint8Array<ArrayBuffer>)[] = []
  let resolve: (text: string) => void = () => {}
  let reject: (error: Error) => void = () => {}
  const promise = new Promise<string>((done, failed) => {
    resolve = done
    reject = failed
  })
  // A failure is reported to whoever finishes the phrase.
  promise.catch(() => {})

  let opened = false
  let refused = false
  let ended = false
  const hungUp = new AbortController()
  const send = (data: string | Uint8Array<ArrayBuffer>) => {
    if (!opened) waiting.push(data)
    else if (socket.readyState === WebSocket.OPEN) socket.send(data)
  }
  send(JSON.stringify({ type: "transcription-stream.start", inputAudioFormat: format }))

  const sendWhole = () => {
    if (!refused || !ended) return
    const pcm = Buffer.concat(waiting.filter((data) => typeof data !== "string"))
    transcribe(key, pcm, hungUp.signal).then(resolve, reject)
  }
  socket.onopen = () => {
    opened = true
    for (const data of waiting.splice(0)) socket.send(data)
  }
  socket.onmessage = ({ data }) => {
    const part = JSON.parse(String(data))
    if (part.type === "error") {
      reject(new GatewayError(502, "The voice service did not process the request."))
      socket.close()
    } else if (part.type === "finish") {
      resolve(wordsOf(part.text))
      socket.close()
    }
  }
  // The reason for a refused connection is not available here. The request that
  // replaces it reports a wrong key or missing credit.
  socket.onclose = () => {
    if (opened || hungUp.signal.aborted)
      return reject(new GatewayError(502, "The voice service interrupted the connection."))
    refused = true
    sendWhole()
  }

  return {
    get model() {
      return refused ? phraseModel : speechModel
    },
    push(pcm: Uint8Array) {
      for (let at = 0; at < pcm.length; at += frame) send(Uint8Array.from(pcm.subarray(at, at + frame)))
    },
    finish() {
      send(JSON.stringify({ type: "transcription-stream.audio-done" }))
      ended = true
      sendWhole()
      return promise
    },
    close() {
      hungUp.abort()
      socket.close()
    },
  }
}
