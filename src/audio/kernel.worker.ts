// The processors of the live graph, driven faster than real time. Loading
// the same script keeps the bounce identical to playback by construction.
export type KernelJob = {
  script: string
  processor: "composer-instrument" | "composer-master"
  options: object
  rate: number
  length: number
  input: Float32Array<ArrayBuffer>[]
  outputs: number[]
}

type Processor = { process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean }
type ProcessorClass = new (options: { processorOptions: object }) => Processor
const processors = new Map<string, ProcessorClass>()

async function run(job: KernelJob) {
  Object.assign(self, {
    sampleRate: job.rate,
    currentFrame: 0,
    AudioWorkletProcessor: class {
      port = { onmessage: null, postMessage() {}, close() {} }
    },
    registerProcessor: (name: string, type: ProcessorClass) => processors.set(name, type),
  })
  if (!processors.size) await import(/* @vite-ignore */ job.script)
  const processor = new (processors.get(job.processor)!)({ processorOptions: job.options })
  const outputs = job.outputs.map((channels) =>
    Array.from({ length: channels }, () => new Float32Array(job.length)),
  )
  processor.process([job.input], outputs)
  self.postMessage(outputs, { transfer: outputs.flat().map((channel) => channel.buffer) })
}

self.onmessage = ({ data }: MessageEvent<KernelJob>) => {
  // Only an uncaught exception, not a rejection, reaches worker.onerror.
  run(data).catch((error) =>
    setTimeout(() => {
      throw error
    }),
  )
}
