// The studio removes its own sound from the microphone. The browser could do
// it, but its echo canceller is made for calls: on many systems it moves the
// whole output to a narrow, muffled call mode for as long as the microphone is
// open. Here the exact signal sent to the speakers is known, so only its path
// through the room has to be learnt. Nothing touches what is being heard.
//
// Two filters learn it. `used` is careful: it follows only what the speakers
// explain. `trial` is eager, so it is never stuck but may be wrong, and takes
// the place of `used` when it has left less sound for long enough. What they
// find is only applied once it is proven, and no longer when it adds sound. So
// on headphones, where there is nothing to remove, a voice comes out exactly as
// it went in.

const bands = 32
// Seconds of the path from the speakers to the microphone that are removed,
// and how late it may begin: the latency of both devices. It is long over
// Bluetooth, about two seconds on a television, and what the browser declares
// may be missing or wrong. So it is always measured.
const pathLength = 0.25
const longestLatency = 2.5
// Seconds of sound corrected when the path is found, and samples around the end
// of a block where a step in it is smoothed.
const corrected = 3
const seam = 32
// The least part of its error that `trial` corrects at every block.
const eagerness = 0.3
// How much a block of an unknown path may amount to.
const unknown = 0.005
// Bits by which one explanation of the sound must beat another, added up over
// all bands for some seconds. Little is enough when the sound also resembles
// the music on most frequencies, as an echo does. A voice in unison with the
// melody only does on those of a few notes, and never gathers the other amount.
const enough = 8
const enoughAlone = 60
// Seconds over which two explanations are compared at each moment.
const moment = 0.1
// Sound under this level is no voice, whatever the music. The gate agrees.
const hush = 0.005
// A note never heard before is only learnt while it sounds. So what seemed a
// voice is judged again after this many seconds, before the phrase can end.
const hindsight = 0.5
// The most that can count in favour of the path being applied: a long success
// must not delay the moment it is found wrong.
const most = 10
// Bits lost for each second in which the path being applied adds sound.
const harm = 20
const alikeness = 0.2
// What a path may leave of the music, as a part of it, before the sound tells:
// when it is first applied, when it takes the place of another, and at least.
// Less at first, not to hide what was being said when the music began.
const leftAtFirst = 0.2
const leftByNew = 0.3
const leftAlways = 0.05

type Spectrum = { re: Float64Array; im: Float64Array }
const total = (x: Float64Array) => x.reduce((a, b) => a + b, 0)
const rms = (x: Float32Array) => Math.sqrt(x.reduce((sum, v) => sum + v * v, 0) / x.length)
const spectrum = (bins: number): Spectrum => ({
  re: new Float64Array(bins),
  im: new Float64Array(bins),
})

// Transforms of real signals of `size` samples, two at a time: they share the
// work as the real and the imaginary part of `re` and `im`.
class Fourier {
  readonly size: number
  readonly re: Float64Array
  readonly im: Float64Array
  // For each half length of the butterflies, one after the other.
  private cosines: Float64Array
  private sines: Float64Array
  private reversed: Uint16Array

  constructor(size: number) {
    this.size = size
    this.re = new Float64Array(size)
    this.im = new Float64Array(size)
    this.cosines = new Float64Array(size)
    this.sines = new Float64Array(size)
    for (let half = 1; half < size; half *= 2)
      for (let k = 0; k < half; k++) {
        this.cosines[half + k] = Math.cos((Math.PI * k) / half)
        this.sines[half + k] = -Math.sin((Math.PI * k) / half)
      }
    this.reversed = Uint16Array.from({ length: size }, (_, i) => {
      let r = 0
      for (let bit = 1; bit < size; bit <<= 1) r = (r << 1) | (i & bit ? 1 : 0)
      return r
    })
  }

  forward(a: Spectrum, b?: Spectrum) {
    const { re, im, size } = this
    this.transform(re, im)
    for (let k = 0; k <= size / 2; k++) {
      const m = (size - k) % size
      a.re[k] = (re[k] + re[m]) / 2
      a.im[k] = (im[k] - im[m]) / 2
      if (!b) continue
      b.re[k] = (im[k] + im[m]) / 2
      b.im[k] = (re[m] - re[k]) / 2
    }
  }

