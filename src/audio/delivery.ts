// What leaves the studio: how the mix is rendered and how it is written.
export const rates = [44100, 48000, 88200, 96000] as const
export type Rate = (typeof rates)[number]
// 32 bits are floating point. The others are dithered.
export const depths = [16, 24, 32] as const
export type Depth = (typeof depths)[number]
export type Format = "wav" | "mp3"
// Bits a second: the most that an MP3 can have.
export const mp3Rate = 320000

// Integrated loudness in LUFS, with the highest true peak in dBTP that suits
// it. Without a loudness the file is exactly what the speakers play.
export const targets = {
  mix: { name: "As mixed" },
  streaming: { name: "Streaming", loudness: -14, ceiling: -1 },
  loud: { name: "Loud", loudness: -9, ceiling: -1 },
  broadcast: { name: "Broadcast", loudness: -23, ceiling: -1 },
} as const satisfies Record<string, { name: string; loudness?: number; ceiling?: number }>
export type Target = keyof typeof targets

export interface Delivery {
  rate: Rate
  target: Target
  // How many times the loop is played.
  repeats: number
  // A loop begins with the tail of its own end and repeats without a seam. A
  // song begins from silence and lets the last notes ring.
  ending: "loop" | "ring"
}
export const loopDelivery: Delivery = { rate: 44100, target: "mix", repeats: 1, ending: "loop" }

// Measured on the whole file, as in EBU R 128.
export interface Report {
  // LUFS: gated over the file, and the loudest 3 s and 400 ms.
  integrated: number
  short: number
  momentary: number
  // Loudness range, in LU.
  range: number
  // dBTP.
  truePeak: number
}
export interface Rendered {
  audio: AudioBuffer
  report: Report
}
