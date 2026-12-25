import { registerMp3Encoder } from "@mediabunny/mp3-encoder"
import { AudioBufferSource, BufferTarget, Mp3OutputFormat, Output, Quality } from "mediabunny"
import type { Song } from "../music/session.ts"
import { keyName } from "../music/theory.ts"
import { mp3Rate } from "./delivery.ts"

// The encoder begins with some silence and fills its last frame with more. The
// first frame of the file, which holds no music, tells players how much of both
// to leave out: Mediabunny writes the first number, this the second, and then a
// loop goes round without a gap.
const [frameLength, encoderDelay] = [1152, 576]
function trimEnd(tag: Uint8Array, length: number) {
  const text = new TextDecoder("latin1").decode(tag)
  const [info, lame] = [text.search(/Info|Xing/), text.indexOf("LAME")]
  if (info < 0 || lame < 0) return
  const frames = new DataView(tag.buffer, tag.byteOffset).getUint32(info + 8)
  const rest = frames * frameLength - encoderDelay - length
  tag[lame + 22] = (tag[lame + 22] & 0xf0) | (rest >> 8)
  tag[lame + 23] = rest & 0xff
  // CRC-16 of all that comes before it.
  let sum = 0
  for (const byte of tag.subarray(0, lame + 34)) {
    sum ^= byte
    for (let bit = 0; bit < 8; bit++) sum = sum & 1 ? (sum >> 1) ^ 0xa001 : sum >> 1
  }
  tag[lame + 34] = sum >> 8
  tag[lame + 35] = sum & 0xff
}

export async function mp3Of(
  audio: AudioBuffer,
  { title, song }: { title: string; song: Song },
  { signal, progress }: { signal: AbortSignal; progress: (fraction: number) => void },
) {
  registerMp3Encoder()
  let tagAt = -1
  const format = new Mp3OutputFormat({ onXingFrame: (_, position) => (tagAt = position) })
  const output = new Output({ format, target: new BufferTarget() })
  const source = new AudioBufferSource({
    codec: "mp3",
    quality: new Quality({ bitrate: mp3Rate }),
    onEncodedPacket: ({ timestamp }) => progress(Math.max(0, timestamp / audio.duration)),
  })
  output.addAudioTrack(source)
  output.setMetadataTags({
    title,
    beatsPerMinute: song.bpm,
    genre: song.style === "Free" ? undefined : song.style,
    // What DJ programs mix by.
    raw: { TKEY: keyName(song.progression[0]) },
  })
  const cancel = () => void output.cancel().catch(() => {})
  signal.addEventListener("abort", cancel)
  try {
    await output.start()
    await source.add(audio)
    source.close()
    await output.finalize()
    signal.throwIfAborted()
    const file = output.target.buffer!
    if (tagAt >= 0) trimEnd(new Uint8Array(file, tagAt, 512), audio.length)
    return new Blob([file], { type: "audio/mpeg" })
  } finally {
    signal.removeEventListener("abort", cancel)
  }
}
