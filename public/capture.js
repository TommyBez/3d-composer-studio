// Keep microphone timing on the audio thread, even while the UI is busy.
// The output is intentionally silent. Only the recorded loop is monitored.
class StudioCapture extends AudioWorkletProcessor {
  constructor() {
    super()
    this.block = new Float32Array(1024)
    this.used = 0
    this.nextFrame = undefined
    this.active = true
    this.port.onmessage = () => {
      this.active = false
    }
  }
  process(inputs) {
    if (!this.active) return false
    const input = inputs[0]?.[0]
    if (!input) {
      this.nextFrame = undefined
      this.used = 0
      return true
    }
    // At some quantum boundaries the browser repeats currentFrame once.
    // Count samples between anchors so a repeated timestamp cannot overlap
    // adjacent chunks. Re-anchor after an actual break in the input.
    if (this.nextFrame === undefined || Math.abs(currentFrame - this.nextFrame) > input.length) {
      this.nextFrame = currentFrame
      this.used = 0
    }
    for (let i = 0; i < input.length;) {
      if (!this.used) this.start = (this.nextFrame + i) / sampleRate
      const size = Math.min(this.block.length - this.used, input.length - i)
      this.block.set(size === input.length ? input : input.subarray(i, i + size), this.used)
      this.used += size
      i += size
      if (this.used === this.block.length) {
        this.port.postMessage({ at: this.start, samples: this.block }, [this.block.buffer])
        this.block = new Float32Array(1024)
        this.used = 0
      }
    }
    this.nextFrame += input.length
    return true
  }
}
registerProcessor("studio-capture", StudioCapture)
