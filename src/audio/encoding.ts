import { clamp } from "../music/theory.ts"

export function encodeWav(samples: Float32Array[], rate: number, bits: 16 | 24 = 16) {
  const width = bits / 8
  const max = 2 ** (bits - 1) - 1
  const size = samples[0].length
  const channels = samples.length
  const bytes = size * channels * width
  const buffer = new ArrayBuffer(44 + bytes + (bytes % 2))
  const data = new DataView(buffer)
  function label(at: number, word: string) {
    for (let i = 0; i < word.length; i++) data.setUint8(at + i, word.charCodeAt(i))
  }
  label(0, "RIFF")
  data.setUint32(4, buffer.byteLength - 8, true)
  label(8, "WAVEfmt ")
  data.setUint32(16, 16, true)
  data.setUint16(20, 1, true)
  data.setUint16(22, channels, true)
  data.setUint32(24, rate, true)
  data.setUint32(28, rate * channels * width, true)
  data.setUint16(32, channels * width, true)
  data.setUint16(34, bits, true)
  label(36, "data")
  data.setUint32(40, bytes, true)
  for (let i = 0; i < size; i++) {
    for (let c = 0; c < channels; c++) {
      const at = 44 + (i * channels + c) * width
      const value = Math.round(clamp(samples[c][i], -1, 1) * max)
      data.setInt16(at, value, true)
      if (bits === 24) data.setUint8(at + 2, value >> 16)
    }
  }
  return buffer
}

export function asWave(audio: AudioBuffer, depth: 16 | 24 | 32 = 24) {
  return new Blob(
    [
      encodeWav(
        Array.from({ length: audio.numberOfChannels }, (_, c) => audio.getChannelData(c)),
        audio.sampleRate,
        depth === 16 ? 16 : 24,
      ),
    ],
    { type: "audio/wav" },
  )
}

// TEMPORARY: replaced by the new engine.
export async function zip(files: { name: string; data: Blob }[]) {
  return new Blob(
    files.map((f) => f.data),
    { type: "application/zip" },
  )
}
