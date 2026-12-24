import { clamp } from "../music/theory.ts"
import type { Depth } from "./delivery.ts"

export const channelsOf = (audio: AudioBuffer) =>
  Array.from({ length: audio.numberOfChannels }, (_, c) => audio.getChannelData(c))

export function bufferOf(channels: Float32Array<ArrayBuffer>[], sampleRate: number, length?: number) {
  const buffer = new AudioBuffer({
    numberOfChannels: channels.length,
    length: length ?? channels[0].length,
    sampleRate,
  })
  for (const [c, samples] of channels.entries()) buffer.copyToChannel(samples, c)
  return buffer
}

// Noise as large as the last bit turns the error of rounding, which follows the
// music as a distortion, into a hiss that does not. The difference of two
// uniform numbers has the triangular shape that hides it best. The seed is
// fixed: the same mix always gives the same file.
function triangular() {
  let state = 0x2545f491
  const uniform = () => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return (state >>> 0) / 2 ** 32
  }
  return () => uniform() - uniform()
}

export function encodeWav(channels: Float32Array[], rate: number, depth: Depth = 16) {
  const width = depth / 8
  const frames = channels[0].length
  const bytes = frames * channels.length * width
  // Samples in floating point need a longer header, with their number.
  const float = depth === 32
  const head = float ? 58 : 44
  const buffer = new ArrayBuffer(head + bytes + (bytes % 2))
  const data = new DataView(buffer)
  let at = 0
  const label = (word: string) => {
    for (const letter of word) data.setUint8(at++, letter.charCodeAt(0))
  }
  const short = (value: number) => data.setUint16((at += 2) - 2, value, true)
  const long = (value: number) => data.setUint32((at += 4) - 4, value, true)
  label("RIFF")
  long(buffer.byteLength - 8)
  label("WAVEfmt ")
  long(float ? 18 : 16)
  short(float ? 3 : 1)
  short(channels.length)
  long(rate)
  long(rate * channels.length * width)
  short(channels.length * width)
  short(depth)
  if (float) {
    short(0)
    label("fact")
    long(4)
    long(frames)
  }
  label("data")
  long(bytes)
  const max = 2 ** (depth - 1) - 1
  const noise = triangular()
  for (let i = 0; i < frames; i++)
    for (const samples of channels) {
      if (float) data.setFloat32(at, samples[i], true)
      else {
        const value = clamp(Math.round(samples[i] * max + noise()), -max, max)
        data.setInt16(at, value, true)
        if (depth === 24) data.setInt8(at + 2, value >> 16)
      }
      at += width
    }
  return buffer
}

export function asWave(audio: AudioBuffer, depth: Depth = 24) {
  return new Blob([encodeWav(channelsOf(audio), audio.sampleRate, depth)], { type: "audio/wav" })
}

const remainders = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let bit = 0; bit < 8; bit++) i = i & 1 ? (i >>> 1) ^ 0xedb88320 : i >>> 1
  return i
})
async function checksum(data: Blob) {
  // A piece at a time: the page goes on while it is read.
  const piece = 2 ** 22
  let sum = -1
  for (let at = 0; at < data.size; at += piece)
    for (const byte of new Uint8Array(await data.slice(at, at + piece).arrayBuffer()))
      sum = remainders[(sum ^ byte) & 255] ^ (sum >>> 8)
  return ~sum >>> 0
}

// An archive of files stored as they are: sound hardly gets smaller.
export async function zip(files: { name: string; data: Blob }[]) {
  const parts: BlobPart[] = []
  const directory: BlobPart[] = []
  let offset = 0,
    listed = 0
  const now = new Date()
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()
  // Each field is a number and its bytes.
  const fields = (...list: [value: number, bytes: 2 | 4][]) => {
    const data = new DataView(new ArrayBuffer(list.reduce((sum, [, bytes]) => sum + bytes, 0)))
    let at = 0
    for (const [value, bytes] of list) {
      if (bytes === 2) data.setUint16(at, value, true)
      else data.setUint32(at, value, true)
      at += bytes
    }
    return data
  }
  for (const { name, data } of files) {
    const title = new TextEncoder().encode(name)
    if (offset + data.size > 0xffffffff) throw new Error("The archive would be larger than 4 GB.")
    // Version 2, names in UTF-8, no compression.
    const common: Parameters<typeof fields> = [
      [20, 2],
      [0x800, 2],
      [0, 2],
      [time, 2],
      [date, 2],
      [await checksum(data), 4],
      [data.size, 4],
      [data.size, 4],
      [title.length, 2],
      [0, 2],
    ]
    const entry = fields([0x04034b50, 4], ...common)
    const record = fields([0x02014b50, 4], [20, 2], ...common, [0, 2], [0, 4], [0, 4], [offset, 4])
    parts.push(entry, title, data)
    directory.push(record, title)
    offset += entry.byteLength + title.length + data.size
    listed += record.byteLength + title.length
  }
  const { length } = files
  const end = fields([0x06054b50, 4], [0, 4], [length, 2], [length, 2], [listed, 4], [offset, 4], [0, 2])
  return new Blob([...parts, ...directory, end], { type: "application/zip" })
}