  inverse(a: Spectrum, b: Spectrum) {
    const { re, im, size } = this
    for (let k = 0; k <= size / 2; k++) {
      re[k] = (a.re[k] - b.im[k]) / size
      im[k] = (a.im[k] + b.re[k]) / size
      if (!k || k === size / 2) continue
      re[size - k] = (a.re[k] + b.im[k]) / size
      im[size - k] = (b.re[k] - a.im[k]) / size
    }
    // The inverse is the same transform with the two parts swapped.
    this.transform(im, re)
  }

  private transform(re: Float64Array, im: Float64Array) {
    const { size, cosines, sines, reversed } = this
    for (let i = 0; i < size; i++) {
      const j = reversed[i]
      if (j <= i) continue
      const a = re[i],
        b = im[i]
      re[i] = re[j]
      im[i] = im[j]
      re[j] = a
      im[j] = b
    }
    for (let half = 1; half < size; half *= 2) {
      for (let start = 0; start < size; start += half * 2) {
        for (let k = 0; k < half; k++) {
          const c = cosines[half + k],
            s = sines[half + k]
          const i = start + k,
            j = i + half
          const a = re[j] * c - im[j] * s,
            b = re[j] * s + im[j] * c
          re[j] = re[i] - a
          im[j] = im[i] - b
          re[i] += a
          im[i] += b
        }
      }
    }
  }
}

// A block lasts about 21 ms whatever the sample rate, and so do the decisions
// taken on it.
export const blockSize = (rate: number) => 1024 * 2 ** Math.max(0, Math.round(Math.log2(rate / 48000)))

// What was played in one block, and for how many blocks something had been
// playing.
type Played = { ears: Spectrum[]; age: number }
// What is known of one block of the path, and how uncertain it still is.
type Partition = { path: Spectrum; doubt: Float64Array }

// A partitioned Kalman filter in the frequency domain (Enzner and Vary). Its
// step follows how much of the error is explained by the loudspeakers, so a
// voice over the music does not disturb what it has learnt.
class Path {
  // Blocks between the sound played and the first partition.
  delay = 0
  partitions: Partition[][]
  readonly echo: Spectrum
  readonly error: Spectrum
  // Power of the music that may still be in the error.
  readonly unsure: Float64Array
  private noise: Float64Array
  // How loud a partition usually is, where it is known.
  private typical: Float64Array
  // The loudest each frequency has been while learning, and lately.
  private loudest: Float64Array
  private peak: Float64Array

  constructor(bins: number, length: number) {
    this.partitions = Array.from({ length }, () =>
      [0, 1].map(() => ({
        path: spectrum(bins),
        doubt: new Float64Array(bins),
      })),
    )
    this.echo = spectrum(bins)
    this.error = spectrum(bins)
    this.unsure = new Float64Array(bins)
    this.noise = new Float64Array(bins)
    this.typical = new Float64Array(length)
    this.loudest = new Float64Array(bins)
    this.peak = new Float64Array(bins)
    this.clear()
  }

  clear(delay = 0) {
    this.delay = delay
    this.typical.fill(unknown)
    this.loudest.fill(0)
    this.peak.fill(0)
    for (const { path, doubt } of this.partitions.flat()) {
      path.re.fill(0)
      path.im.fill(0)
      doubt.fill(unknown)
    }
  }

  // Follow a sound that arrives at another moment, and keep what is known of
  // the part of its path that stays in reach.
  move(delay: number) {
    const from = this.partitions.map((ears, p) => ({
      ears,
      typical: this.typical[p],
    }))
    const { length } = from
    for (let p = 0; p < length; p++) {
      const old = p + delay - this.delay
      const { ears, typical } = from[((old % length) + length) % length]
      this.partitions[p] = ears
      const kept = old >= 0 && old < length
      this.typical[p] = kept ? typical : unknown
      if (kept) continue
      for (const { path, doubt } of ears) {
        path.re.fill(0)
        path.im.fill(0)
        doubt.fill(unknown)
      }
    }
    this.delay = delay
  }

