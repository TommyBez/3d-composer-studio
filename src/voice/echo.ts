// The studio removes its own sound from the microphone. The browser could do
// it, but its echo canceller is made for calls: on many systems it moves the
// whole output to a narrow, muffled call mode for as long as the microphone is
// open. Here the exact signal sent to the speakers is known, so only its path
// through the room has to be learnt. Nothing touches what is being heard.
//
// Two filters learn it. `trial` always follows what it hears, so it is never
// stuck, but it may be wrong. `used` makes the sound and begins with removing
// nothing: it copies `trial` only when that has left less sound for a moment,
// and is emptied when it adds some. So on headphones, where there is
// nothing to remove, a voice comes out exactly as it went in.

const bands = 32
// Seconds of the path from the speakers to the microphone that are removed,
// and how late it may begin: the latency of both devices. It is long over
// Bluetooth, about two seconds on a television, and what the browser declares
// may be missing or wrong. So it is always measured.
const pathLength = 0.25
const longestLatency = 2.5
// Seconds of sound corrected when the path is found.
const corrected = 1.5
// The least part of its error that `trial` corrects at every block.
const eagerness = 0.3
// How much a block of an unknown path may amount to.
const unknown = 0.005

type Spectrum = { re: Float64Array; im: Float64Array }
const total = (x: Float64Array) => x.reduce((a, b) => a + b, 0)
const spectrum = (bins: number): Spectrum => ({ re: new Float64Array(bins), im: new Float64Array(bins) })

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

// What was played in one block, with the power of both channels together
// averaged as slowly as the arrival below, and for how many blocks something
// had been playing.
type Played = { ears: Spectrum[]; power: Float64Array; age: number }
// What is known of one block of the path, and how uncertain it still is.
type Partition = { path: Spectrum; doubt: Float64Array }

// A partitioned Kalman filter in the frequency domain (Enzner and Vary). Its
// step follows how much of the error is explained by the loudspeakers, so a
// voice over the music does not disturb what it has learnt.
class Path {
  // Blocks between the sound played and the first partition.
  delay = 0
  known = false
  partitions: Partition[][]
  readonly echo: Spectrum
  readonly error: Spectrum
  // Power of the music that may still be in the error.
  readonly unsure: Float64Array
  private noise: Float64Array
  // How loud a partition usually is, where it is known.
  private typical: Float64Array
  // The loudest each frequency has been while learning.
  private loudest: Float64Array

  constructor(bins: number, length: number) {
    this.partitions = Array.from({ length }, () =>
      [0, 1].map(() => ({ path: spectrum(bins), doubt: new Float64Array(bins) })),
    )
    this.echo = spectrum(bins)
    this.error = spectrum(bins)
    this.unsure = new Float64Array(bins)
    this.noise = new Float64Array(bins)
    this.typical = new Float64Array(length)
    this.loudest = new Float64Array(bins)
    this.clear()
  }

  clear(delay = 0) {
    this.delay = delay
    this.known = false
    this.typical.fill(unknown)
    this.loudest.fill(0)
    for (const { path, doubt } of this.partitions.flat()) {
      path.re.fill(0)
      path.im.fill(0)
      doubt.fill(unknown)
    }
  }

  copy(from: Path) {
    this.delay = from.delay
    this.known = from.known
    this.unsure.set(from.unsure)
    this.noise.set(from.noise)
    this.typical.set(from.typical)
    this.loudest.set(from.loudest)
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

  // Correct at least the part `least` of the error, however sure the filter is.
  learn(played: Played[], fourier: Fourier, turn: number, least: number, ago: number) {
    const { partitions, error, noise, typical, loudest } = this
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
      if (least) more[k] = Math.min(1, Math.max(0, (2 * least * noise[k] - unsure[k]) / (heard[k] + 1e-9)))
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
      if (this.known && sure > 20) typical[p] += 0.1 * (level / sure + 1e-6 - typical[p])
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

// The microphone without the music. `level` is how loud a voice may be in it
// and `masking` how loud it must be not to be mistaken for what is left.
export type Heard = { samples: Float32Array; level: number; masking: number }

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

  private used: Path
  private trial: Path
  // Average power in each band of the microphone, and of what each path leaves.
  private before = new Float64Array(bands)
  private after = new Float64Array(bands)
  private tried = new Float64Array(bands)
  private better = 0
  private worse = 0
  private lost = 0
  private recent: { mic: Float32Array; heard: Heard }[] = []

  private cross: Spectrum[]
  private own: Float64Array
  private slow: number
  private range: [number, number]
  private nearest = 0
  private misplaced = 0

  private masking = 0
  // Falls from one after the path in use has been replaced.
  private news = 0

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
    }
    this.played = Array.from({ length: blocks(longestLatency) + length + blocks(corrected) + 1 }, () => ({
      ears: [spectrum(bins), spectrum(bins)],
      power: new Float64Array(bins),
      age: 0,
    }))
    this.last = [new Float64Array(block), new Float64Array(block)]
    this.cross = Array.from({ length: blocks(longestLatency) + 1 }, () => spectrum(bins))
    this.own = new Float64Array(bins)
    this.slow = this.keep(0.7)
    this.range = [bin(375), bin(4700)]
  }

