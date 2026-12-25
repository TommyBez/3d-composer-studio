import { restBars } from "../music/bars.ts"
import { isWritten } from "../music/edits.ts"
import { barOf, wholePart } from "../music/score.ts"
import { maxNotes } from "../music/notation.ts"
import { songOf, written, type Section } from "../music/section.ts"
import { loopBeats, secondsPerBeat, setTrack, type Note, type TrackId } from "../music/session.ts"
import type { Studio } from "../studio.ts"
import { noteOf, withNotes, type Played } from "./keys.ts"

let takes = 0

// What is played on one track from the start of a recording to its end, and how
// it gets into the song.
export class Take {
  // Written whatever is selected meanwhile.
  readonly id: TrackId
  // A key that was already down is not part of it.
  readonly since = performance.now()
  // Ends as soon as the song can be written again.
  over = false
  // All of it is one step to undo.
  private key = "take-" + ++takes
  // Notes that the song has yet to pass. Written earlier, it would play them
  // once more on top of the hand.
  private waiting: { note: Note; due: number }[] = []
  // The part that has made way for what is being played.
  private former?: { notes?: Note[] }
  private timer?: number
  private studio: Studio
  // Whether to add to the part or to start it over, and the lines of the notes.
  private how: { adding: boolean; grid: number }

  constructor(studio: Studio, id: TrackId, how: Take["how"]) {
    this.studio = studio
    this.id = id
    this.how = how
  }
  // Trying a note during the count-in is not part of the take, but the first one
  // may come a little early.
  static counts = (from: number) => from >= -0.3

  // The track may be removed meanwhile.
  get part() {
    const { tracks } = this.studio.song
    return Object.hasOwn(tracks, this.id) ? tracks[this.id] : undefined
  }
  // The track no longer rests in the bars where somebody plays.
  private change(notes: Note[], bars: number[]) {
    const { studio: s, id, key } = this
    const song = setTrack(s.song, id, { enabled: true, notes })
    s.commit({ ...s.project, song: restBars(song, id, bars, false) }, key)
  }
  // The first key clears the part, and so does the next one after an undo has
  // brought it back.
  begin() {
    const { part, former, studio: s } = this
    if (!part || this.how.adding || (former && former.notes !== part.notes)) return
    this.former = { notes: part.notes }
    this.waiting = []
    const { inside } = s.engine
    if (inside) s.commit({ ...s.project, song: written(s.song, this.id, [], inside) }, this.key)
    else {
      // Bars left out of a shorter progression keep their notes.
      const left = (part.notes ?? []).filter((n) => n.at >= loopBeats(s.song))
      this.change(left, part.rests ?? [])
    }
    // From the next lap on one hears what has been played.
    s.engine.withhold()
  }
  // A key let go at the given time, counted like the lap it was played in.
  add(played: Played, lap: Section, when: number) {
    const { studio: s, id } = this
    if (!this.part) return
    this.begin()
    const { note, over } = noteOf(songOf(s.song, lap), id, played, this.how.grid)
    const left = Math.max(0, over - played.to) * secondsPerBeat(s.song) * 1000
    this.waiting.push({ note: { ...note, at: note.at + lap.from }, due: when + left + 60 })
    this.plan()
  }
  end() {
    this.write(Infinity)
  }
  private plan() {
    window.clearTimeout(this.timer)
    if (!this.waiting.length) return
    const next = Math.min(...this.waiting.map(({ due }) => due))
    this.timer = window.setTimeout(() => this.write(performance.now() + 5), next - performance.now())
  }
  private write(until: number) {
    const { studio: s, part } = this
    // The end of the take writes what is left.
    if (s.locked) return
    const ready = this.waiting.filter(({ due }) => due <= until).map(({ note }) => note)
    this.waiting = this.waiting.filter(({ due }) => due > until)
    this.plan()
    if (!ready.length || !part) return
    // Nobody has heard the automatic part of a track that was off.
    const before = part.notes ?? (isWritten(part) || part.enabled ? wholePart(s.song, this.id) : [])
    const notes = withNotes(before, ready)
    if (notes.length > maxNotes) s.error(`A track can hold up to ${maxNotes} notes.`)
    else
      this.change(
        notes,
        ready.map(({ at }) => barOf(at)),
      )
  }
}