  // The same path, louder or softer.
  scale(gain: number) {
    this.typical.forEach((_, p) => (this.typical[p] *= gain ** 2))
    for (const { path, doubt } of this.partitions.flat())
      for (let k = 0; k < doubt.length; k++) {
        path.re[k] *= gain
        path.im[k] *= gain
        doubt[k] *= gain ** 2
      }
  }

  copy(from: Path) {
    this.delay = from.delay
    this.unsure.set(from.unsure)
    this.noise.set(from.noise)
    this.typical.set(from.typical)
    this.loudest.set(from.loudest)
    this.peak.set(from.peak)
    this.error.re.set(from.error.re)
    this.error.im.set(from.error.im)
    this.partitions.forEach((ears, p) =>
      ears.forEach(({ path, doubt }, ear) => {
        const other = from.partitions[p][ear]
        path.re.set(other.path.re)
        path.im.set(other.path.im)
        doubt.set(other.doubt)
      }),
    )
  }

  // The echo of what was being played `ago` blocks ago.
  predict(played: Played[], ago = 0) {
    const { echo, unsure } = this
    echo.re.fill(0)
    echo.im.fill(0)
    unsure.fill(0)
    this.partitions.forEach((ears, p) =>
      ears.forEach(({ path, doubt }, ear) => {
        const { re, im } = played[p + this.delay + ago].ears[ear]
        for (let k = 0; k < unsure.length; k++) {
          echo.re[k] += re[k] * path.re[k] - im[k] * path.im[k]
          echo.im[k] += re[k] * path.im[k] + im[k] * path.re[k]
          unsure[k] += doubt[k] * (re[k] ** 2 + im[k] ** 2)
        }
      }),
    )
  }

  // Learn from the error on what was played `ago` blocks ago. Correct at least
  // the part `least` of it, however sure the filter is.
  learn(played: Played[], fourier: Fourier, turn: number, least = 0, ago = 0) {
    const { partitions, error, noise, typical, loudest, peak } = this
    const delay = this.delay + ago
    const bins = noise.length
    // What is known of a frequency that was never this loud leaked from the
    // notes next to it, so it says little of the new one.
    const [l, r] = played[delay].ears
    const fresh = new Float64Array(bins)
    for (let k = 0; k < bins; k++) {
      const power = l.re[k] ** 2 + l.im[k] ** 2 + r.re[k] ** 2 + r.im[k] ** 2
      if (power <= loudest[k]) continue
      fresh[k] = 1 - loudest[k] / power
      loudest[k] = power
    }
    const heard = new Float64Array(bins),
      unsure = new Float64Array(bins)
    partitions.forEach((ears, p) =>
      ears.forEach(({ doubt }, ear) => {
        const x = played[p + delay].ears[ear]
        for (let k = 0; k < bins; k++) {
          const power = x.re[k] ** 2 + x.im[k] ** 2
          doubt[k] += fresh[k] * Math.max(0, typical[p] - doubt[k])
          unsure[k] += doubt[k] * power
          heard[k] += power
        }
      }),
    )
    const more = new Float64Array(bins),
      scale = new Float64Array(bins)
    for (let k = 0; k < bins; k++) {
      noise[k] += 0.2 * (error.re[k] ** 2 + error.im[k] ** 2 - noise[k])
      // The error left while a note fades is hardly about that note.
      peak[k] = Math.max(heard[k], peak[k] * 0.98)
      if (least) more[k] = Math.min(1, Math.max(0, (2 * least * noise[k] - unsure[k]) / (peak[k] + 1e-9)))
      // Half of a block is padding, so half of its power is explained.
      scale[k] = 1 / ((unsure[k] + more[k] * heard[k]) / 2 + noise[k] + 1e-9)
    }
    partitions.forEach((ears, p) => {
      ears.forEach(({ path, doubt }, ear) => {
        const x = played[p + delay].ears[ear]
        for (let k = 0; k < bins; k++) {
          const d = doubt[k] + more[k]
          const step = d * scale[k]
          path.re[k] += step * (x.re[k] * error.re[k] + x.im[k] * error.im[k])
          path.im[k] += step * (x.re[k] * error.im[k] - x.im[k] * error.re[k])
          doubt[k] = d * (1 - (step * (x.re[k] ** 2 + x.im[k] ** 2)) / 2)
          // Rooms change a little all the time.
          doubt[k] += 0.0005 * (typical[p] - doubt[k])
        }
      })
      // For a filter that is not heard, taking turns saves most of the work.
      if (least && p % 3 !== turn % 3) return
      let level = 0,
        sure = 0
      for (const { path, doubt } of ears)
        for (let k = 4; k < bins / 2; k++) {
          const weight = Math.max(0, 1 - doubt[k] / typical[p]) ** 2
          level += weight * (path.re[k] ** 2 + path.im[k] ** 2)
          sure += weight
        }
      if (sure > 20) typical[p] += 0.1 * (level / sure + 1e-6 - typical[p])
      this.shorten(ears, fourier)
    })
  }

