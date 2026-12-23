// Synthesizers of closed tracks, ready for the next ones. Every seek and every
// edit replaces a processor, and an instance takes more than a megabyte.
const spare = []

// A complete, immutable lap is sent when the part changes. Repeat it in
// audio frames so a long main-thread task can never delay the next beat.
class InstrumentProcessor extends AudioWorkletProcessor {
  constructor({ processorOptions: { module, events, period, step } }) {
    super()
    this.dsp = spare.pop() ?? new WebAssembly.Instance(module).exports
    // Also clears whatever the last track left ringing.
    const address = this.dsp.init(sampleRate)
    this.audio = new Float32Array(this.dsp.memory.buffer, address, 1024)
    this.events = events
    // A held note resumed during a seek belongs only to the initial lap.
    // A one-shot audition has no second lap.
    this.first = period > 0 ? events.findIndex((event) => event.offset === 0) : -1
    this.next = 0
    this.period = period
    this.lap = 0
    this.at = this.eventFrame()
    this.closed = false
    this.broken = false
    this.port.onmessage = ({ data }) => {
      if (!data) {
        this.closed = true
        this.port.close()
        if (!this.broken) spare.push(this.dsp)
        return
      }
      // Edits take effect at the next attack. A held key keeps its phase.
      this.controls = data
    }
    this.duck = 0
    this.hold = 0
    this.depth = 0
    this.attack = 1 - Math.exp(-1 / (0.003 * sampleRate))
    this.release = Math.exp(-1 / (step * 0.086 * sampleRate))
    this.holdTime = Math.round(step * 0.086 * sampleRate)
  }

  eventFrame() {
    if (this.next < 0) return Infinity
    return Math.round(this.events[this.next].frame + this.lap * this.period)
  }

  startEvent(frame) {
    const e = this.events[this.next]
    const late = (frame - this.at) / sampleRate
    if (late < e.duration) {
      if (e.expression)
        for (let i = 0; i < e.expression.length; i++) {
          const point = e.expression[i]
          this.dsp.expression(point[0], point[1])
        }
      const c = this.controls ?? e
      this.dsp.note(
        e.id,
        e.midi,
        e.velocity,
        e.duration - late,
        e.offset + late,
        e.glide,
        e.seed,
        c.attack,
        c.release,
        c.touch,
        c.motion,
      )
      if (e.midi === 36) {
        this.depth = e.velocity
        this.hold = this.holdTime
      }
    }
    if (++this.next === this.events.length) {
      this.next = this.first
      this.lap++
    }
    this.at = this.eventFrame()
  }

  // Views of the planar output, kept while the block size stays the same.
  resize(count) {
    this.size = count
    this.left = this.audio.subarray(0, count)
    this.right = this.audio.subarray(count, 2 * count)
  }

  process(_inputs, outputs) {
    if (this.closed) return false
    // A synthesizer that stops halfway never answers again: until the end of
    // the block, take it for lost, and no other track will receive it.
    this.broken = true
    const left = outputs[0][0],
      right = outputs[0][1]
    const control = outputs.length === 2 ? outputs[1][0] : null
    // Use the clock for alignment once, then count the frames supplied by
    // the renderer. A repeated currentFrame stamp cannot shift the rhythm.
    this.renderFrame ??= currentFrame
    let cursor = 0
    while (cursor < left.length) {
      const frame = this.renderFrame + cursor
      while (this.at <= frame) this.startEvent(frame)
      const count = Math.min(512, left.length - cursor, this.at - frame)
      this.dsp.process(count)
      if (count !== this.size) this.resize(count)
      left.set(this.left, cursor)
      right.set(this.right, cursor)
      // Outputs start at zero, so a settled gate has nothing to write.
      if (control && (this.hold > 0 || this.duck > 0)) {
        for (let j = 0; j < count; j++) {
          if (this.hold > 0) {
            this.duck += this.attack * (this.depth - this.duck)
            this.hold--
          } else this.duck *= this.release
          control[cursor + j] = -this.duck
        }
        if (this.duck < 1e-9) this.duck = 0
      }
      cursor += count
    }
    this.renderFrame += left.length
    this.broken = false
    return true
  }
}
registerProcessor("composer-instrument", InstrumentProcessor)

class MasterProcessor extends AudioWorkletProcessor {
  constructor({ processorOptions: { module } }) {
    super()
    this.dsp = new WebAssembly.Instance(module).exports
    const start = this.dsp.prepare_master(sampleRate)
    this.buffer = new Float32Array(this.dsp.memory.buffer, start, 1024)
    this.port.onmessage = () => {
      this.closed = true
      this.port.close()
    }
  }
  process(inputs, outputs) {
    if (this.closed) return false
    const input = inputs[0],
      left = outputs[0][0],
      right = outputs[0][1]
    const buffer = this.buffer
    for (let start = 0; start < left.length; start += 512) {
      const size = Math.min(512, left.length - start)
      if (size !== this.size) {
        this.size = size
        this.left = buffer.subarray(0, size)
        this.right = buffer.subarray(size, 2 * size)
      }
      const part = (channel) => (size === left.length ? channel : channel.subarray(start, start + size))
      if (input[0]) {
        this.left.set(part(input[0]))
        this.right.set(part(input[1] ?? input[0]))
      } else buffer.fill(0, 0, 2 * size)
      this.dsp.limit(size)
      left.set(this.left, start)
      right.set(this.right, start)
    }
    return true
  }
}
registerProcessor("composer-master", MasterProcessor)
