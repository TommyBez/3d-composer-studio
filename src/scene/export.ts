import {
  AudioBufferSource,
  BufferTarget,
  CanvasSource,
  EncodedAudioPacketSource,
  type EncodedPacket,
  Mp4OutputFormat,
  NullTarget,
  Output,
  Quality,
  WebMOutputFormat,
  canEncodeAudio,
  canEncodeVideo,
} from "mediabunny"
import { score } from "../music/score.ts"
import { loopBeats, secondsPerBeat, type Project } from "../music/session.ts"
import { clamp } from "../music/theory.ts"
import { webgl } from "./webgl.ts"
import { canvasView } from "./canvas.ts"
import { pictures, type Picture } from "./picture.ts"
import type { Frame } from "./view.ts"

// Mediabunny 1.66.8 counts Opus CodecDelay when writing Segment.Duration.
// Preserve the complete last audio packet. Correct only the time displayed
// by players, and only for the known millisecond / Float64 header layout.
function webmClock() {
  let offset = -1
  const format = new WebMOutputFormat({
    onSegmentHeader(data, position) {
      // TimestampScale (1,000,000 ns), then Duration with an eight-byte value.
      const signature = [0x2a, 0xd7, 0xb1, 0x83, 0x0f, 0x42, 0x40, 0x44, 0x89, 0x88]
      const base = data.findIndex(
        (byte, i) => byte === signature[0] && signature.every((v, j) => data[i + j] === v),
      )
      if (base >= 0 && base + signature.length + 8 <= data.length) offset = position + base + signature.length
    },
  })
  return {
    format,
    finish(file: ArrayBuffer, seconds: number) {
      if (offset < 0) return
      const header = new DataView(file)
      const extra = header.getFloat64(offset) - seconds * 1000
      if (extra > -1 && extra < 60) header.setFloat64(offset, seconds * 1000)
    },
  }
}
async function codecs(sampleRate: number, width: number, height: number) {
  const audio = { numberOfChannels: 2, sampleRate, quality: new Quality({ bitrate: 256000 }) }
  const video = { width, height, frameRate: 60, quality: new Quality({ bitrate: 14000000 }) }
  if ((await canEncodeVideo("avc", video)) && (await canEncodeAudio("aac", audio))) {
    return {
      format: new Mp4OutputFormat(),
      ext: "mp4",
      video: { codec: "avc", ...video },
      audio: { codec: "aac", ...audio },
    } as const
  }
  video.frameRate = 30
  if (
    (await canEncodeVideo("vp9", video)) &&
    (await canEncodeAudio("opus", { ...audio, sampleRate: opusRate }))
  ) {
    return {
      ...webmClock(),
      ext: "webm",
      video: { codec: "vp9", ...video },
      audio: { codec: "opus", ...audio },
    } as const
  }
  throw new Error("To export video, use a browser with WebCodecs and H.264 or VP9 encoding.")
}

type Packet = { packet: EncodedPacket; meta?: EncodedAudioChunkMetadata }
const opusRate = 48000

// "mp4" or "webm", whichever this browser can write.
export async function videoExtension(picture: Picture) {
  const [width, height] = pictures[picture].size
  return (await codecs(48000, width, height)).ext
}

// Both codecs encode complete packets. Collect timestamps and encoder delay
// first so that the video contains precisely one period of music.
async function packetsFor(codec: "aac" | "opus", quality: Quality, audio: AudioBuffer, signal: AbortSignal) {
  const packets: Packet[] = []
  const encoder = new AudioBufferSource({
    codec,
    quality,
    onEncodedPacket(packet, meta) {
      packets.push({ packet, meta })
    },
  })
  const format = codec === "aac" ? new Mp4OutputFormat() : new WebMOutputFormat()
  const encoded = new Output({ format, target: new NullTarget() })
  encoded.addAudioTrack(encoder)
  try {
    await encoded.start()
    signal.throwIfAborted()
    await encoder.add(audio)
    encoder.close()
    await encoded.finalize()
    signal.throwIfAborted()
    return packets
  } catch (error) {
    await encoded.cancel().catch(() => {})
    throw error
  }
}