  // A path is no longer than its partition.
  private shorten([a, b]: Partition[], fourier: Fourier) {
    fourier.inverse(a.path, b.path)
    fourier.re.fill(0, a.doubt.length - 1)
    fourier.im.fill(0, a.doubt.length - 1)
    fourier.forward(a.path, b.path)
  }
  settle(fourier: Fourier) {
    for (const ears of this.partitions) this.shorten(ears, fourier)
  }
}

// How much a sound resembles what was played, for each delay between the two,
// from 0 to 1: how steady the relation between them has been over some seconds.
class Likeness {
  private cross: Spectrum[]
  private power: Float64Array[]
  private own: Float64Array
  private from: number
  private keep: number
  private age = 0

  constructor(delays: number, [from, to]: [number, number], keep: number) {
    this.cross = Array.from({ length: delays }, () => spectrum(to - from))
    this.power = this.cross.map(() => new Float64Array(to - from))
    this.own = new Float64Array(to - from)
    this.from = from
    this.keep = keep
  }

  forget() {
    this.age = 0
    this.own.fill(0)
    for (const { re, im } of this.cross) {
      re.fill(0)
      im.fill(0)
    }
    for (const power of this.power) power.fill(0)
  }

  measure(sound: Spectrum, played: Played[], first = 0) {
    const { cross, power, own, from, keep } = this
    const bins = own.length
    this.age++
    for (let k = 0; k < bins; k++)
      own[k] = keep * own[k] + sound.re[from + k] ** 2 + sound.im[from + k] ** 2 + 1e-12
    return cross.map(({ re, im }, delay) => {
      const {
        ears: [l, r],
        age,
      } = played[first + delay]
      const music = power[delay]
      let shared = 0
      for (let k = 0; k < bins; k++) {
        const a = l.re[from + k] + r.re[from + k],
          b = l.im[from + k] + r.im[from + k],
          x = sound.re[from + k],
          y = sound.im[from + k]
        re[k] = keep * re[k] + x * a + y * b
        im[k] = keep * im[k] + y * a - x * b
        music[k] = keep * music[k] + a * a + b * b
        shared += (re[k] ** 2 + im[k] ** 2) / own[k] / (music[k] + 1e-12)
      }
      // Any two sounds resemble each other in their very first moments.
      return Math.min(age, this.age) < 5 ? 0 : shared / bins
    })
  }
}

// The microphone without the music. `level` is how loud a voice may be in it
// and `masking` how loud it must be not to be mistaken for what is left.
// `corrected` tells that the sound of this block and of some before it, already
// returned, has just changed.
export type Heard = {
  samples: Float32Array
  level: number
  masking: number
  corrected?: boolean
}

export class EchoCanceller {
  private rate: number
  private block: number
  private bins: number
  private fourier: Fourier
  private bandOf: Uint8Array

  private played: Played[]
  private last: Float64Array[]
  // Blocks for which something played may still be coming back.
  private ringing = 0
  private turn = 0
  // Whether nothing has arrived yet, and the blocks still to come that hold the
  // echo of music played before the microphone was open. Nobody knows it, so it
  // would pass for a voice.
  private opening = true
  private unknowable = 0

