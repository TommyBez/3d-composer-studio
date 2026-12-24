// Keep microphone timing on the audio thread, even while the UI is busy.
// The output is intentionally silent. Only the recorded loop is monitored.
class StudioCapture extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super()
    this.size = processorOptions.size
    this.clear()
    this.nextFrame = undefined
    this.active = true
    this.port.onmessage = () => {
      this.active = false
    }
  }
  // The microphone, and the two channels playing at the same moment.
  clear() {
    this.block = new Float32Array(this.size)
    this.left = new Float32Array(this.size)
    this.right = new Float32Array(this.size)
    this.playing = false
    this.used = 0
  }
  process(inputs) {
    if (!this.active) return false
    const input = inputs[0]?.[0]
    const [left, right = left] = inputs[1] ?? []
    if (!input) {
      this.nextFrame = undefined
      return true
    }
    // At some quantum boundaries the browser repeats currentFrame once.
    // Count samples between anchors so a repeated timestamp cannot overlap
    // adjacent chunks. Re-anchor after an actual break in the input.
    if (this.nextFrame === undefined || Math.abs(currentFrame - this.nextFrame) > input.length) {
      this.nextFrame = currentFrame
      this.clear()
    }
    for (let i = 0; i < input.length;) {
      if (!this.used) this.start = (this.nextFrame + i) / sampleRate
      const size = Math.min(this.block.length - this.used, input.length - i)
      this.block.set(size === input.length ? input : input.subarray(i, i + size), this.used)
      if (left) {
        this.left.set(left.subarray(i, i + size), this.used)
        this.right.set(right.subarray(i, i + size), this.used)
        this.playing = true
      }
      this.used += size
      i += size
      if (this.used === this.block.length) {
        const { block: samples, left, right } = this
        const chunk = this.playing ? { at: this.start, samples, left, right } : { at: this.start, samples }
        this.port.postMessage(chunk, [samples.buffer, ...(this.playing ? [left.buffer, right.buffer] : [])])
        this.clear()
      }
    }
    this.nextFrame += input.length
    return true
  }
}
registerProcessor("studio-capture", StudioCapture)
