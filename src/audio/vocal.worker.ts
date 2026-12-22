import { polish } from "./polish.ts"
import { readPhrase, sing, type Part } from "./tuning.ts"

export type VocalJob = {
  samples: Float32Array<ArrayBuffer>
  rate: number
  bpm: number
  progression: string[]
  parts: Part[]
  polished: boolean
}

self.onmessage = ({ data }: MessageEvent<VocalJob>) => {
  const { samples, rate, parts, polished } = data
  const phrase = readPhrase(samples, rate, data)
  const voice = polished ? polish(samples, rate) : samples
  const layers = parts.map((part) => sing(phrase, part, voice))
  self.postMessage(layers, { transfer: layers.map((layer) => layer.buffer) })
}