  private used: Path
  private trial: Path
  // Whether `used` is applied.
  private audible = false
  // Average power in each band of the microphone, and of what each path leaves.
  private before = new Float64Array(bands)
  private after = new Float64Array(bands)
  private tried = new Float64Array(bands)
  // How much better than nothing each path is, and `trial` than `used`.
  private proof = 0
  private trialProof = 0
  private advantage = 0
  // The same advantage, only while no voice is heard. A path that takes a voice
  // away gains nothing then, so little of it is enough. And for how many seconds
  // no voice has been heard.
  private quiet = 0
  private calm = 0
  private recent: { mic: Float32Array; heard: Heard }[] = []

  // How the microphone resembles the music at every delay, and what is heard
  // does around the path in use.
  private arriving: Likeness
  private leaking: Likeness
  private resembles = false
  private nearest = 0
  private misplaced = 0

  // The microphone against the echo expected in it.
  private volume = { mic: 0, echo: 0, both: 0, blocks: 0 }
  private masking = 0
  // Power left and removed lately, and the least part ever left by this path.
  private lately = { left: 0, removed: 0 }
  private leaves = leftAtFirst

  constructor(rate: number, room?: EchoCanceller) {
    const block = blockSize(rate)
    const size = block * 2
    const bins = block + 1
    const blocks = (seconds: number) => Math.ceil((seconds * rate) / block)
    const bin = (hz: number) => Math.round((hz * size) / rate)
    this.rate = rate
    this.block = block
    this.bins = bins
    this.fourier = new Fourier(size)
    this.bandOf = Uint8Array.from({ length: bins }, (_, k) =>
      Math.min(bands - 1, Math.floor((bands * Math.log2(1 + k / 6)) / Math.log2(1 + block / 6))),
    )
    const length = blocks(pathLength)
    this.used = new Path(bins, length)
    this.trial = new Path(bins, length)
    if (room) {
      this.used.copy(room.used)
      this.trial.copy(room.used)
      this.audible = room.audible
    }
    const latest = blocks(longestLatency)
    this.played = Array.from({ length: latest + length + blocks(corrected) + 1 }, () => ({
      ears: [spectrum(bins), spectrum(bins)],
      age: 0,
    }))
    this.last = [new Float64Array(block), new Float64Array(block)]
    const range: [number, number] = [bin(375), bin(4700)]
    this.arriving = new Likeness(latest + 1, range, this.keep(2))
    this.leaking = new Likeness(4, range, this.keep(0.7))
  }

  // What an average over some seconds keeps of its past at each block.
  private keep(seconds: number) {
    return Math.exp(-this.block / this.rate / seconds)
  }

  process(mic: Float32Array, left?: Float32Array, right = left): Heard {
    const playing = !!left?.some(Boolean) || !!right?.some(Boolean)
    if (this.opening && playing && this.audible)
      this.unknowable = this.used.delay + this.used.partitions.length
    this.opening = false
    if (playing) this.ringing = this.played.length + 1
    if (!this.ringing) {
      this.recent = []
      return { samples: mic, level: rms(mic), masking: 0 }
    }
    this.ringing--
    this.listen(playing, left, right)
    return this.cancel(mic)
  }

  private listen(playing: boolean, left?: Float32Array, right?: Float32Array) {
    const { block, fourier } = this
    const { re, im } = fourier
    const [a, b] = this.last
    re.set(a)
    im.set(b)
    for (let i = 0; i < block; i++) {
      a[i] = re[i + block] = left?.[i] ?? 0
      b[i] = im[i + block] = right?.[i] ?? 0
    }
    const next = this.played.pop()!
    fourier.forward(next.ears[0], next.ears[1])
    next.age = playing ? this.played[0].age + 1 : 0
    this.played.unshift(next)
  }

