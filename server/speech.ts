import { modelPath } from "./models.ts"

async function openWhisper() {
  const { initWhisper } = await import("@fugood/whisper.node")
  const filePath = modelPath("speech")
  return initWhisper({ filePath, useGpu: true, useFlashAttn: true }).catch(() =>
    initWhisper({ filePath, useGpu: false, useFlashAttn: true }),
  )
}

let model: ReturnType<typeof openWhisper> | undefined

export function loadSpeech() {
  return (model ??= openWhisper().catch((error) => {
    model = undefined
    throw error
  }))
}

export async function transcribe(pcm: Buffer, language: "it" | "en" | "auto", signal?: AbortSignal) {
  const whisper = await loadSpeech()
  signal?.throwIfAborted()
  // The shortened encoder window was producing duplicate sentences on
  // short commands. Keep at least 10.24 s of context without waiting for
  // more input. 50 encoder positions/s, aligned to 64 as in whisper.cpp.
  const seconds = pcm.byteLength / 32000
  const audioCtx = Math.min(1500, Math.max(512, Math.ceil(((seconds + 2) * 50) / 64) * 64))
  const job = whisper.transcribeData(pcm, {
    language,
    audioCtx,
    maxThreads: 4,
    temperature: 0,
    temperatureInc: 0,
    maxTokens: Math.max(12, Math.ceil(seconds * 9)),
    singleSegment: false,
    suppressNst: true,
    prompt:
      "Music studio. BPM, MIDI, synth, groove, piano, organ, arpeggio, bass, drums, chord, major, minor, settima, accordi, basso, batteria.",
  })
  const stop = () => void job.stop()
  signal?.addEventListener("abort", stop, { once: true })
  const result = await job.promise.finally(() => signal?.removeEventListener("abort", stop))
  signal?.throwIfAborted()
  const text = result.result.trim()
  if (
    result.segments.some((segment) => (segment.noSpeechProb ?? 0) > 0.85 && (segment.avgLogprob ?? 0) < -0.65)
  )
    return ""
  return text.replace(/\[.*?\]|\(.*?\)|[♫♪]/g, "").trim()
}
