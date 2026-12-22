import { GatewayError } from "./cloud.ts"

export const speechModel = "google/gemini-transcribe-live-1"

const address = "wss://ai-gateway.vercel.sh/v4/ai/transcription-model?ai-model-id=" + speechModel
const format = { type: "audio/pcm", rate: 16000 }
const frame = 64 * 1024

// Transcribes 16-bit mono PCM at 16 kHz while it is still being spoken, so
// that the words are ready soon after the last one.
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

  const send = (data: string | Uint8Array<ArrayBuffer>) => {
    if (socket.readyState === WebSocket.CONNECTING) waiting.push(data)
    else if (socket.readyState === WebSocket.OPEN) socket.send(data)
  }
  send(JSON.stringify({ type: "transcription-stream.start", inputAudioFormat: format }))

  let opened = false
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
      // Sounds are described in brackets or with notes, and are not words.
      resolve(
        String(part.text ?? "")
          .replace(/\[.*?\]|\(.*?\)|[♫♪]/g, "")
          .trim(),
      )
      socket.close()
    }
  }
  // The reason for a refused connection is not available here.
  socket.onclose = () =>
    reject(
      new GatewayError(
        502,
        opened
          ? "The voice service interrupted the connection."
          : "The voice service refused the connection. Check the AI key and its credit.",
      ),
    )

  return {
    push(pcm: Uint8Array) {
      for (let at = 0; at < pcm.length; at += frame) send(Uint8Array.from(pcm.subarray(at, at + frame)))
    },
    finish() {
      send(JSON.stringify({ type: "transcription-stream.audio-done" }))
      return promise
    },
    close() {
      socket.close()
    },
  }
}
