// A complete, immutable lap is sent when the part changes. Repeat it in
// audio frames so a long main-thread task can never delay the next beat.
class InstrumentProcessor extends AudioWorkletProcessor {
  constructor({ processorOptions: { module, events, period, step } }) {
    super()
    this.dsp = new WebAssembly.Instance(module).exports
    const address = this.dsp.init(sampleRate)
    this.audio = new Float32Array(this.dsp.memory.buffer, address, 1024)
    this.events = events
    // A held note resumed during a seek belongs only to the initial lap.
    // A one-shot audition has no second lap.
    this.first = period > 0 ? events.findIndex((event) => event.offset === 0) : -1
    this.next = 0
    this.period = period
    this.lap = 0
    this.closed = false
    this.port.onmessage = ({ data }) => {
      if (!data) {
        this.closed = true
        this.port.close()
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
    const late = (frame - this.eventFrame()) / sampleRate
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
  }

  process(_inputs, outputs) {
    if (this.closed) return false
    const left = outputs[0][0],
      right = outputs[0][1]
    const control = outputs.length === 2 ? outputs[1][0] : null
    // Use the clock for alignment once, then count the frames supplied by
    // the renderer. A repeated currentFrame stamp cannot shift the rhythm.
    this.renderFrame ??= currentFrame
    let cursor = 0
    while (cursor < left.length) {
      const frame = this.renderFrame + cursor
      while (this.eventFrame() <= frame) this.startEvent(frame)
      const count = Math.min(512, left.length - cursor, this.eventFrame() - frame)
      this.dsp.process(count)
      for (let j = 0; j < count; j++) {
        left[cursor + j] = this.audio[j]
        right[cursor + j] = this.audio[count + j]
        if (control) {
          if (this.hold > 0) {
            this.duck += this.attack * (this.depth - this.duck)
            this.hold--
          } else this.duck *= this.release
          control[cursor + j] = -this.duck
        }
      }
      cursor += count
    }
    this.renderFrame += left.length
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
      for (let j = 0; j < size; j++) {
        buffer[j] = input[0]?.[start + j] ?? 0
        buffer[size + j] = input[1]?.[start + j] ?? buffer[j]
      }
      this.dsp.limit(size)
      for (let j = 0; j < size; j++) {
        left[start + j] = buffer[j]
        right[start + j] = buffer[size + j]
      }
    }
    return true
  }
}
registerProcessor("composer-master", MasterProcessor)