  // What an average over some seconds keeps of its past at each block.
  private keep(seconds: number) {
    return Math.exp(-this.block / this.rate / seconds)
  }

  process(mic: Float32Array, left?: Float32Array, right = left): Heard {
    const playing = !!left?.some(Boolean) || !!right?.some(Boolean)
    if (playing) this.ringing = this.played.length + 1
    if (!this.ringing) {
      this.recent = []
      return { samples: mic, level: this.loudness(mic), masking: 0 }
    }
    this.ringing--
    this.listen(playing, left, right)
    return this.cancel(mic)
  }

  private loudness(samples: Float32Array) {
    let sum = 0
    for (const x of samples) sum += x * x
    return Math.sqrt(sum / samples.length)
  }

  private listen(playing: boolean, left?: Float32Array, right?: Float32Array) {
    const { block, fourier, slow } = this
    const { re, im } = fourier
    const [a, b] = this.last
    re.set(a)
    im.set(b)
    for (let i = 0; i < block; i++) {
      a[i] = re[i + block] = left?.[i] ?? 0
      b[i] = im[i + block] = right?.[i] ?? 0
    }
    const next = this.played.pop()!
    const [l, r] = next.ears
    fourier.forward(l, r)
    const past = this.played[0]
    const [from, to] = this.range
    for (let k = from; k < to; k++)
      next.power[k] = slow * past.power[k] + (l.re[k] + r.re[k]) ** 2 + (l.im[k] + r.im[k]) ** 2
    next.age = playing ? past.age + 1 : 0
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
    if (used.known) {
      used.learn(played, fourier, this.turn, 0, 1)
      used.predict(played)
    }
    fourier.inverse(past, used.echo)
    const first = re.slice(block),
      echo = im.slice(block)
    trial.predict(played)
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
    const samples = mic.map((x, i) => x - first[i] - ((echo[i] - first[i]) * (i + 1)) / block)
    const heard: Heard = { samples, level: 0, masking: 0 }
    this.recent.push({ mic, heard })
    if (this.recent.length > (corrected * this.rate) / block) this.recent.shift()
    if (this.compare(sound)) this.revise()
    else this.measure(heard, sound, used.error, used.unsure)
    trial.learn(played, fourier, this.turn, eagerness, 0)
    this.follow(sound)
    return heard
  }

  // Whether the path in use has been replaced.
  private compare(sound: Spectrum) {
    const { used, trial, before, after, tried } = this
    const keep = this.keep(0.25)
    const pairs = [
      [before, sound],
      [after, used.error],
      [tried, trial.error],
    ] as const
    for (const [average, { re, im }] of pairs) {
      for (let b = 0; b < bands; b++) average[b] *= keep
      for (let k = 0; k < re.length; k++) average[this.bandOf[k]] += (1 - keep) * (re[k] ** 2 + im[k] ** 2)
    }
    // How much less sound there is, as an average of all bands. The loudest
    // alone say little: a filter always finds some of the music in a held note,
    // even in that of a voice.
    const gain = (x: Float64Array, y: Float64Array) =>
      x.reduce((all, power, b) => all + Math.log2((power + 1e-3) / (y[b] + 1e-3)), 0) / bands
    const seconds = this.block / this.rate
    const won = gain(after, tried)
    this.news *= this.keep(2)
    const [mic, left, other] = [before, after, tried].map(total)
    // The first time a voice on headphones must not pass for an echo. A solo
    // fills few bands, but there it takes away most of the sound.
    const [bandwise, overall] = used.known ? [0.5, 2] : [1, 4]
    const wins = (won > bandwise && other < left) || (won > 0 && left > overall * other)
    this.better = wins ? this.better + 1 : 0
    this.worse = used.known && gain(before, after) < -0.5 && left > mic ? this.worse + 1 : 0
    this.lost = won < -0.5 && other > left ? this.lost + 1 : 0
    if (this.better * seconds > 0.1) {
      used.copy(trial)
      used.known = true
      this.news = 1
      used.settle(this.fourier)
      after.set(tried)
      this.better = this.worse = 0
      return true
    }
    if (this.worse * seconds > 0.1) {
      used.clear(used.delay)
      used.error.re.set(sound.re)
      used.error.im.set(sound.im)
      trial.copy(used)
      after.set(before)
      tried.set(before)
      this.worse = 0
      return true
    }
    if (this.lost * seconds > 0.5) {
      trial.copy(used)
      tried.set(after)
      this.lost = 0
    }
    return false
  }

