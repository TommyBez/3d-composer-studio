declare module "signalsmith-stretch" {
  interface Stretch extends AudioWorkletNode {
    configure(options: { blockMs: number; intervalMs: number }): Promise<void>
    addBuffers(samples: Float32Array[]): Promise<number>
    schedule(options: {
      active: boolean
      output: number
      input: number
      rate: number
      semitones: number
      tonalityHz?: number
      formantSemitones: number
      formantCompensation: boolean
      formantBaseHz: number
    }): Promise<void>
  }
  export default function create(ctx: BaseAudioContext, options: AudioWorkletNodeOptions): Promise<Stretch>
}