  private cancel(mic: Float32Array): Heard {
    const { block, bins, fourier, used, trial, played } = this
    const { re, im } = fourier
    // Every block begins with the path the last one ended with, and fades to
    // what has been learnt since. A step in the path would be heard as a click.
    this.turn++
    used.predict(played)
    const past = { re: used.echo.re.slice(), im: used.echo.im.slice() }
    used.learn(played, fourier, this.turn, 0, 1)
    used.predict(played)
    trial.predict(played)
    fourier.inverse(past, used.echo)
    const first = re.slice(block),
      echo = im.slice(block)
    fourier.inverse(trial.echo, spectrum(bins))
    const other = re.slice(block)
    re.fill(0)
    im.fill(0)
    for (let i = 0; i < block; i++) {
      re[i + block] = mic[i] - echo[i]
      im[i + block] = mic[i] - other[i]
    }
    fourier.forward(used.error, trial.error)
    const sound = spectrum(bins)
    re.fill(0)
    im.fill(0)
    re.set(mic, block)
    fourier.forward(sound)

    const samples = this.audible
      ? mic.map((x, i) => x - first[i] - ((echo[i] - first[i]) * (i + 1)) / block)
      : mic.slice()
    const heard: Heard = { samples, level: 0, masking: 0 }
    this.recent.push({ mic, heard })
    if (this.recent.length > (corrected * this.rate) / block) this.recent.shift()
    if (this.turned(mic, echo) || this.compare(sound)) {
      heard.corrected = true
      this.leaking.forget()
      this.revise()
    } else this.measure(heard, sound, used.error, used.unsure)
    this.reconsider(heard, sound)
    trial.learn(played, fourier, this.turn, eagerness)
    this.follow(sound)
    return heard
  }

  // Someone turned the volume: the microphone hears what was expected, only
  // louder or softer. Notes not played since would be wrong for a long time.
  private turned(mic: Float32Array, echo: Float64Array) {
    if (!this.audible) return false
    const { volume, used, trial } = this
    const keep = this.keep(0.1)
    let a = 0,
      b = 0,
      ab = 0
    for (let i = 0; i < mic.length; i++) {
      a += mic[i] ** 2
      b += echo[i] ** 2
      ab += mic[i] * echo[i]
    }
    volume.mic = keep * volume.mic + a
    volume.echo = keep * volume.echo + b
    volume.both = keep * volume.both + ab
    const gain = volume.both / (volume.echo + 1e-9)
    const same = gain > 0 && volume.both ** 2 > 0.8 * volume.mic * volume.echo
    volume.blocks = same && Math.abs(Math.log2(gain)) > 0.4 ? volume.blocks + 1 : 0
    if ((volume.blocks * this.block) / this.rate < 0.1) return false
    this.volume = { mic: 0, echo: 0, both: 0, blocks: 0 }
    used.scale(gain)
    trial.copy(used)
    for (const average of [this.before, this.after, this.tried]) average.fill(0)
    this.proof = most
    this.advantage = this.quiet = 0
    return true
  }

  // Decide which path to use, and whether to apply it. Tells whether the sound
  // of the last moments has to be corrected.
  private compare(sound: Spectrum) {
    const { used, trial, before, after, tried } = this
    const keep = this.keep(moment)
    const pairs = [
      [before, sound],
      [after, used.error],
      [tried, trial.error],
    ] as const
    for (const [average, { re, im }] of pairs) {
      for (let b = 0; b < bands; b++) average[b] *= keep
      for (let k = 0; k < re.length; k++) average[this.bandOf[k]] += (1 - keep) * (re[k] ** 2 + im[k] ** 2)
    }
    // No band says much alone, however large the difference.
    const seconds = this.block / this.rate
    const bits = (x: Float64Array, y: Float64Array) =>
      seconds *
      x.reduce(
        (sum, power, b) => sum + Math.max(-2, Math.min(2, Math.log2((power + 1e-3) / (y[b] + 1e-3)))),
        0,
      )
    const leak = this.keep(3)
    this.proof = leak * this.proof + bits(before, after)
    this.trialProof = leak * this.trialProof + bits(before, tried)
    const gain = bits(after, tried)
    this.advantage = leak * this.advantage + gain
    this.quiet = leak * this.quiet + (this.calm > moment ? gain : 0)
    if (this.audible) this.proof = Math.min(most, this.proof)

    const [mic, left, other] = [before, after, tried].map(total)
    // It clearly adds sound, and not because the volume was just turned down.
    const { volume } = this
    const alike = volume.both ** 2 > 0.5 * volume.mic * volume.echo
    if (this.audible && left > 1.12 * mic && !alike) this.proof -= harm * seconds
    const needed = this.resembles ? enough : enoughAlone
    if ((this.advantage > needed || this.quiet > enough) && other < left) {
      used.copy(trial)
      used.settle(this.fourier)
      after.set(tried)
      this.proof = this.trialProof
      this.advantage = this.quiet = 0
      if (this.audible) {
        this.expect(leftByNew)
        return true
      }
    } else if (this.advantage < -6 && left < other) {
      // It still looks where the music arrives, or it would never get there.
      const { delay } = trial
      trial.copy(used)
      if (delay !== used.delay) trial.move(delay)
      tried.set(after)
      this.trialProof = this.proof
      this.advantage = this.quiet = 0
    }
    if (!this.audible && this.proof > needed && total(after) < mic) {
      return (this.audible = true)
    }
    if (this.proof > -4 || left < mic) return false
    // It is wrong everywhere, also where nothing has been played since.
    const { audible } = this
    this.audible = false
    this.expect(leftAtFirst)
    used.clear(used.delay)
    used.error.re.set(sound.re)
    used.error.im.set(sound.im)
    trial.copy(used)
    after.set(before)
    tried.set(before)
    this.proof = this.trialProof = this.advantage = this.quiet = 0
    if (audible) this.arriving.forget()
    return audible
  }