  // What was played is still at hand, so the sound of the last moments can be
  // corrected as if the path had been known. It goes back to where the new
  // path begins to be the better one.
  private revise() {
    const { block, bins, fourier, used, recent, played } = this
    const { re, im } = fourier
    const errors: { clean: Float64Array; unsure: Float64Array }[] = []
    let from = recent.length,
      gained = 0,
      most = 0
    for (let i = recent.length - 1; i >= 0; i--) {
      const { mic, heard } = recent[i]
      used.predict(played, recent.length - 1 - i)
      fourier.inverse(used.echo, spectrum(bins))
      const clean = Float64Array.from(mic, (x, j) => x - re[j + block])
      errors[i] = { clean, unsure: used.unsure.slice() }
      for (let j = 0; j < block; j++) gained += heard.samples[j] ** 2 - clean[j] ** 2
      if (gained < most) continue
      most = gained
      from = i
    }
    const error = spectrum(bins),
      sound = spectrum(bins)
    for (let i = from; i < recent.length; i++) {
      const { mic, heard } = recent[i]
      const { samples } = heard
      const { clean, unsure } = errors[i]
      re.fill(0)
      im.fill(0)
      re.set(clean, block)
      im.set(mic, block)
      fourier.forward(error, sound)
      this.measure(heard, sound, error, unsure)
      for (let j = 0; j < block; j++) {
        const x = clean[j]
        samples[j] = i === from ? samples[j] + ((x - samples[j]) * (j + 1)) / block : x
      }
    }
  }

  // Tell a voice from what is left of the music.
  private measure(heard: Heard, sound: Spectrum, error: Spectrum, doubt: Float64Array) {
    const { bins, bandOf, used } = this
    if (!used.known) {
      heard.level = this.loudness(heard.samples)
      heard.masking = 0
      return
    }
    const left = new Float64Array(bands),
      removed = new Float64Array(bands),
      unsure = new Float64Array(bands)
    for (let k = 0; k < bins; k++) {
      const b = bandOf[k]
      left[b] += error.re[k] ** 2 + error.im[k] ** 2
      removed[b] += (sound.re[k] - error.re[k]) ** 2 + (sound.im[k] - error.im[k]) ** 2
      unsure[b] += doubt[k] / 2
    }
    let voice = 0,
      music = 0
    for (let b = 0; b < bands; b++) {
      voice += Math.max(0, left[b] - 4 * unsure[b])
      music += removed[b]
    }
    // From the power of a transform to that of its samples.
    const rms = (power: number) => Math.sqrt(power) / this.block
    // Speakers distort and rooms are longer than the filter, so some of the
    // music always remains, for a moment after it too. More of it does while
    // the path is still being learnt.
    this.masking = Math.max((0.2 + 0.5 * this.news) * rms(music), this.masking * this.keep(0.2))
    heard.level = rms(voice)
    heard.masking = this.masking
  }

  // Try the path where the sound of the speakers arrives, whatever the latency.
  private follow(sound: Spectrum) {
    const { own, slow, trial, used, before, after } = this
    const [from, to] = this.range
    const seconds = this.block / this.rate
    for (let k = from; k < to; k++) own[k] = slow * own[k] + sound.re[k] ** 2 + sound.im[k] ** 2 + 1e-12
    const likeness = this.cross.map((cross, delay) => {
      const { ears, power, age } = this.played[delay]
      const [l, r] = ears
      let shared = 0
      for (let k = from; k < to; k++) {
        const a = l.re[k] + r.re[k],
          b = l.im[k] + r.im[k]
        cross.re[k] = slow * cross.re[k] + sound.re[k] * a + sound.im[k] * b
        cross.im[k] = slow * cross.im[k] + sound.im[k] * a - sound.re[k] * b
        shared += (cross.re[k] ** 2 + cross.im[k] ** 2) / own[k] / (power[k] + 1e-12)
      }
      // Any sound resembles the very first moments of a song.
      return age < 5 ? 0 : shared / (to - from)
    })
    const best = Math.max(...likeness)
    // A loop resembles itself after every bar.
    const nearest = likeness.findIndex((x) => x > 0.8 * best)
    const steady = Math.abs(nearest - this.nearest) <= 1
    this.nearest = nearest
    const outside = nearest < trial.delay || (nearest - trial.delay) * seconds > 0.08
    const works = used.known && 10 * total(after) < total(before)
    this.misplaced = outside && steady && !works && best > 0.12 ? this.misplaced + 1 : 0
    if (this.misplaced * seconds < 0.25) return
    trial.clear(Math.max(0, nearest - 1))
    this.lost = 0
    this.misplaced = 0
  }
}