// Opus counts pre-skip at 48 kHz. Resample before encoding to avoid the
// unreported delay of a 44.1 -> 48 kHz conversion inside the browser codec.
async function opusPackets(mix: AudioBuffer, quality: Quality, signal: AbortSignal) {
  const count = Math.round(mix.duration * opusRate)
  const context = new OfflineAudioContext(2, count, opusRate)
  const source = context.createBufferSource()
  source.buffer = mix
  source.loop = true
  source.connect(context.destination)
  source.start()
  const audio = await context.startRendering()
  const first = await packetsFor("opus", quality, audio, signal)
  const last = first.at(-1)!.packet
  const padding = Math.round((last.timestamp + last.duration) * opusRate) - count
  if (padding <= 0 || padding >= count) return first

  // Place codec padding *before* the first attack. The prefix is taken
  // from the previous lap and then skipped. No musical samples are cut.
  const padded = context.createBuffer(2, count + padding, opusRate)
  for (let ear = 0; ear < 2; ear++) {
    const channel = audio.getChannelData(ear)
    padded.copyToChannel(channel.subarray(count - padding), ear)
    padded.copyToChannel(channel, ear, padding)
  }
  const aligned = await packetsFor("opus", quality, padded, signal)
  const head = aligned[0].meta?.decoderConfig
  if (!head?.description || aligned.length !== first.length) return first
  const data = head.description
  const header = (
    ArrayBuffer.isView(data)
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      : new Uint8Array(data)
  ).slice()
  if (header.length < 19 || new TextDecoder().decode(header.subarray(0, 8)) !== "OpusHead") return first
  const view = new DataView(header.buffer)
  const priming = view.getUint16(10, true)
  const skip = priming + padding
  if (skip > 65535 || Math.round(-aligned[0].packet.timestamp * opusRate) !== priming) return first
  view.setUint16(10, skip, true)
  head.description = header
  return aligned.map(({ packet, meta }) => ({
    packet: packet.clone({ timestamp: packet.timestamp - padding / opusRate }),
    meta,
  }))
}

function audioTrack(codec: "aac" | "opus", quality: Quality, mix: AudioBuffer, signal: AbortSignal) {
  const source = new EncodedAudioPacketSource(codec)
  async function write() {
    const packets =
      codec === "opus"
        ? await opusPackets(mix, quality, signal)
        : await packetsFor("aac", quality, mix, signal)
    for (const { packet, meta } of packets) {
      signal.throwIfAborted()
      const frames = mix.length - Math.round(packet.timestamp * mix.sampleRate)
      if (frames <= 0) break
      const duration = frames / mix.sampleRate
      await source.add(packet.duration > duration ? packet.clone({ duration }) : packet, meta)
    }
    source.close()
  }
  return { source, write }
}
export type VideoOptions = {
  picture?: Picture
  // How many times a song that ends is played. Without a number the video is a
  // loop, whose last frame leads to the first one.
  laps?: number
  signal: AbortSignal
  progress: (fraction: number) => void
}

// All frame timestamps come from the length of the offline mix. No screen
// capture, device permissions or real-time scheduling is involved, even on a
// slow GPU.
export async function renderVideo(
  project: Project,
  mix: AudioBuffer,
  { picture = "landscape", laps, signal, progress }: VideoOptions,
) {
  const [width, height] = pictures[picture].size
  const seconds = mix.duration
  const media = await codecs(mix.sampleRate, width, height)
  signal.throwIfAborted()
  const canvas = document.createElement("canvas")
  const context = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: "high-performance",
  })
  const view = context ? webgl(canvas, context) : canvasView(canvas)
  const output = new Output({ format: media.format, target: new BufferTarget() })
  // Lets the page draw and answer. The timers of a hidden tab run once a second,
  // and an export has to go on as fast there; a message is never held back.
  const { port1, port2 } = new MessageChannel()
  const breathe = () =>
    new Promise((resolve) => {
      port1.onmessage = resolve
      port2.postMessage(0)
    })
  try {
    view.resize(width, height)
    const { codec, quality, frameRate } = media.video
    const video = new CanvasSource(canvas, { codec, quality, keyFrameInterval: 1 })
    const audio = audioTrack(media.audio.codec, media.audio.quality, mix, signal)
    output.addVideoTrack(video)
    output.addAudioTrack(audio.source)
    const { song } = project
    const frames = Math.ceil(seconds * frameRate)
    // When the last note has been played, the light goes out with its echo.
    const end = laps === undefined ? Infinity : laps * loopBeats(song) * secondsPerBeat(song)
    const frame: Frame = { project, performance: score(song), beat: 0, power: 1, mic: 0, laps }
    let checkpoint = performance.now()
    const draw = async () => {
      for (let i = 0; i < frames; i++) {
        signal.throwIfAborted()
        const time = i / frameRate
        const left = time < end ? 1 : clamp((seconds - time) / (seconds - end), 0, 1)
        frame.beat = time / secondsPerBeat(song)
        frame.fade = left * left * (3 - 2 * left)
        view.draw(frame)
        await video.add(time, Math.min(seconds - time, 1 / frameRate))
        if (performance.now() - checkpoint > 65) {
          progress(((i + 1) / frames) * 0.99)
          await breathe()
          checkpoint = performance.now()
        }
      }
      video.close()
    }
    await output.start()
    await Promise.all([audio.write(), draw()])
    signal.throwIfAborted()
    await output.finalize()
    const file = output.target.buffer
    if (!file) throw new Error("Video unavailable.")
    if (media.ext === "webm") media.finish(file, seconds)
    return { blob: new Blob([file], { type: "video/" + media.ext }), extension: media.ext }
  } catch (error) {
    await output.cancel().catch(() => {})
    throw error
  } finally {
    port1.close()
    view.dispose()
    context?.getExtension("WEBGL_lose_context")?.loseContext()
    canvas.width = 0
  }
}