  // What was played is still at hand, so the sound of the last moments can be
  // corrected as if the path had been known. It goes back to where the new
  // path begins to be the better one, and always covers the last block, whose
  // end is where the next one begins.
  private revise() {
    const { block, bins, fourier, used, recent, played } = this
    const { re, im } = fourier
    const errors: { clean: Float64Array; unsure: Float64Array }[] = []
    let from = recent.length - 1,
      gained = 0,
      best = 0
    for (let i = recent.length - 1; i >= 0; i--) {
      const { mic, heard } = recent[i]
      if (this.audible) {
        used.predict(played, recent.length - 1 - i)
        fourier.inverse(used.echo, spectrum(bins))
      }
      const clean = Float64Array.from(mic, (x, j) => (this.audible ? x - re[j + block] : x))
      errors[i] = { clean, unsure: used.unsure.slice() }
      for (let j = 0; j < block; j++) gained += heard.samples[j] ** 2 - clean[j] ** 2
      if (gained < best) continue
      best = gained
      from = i
    }
    if (this.audible)
      for (let i = from + 1; i < recent.length; i++) this.join(errors[i - 1].clean, errors[i].clean)
    const error = spectrum(bins),
      sound = spectrum(bins)
    for (let i = from; i < recent.length; i++) {
      const { mic, heard } = recent[i]
      const { samples } = heard
      const { clean, unsure } = errors[i]
      for (let j = 0; j < block; j++) {
        const part = i === from ? (j + 1) / block : 1
        samples[j] += (clean[j] - samples[j]) * part
      }
      re.fill(0)
      im.fill(0)
      re.set(clean, block)
      im.set(mic, block)
      fourier.forward(error, sound)
      this.measure(heard, sound, error, unsure)
    }
    // The next block learns from the error of the last.
    used.error.re.set(error.re)
    used.error.im.set(error.im)
  }

  // The path has learnt from one block at a time, so its very first moments may
  // hold a step between two of them, heard as a click. It is one when the sound
  // bends there more than anywhere around.
  private join(a: Float64Array, b: Float64Array) {
    const x = [...a.subarray(-seam), ...b.subarray(0, seam)]
    const bends = x.slice(2).map((v, i) => x[i] - 2 * x[i + 1] + v)
    const [rise, fall] = bends.splice(seam - 2, 2)
    const step = (rise - fall) / 2
    if (Math.abs(step) < Math.max(...bends.map(Math.abs))) return
    for (let i = 0; i < seam; i++) {
      const part = (step / 2) * (1 - (i + 0.5) / seam)
      a[a.length - 1 - i] += part
      b[i] -= part
    }
  }

  private expect(leaves: number) {
    this.leaves = leaves
    this.lately = { left: 0, removed: 0 }
  }

