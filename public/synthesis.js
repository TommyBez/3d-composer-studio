// The whole studio in one node. The WASM desk plays every track, mixes and
// finishes the song; the host only sends what changes, as a list of commands
// (src/audio/desk.ts). Exports drive the same class in a worker, faster than
// real time, and are what the speakers play by construction.
const quantum = 128
// The exchange area of dsp/src/desk: the output, then the inputs for the voice
// and for the key that lowers the backing, then the buses.
const channelCount = 15
const voice = 2
const key = 4
const eventSize = 14
const meterCount = 16 + 2 * 32
// Below -100 dB for half a second there is nothing left to hear.
const threshold = 1e-5
const patience = 0.5

class DeskProcessor extends AudioWorkletProcessor {
  constructor({ processorOptions: { module, players = 0, tape = 0 } }) {
    super()
    this.dsp = new WebAssembly.Instance(module).exports
    this.levels = new Float32Array(meterCount)
    // Only the speakers have to be in time.
    if (players) this.dsp.desk_rehearse(sampleRate)
    this.open(players)
    if (tape) this.dsp.desk_tape(tape)
    this.port.onmessage = ({ data }) => {
      try {
        this.run(data)
      } catch (error) {
        // Nobody hears of an exception in a message. The next block raises it.
        this.failure = error
      }
    }
    this.port.postMessage(["ready", this.dsp.desk_latency()])
  }

  // A command is one of the methods below, or goes to the desk as it is.
  run(commands) {
    for (const [name, ...values] of commands)
      if (name in this) this[name](...values)
      else this.dsp["desk_" + name](...values)
  }

  open(players, rate = sampleRate) {
    this.area = this.dsp.desk_open(rate, players)
    this.memory = undefined
    this.frame = NaN
    this.measuring = 0
    this.age = 0
    this.sounding = false
    this.quiet = Infinity
  }
  mix(values, immediate) {
    const address = this.dsp.desk_params()
    new Float32Array(this.dsp.memory.buffer, address, values.length).set(values)
    this.dsp.desk_mix(immediate)
  }
  part(slot, frame, period, beat, mode, records, events) {
    const address = this.dsp.desk_events(events, (records.length - events * eventSize) / 2)
    if (!address) throw new Error("No song has so many notes.")
    new Float64Array(this.dsp.memory.buffer, address, records.length).set(records)
    this.dsp.desk_part(slot, frame, period, beat, mode)
  }
  measure(on) {
    this.measuring = on
    this.dsp.desk_measure(on)
  }
  close() {
    this.closed = true
    this.port.close()
  }

  // Views of the exchange area, made again only when the memory has grown.
  get channels() {
    const { buffer } = this.dsp.memory
    if (this.memory !== buffer) {
      this.memory = buffer
      this.views = Array.from(
        { length: channelCount },
        (_, c) => new Float32Array(buffer, this.area + c * quantum * 4, quantum),
      )
    }
    return this.views
  }

  // The recorded voice and its key, for as long as they are connected. The desk
  // forgets them after every block.
  listen([singer, room], at, count) {
    const copy = (input, c) => this.channels[c].set(input.subarray(at, at + count))
    if (singer?.length) {
      copy(singer[0], voice)
      copy(singer[singer.length - 1], voice + 1)
    }
    if (room?.length) copy(room[0], key)
  }

  process(inputs, [[left, right]]) {
    if (this.closed) return false
    if (this.failure) throw this.failure
    const frames = left.length
    // At some boundaries the browser repeats currentFrame once. Count the frames
    // instead, and look at the clock again only after an actual break.
    if (!(Math.abs(currentFrame - this.frame) <= frames)) this.frame = currentFrame
    let peak = 0
    for (let at = 0; at < frames; at += quantum) {
      const count = Math.min(quantum, frames - at)
      this.listen(inputs, at, count)
      // The output is already silent, and so it stays.
      if (!this.dsp.desk_render(this.frame + at, count)) continue
      const [l, r] = this.channels
      for (let i = 0; i < count; i++) {
        left[at + i] = l[i]
        right[at + i] = r[i]
        peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]))
      }
    }
    this.frame += frames
    this.report(peak, frames)
    return true
  }

  // The host stops the clock once the last tail has faded, and shows the levels
  // thirty times a second while somebody looks.
  report(peak, frames) {
    this.quiet = peak > threshold ? 0 : this.quiet + frames
    const sounding = this.quiet < patience * sampleRate
    this.age += frames
    if (this.measuring && this.age >= sampleRate / 30 && (sounding || this.sounding)) {
      this.age = 0
      this.levels.set(new Float32Array(this.dsp.memory.buffer, this.dsp.desk_meters(), meterCount))
      this.port.postMessage(["meters", this.levels])
    }
    if (sounding === this.sounding) return
    this.sounding = sounding
    this.port.postMessage(["sounding", sounding])
  }
}
registerProcessor("composer-desk", DeskProcessor)
