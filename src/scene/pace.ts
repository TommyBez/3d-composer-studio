// How many pixels a frame can have for the music to move smoothly on this
// computer. Nobody can tell beforehand, so it is found from the time between the
// frames: fewer pixels as soon as some of them are late, and a few more when all
// have been on time for long enough.
const fewest = 230_000
// One frame in ten is missing, at 60 a second.
const late = 18.3
const span = 400
const step = 1.25

export class Pace {
  budget: number
  private most: number
  // The frames after a change, or after a pause, tell nothing.
  private skip = 12
  private time = 0
  private frames = 0
  // For how long everything has gone well, and how long it takes to try more.
  private good = 0
  private patience = 3000
  private raised = false
  private doubt = false
  // What there was before the last cut, until it is known whether it helped.
  private before?: { average: number; budget: number }
  private wait = 0
  private pause = 20_000

  constructor(start: number, most: number) {
    this.budget = start
    this.most = most
  }

  // Takes the milliseconds since the last frame and its pixels. Says whether
  // from now on there is another budget.
  frame(delta: number, pixels: number) {
    if (delta > 1000) this.skip = 6
    if (this.skip) {
      this.skip--
      this.time = this.frames = 0
      return false
    }
    this.time += delta
    this.frames++
    if (this.time < span) return false
    const { time, before, budget } = this
    const average = time / this.frames
    this.time = this.frames = 0
    this.wait -= time
    if (average < late) {
      this.before = undefined
      this.doubt = false
      this.good += time
      if (this.good > 1500) this.raised = false
      if (this.good < this.patience || pixels < budget * 0.95 || budget >= this.most) return false
      this.raised = true
      return this.change(Math.min(this.most, budget * step))
    }
    if (this.raised) {
      // The last step up was too much. Next time it will take longer.
      this.raised = false
      this.patience = Math.min(600_000, this.patience * 2)
      return this.change(budget / step)
    }
    // Once can happen to anybody: a window that opens, a song that is loaded.
    this.doubt = !this.doubt
    if (this.doubt || this.wait > 0) return false
    if (before && average > before.average * 0.94) {
      // With fewer pixels it is as slow as before, so it is something else: a
      // slow screen, or a busy processor. Better to see well.
      this.before = undefined
      this.wait = this.pause
      this.pause *= 3
      return this.change(before.budget)
    }
    if (pixels <= fewest) return false
    this.before = { average, budget: pixels }
    return this.change(Math.max(fewest, pixels * Math.max(0.5, Math.min(0.85, 15 / average))))
  }

  private change(budget: number) {
    this.budget = budget
    this.good = 0
    this.skip = 6
    return true
  }
}