  // The powers left and removed by a path, and what in the former may be a
  // voice when `doubt` is the power that it could not have removed.
  private weigh(sound: Spectrum, error: Spectrum, doubt?: Float64Array) {
    const left = new Float64Array(bands),
      removed = new Float64Array(bands),
      unsure = new Float64Array(bands)
    for (let k = 0; k < this.bins; k++) {
      const b = this.bandOf[k]
      left[b] += error.re[k] ** 2 + error.im[k] ** 2
      removed[b] += (sound.re[k] - error.re[k]) ** 2 + (sound.im[k] - error.im[k]) ** 2
      if (doubt) unsure[b] += doubt[k]
    }
    // Speakers distort and rooms are longer than the filter, so some of the
    // music always remains, in the bands where it was and for a moment after.
    // More of it does where the path is not yet known.
    const voice = left.reduce((sum, x, b) => sum + Math.max(0, x - 0.25 * removed[b] - 2 * unsure[b]), 0)
    return { left: total(left), removed: total(removed), level: this.level(voice) }
  }

  // From the power of a transform to the level of its samples.
  private level(power: number) {
    return Math.sqrt(power) / this.block
  }

  // Tell a voice from what is left of the music.
  private measure(heard: Heard, sound: Spectrum, error: Spectrum, doubt: Float64Array) {
    if (!this.audible) {
      heard.level = rms(heard.samples)
      heard.masking = 0
      this.calm = 0
      return
    }
    const { left, removed, level } = this.weigh(sound, error, doubt)
    this.masking = Math.max(this.leaves * this.level(removed), this.masking * this.keep(0.2))
    // A voice can only make it look like more than it is, so it never grows.
    const { lately } = this
    const keep = this.keep(0.3)
    lately.left = keep * lately.left + left
    lately.removed = keep * lately.removed + removed
    this.leaves = Math.max(
      leftAlways,
      Math.min(this.leaves, Math.sqrt(lately.left / (lately.removed + 1e-9))),
    )
    heard.level = this.unknowable-- > 0 ? 0 : level
    heard.masking = this.masking
    this.calm = level > Math.max(hush, this.masking) ? 0 : this.calm + this.block / this.rate
  }

  // Two more chances to recognise the notes that `used` did not know yet: from
  // `trial`, which learns them sooner, and from `used` itself some time later.
  // The voice is the same for all of them, so the lowest level is the best.
  private reconsider(heard: Heard, sound: Spectrum) {
    if (!this.audible) return
    const { block, bins, fourier, used, trial, recent, played } = this
    const { re, im } = fourier
    heard.level = Math.min(heard.level, this.weigh(sound, trial.error).level)
    const ago = Math.round((hindsight * this.rate) / block)
    const past = recent[recent.length - 1 - ago]
    if (!past || past.heard.level < Math.max(hush, past.heard.masking) / 2) return
    used.predict(played, ago)
    fourier.inverse(used.echo, spectrum(bins))
    const clean = past.mic.map((x, i) => x - re[i + block])
    const before = spectrum(bins),
      error = spectrum(bins)
    re.fill(0)
    im.fill(0)
    re.set(clean, block)
    im.set(past.mic, block)
    fourier.forward(error, before)
    const { level } = this.weigh(before, error, used.unsure)
    // A path that has just learnt may explain a little of anything.
    if (level < past.heard.level / 2) past.heard.level = level
  }

  // Keep the trial where the sound of the speakers arrives, whatever the latency.
  private follow(sound: Spectrum) {
    const { trial, used, played } = this
    const seconds = this.block / this.rate
    const arriving = this.arriving.measure(sound, played)
    const leaking = this.leaking.measure(this.audible ? used.error : sound, played, used.delay)
    const best = Math.max(...arriving)
    this.resembles = Math.max(...leaking) > alikeness
    // A loop resembles itself after every bar.
    const nearest = arriving.findIndex((x) => x > 0.8 * best)
    const steady = Math.abs(nearest - this.nearest) <= 1
    this.nearest = nearest
    const outside = nearest < trial.delay || (nearest - trial.delay) * seconds > 0.08
    // The clearer it is, the sooner it is believed.
    this.misplaced = outside && steady ? this.misplaced + Math.min(best, 0.12) * seconds : 0
    if (this.misplaced < 0.03) return
    this.misplaced = 0
    trial.move(Math.max(0, nearest - 2))
    if (!this.audible) used.move(trial.delay)
  }
}
