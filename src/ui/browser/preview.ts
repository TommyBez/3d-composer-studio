import { auditionNotes } from "../../music/score.ts"
import type { Note, TrackId } from "../../music/session.ts"
import type { Studio } from "../../studio.ts"
import { withSound, type Choice } from "./sounds.ts"

// Lets one hear a sound before it is chosen: a phrase of its part while the
// song is stopped, the whole song with that sound in it while it plays. The
// song itself does not change, only what the speakers get.
export class Preview {
  private timer = 0
  private tried?: [choice: Choice, replace?: TrackId]
  private studio: Studio

  constructor(studio: Studio) {
    this.studio = studio
  }
  hear(choice: Choice, replace?: TrackId) {
    window.clearTimeout(this.timer)
    this.tried = [choice, replace]
    const { engine, project, song, playing } = this.studio
    const next = withSound(song, choice, replace)
    if (playing) return engine.setProject({ ...project, song: next })
    this.restore()
    const id = replace ?? choice.role
    // A part that somebody has emptied would be silent.
    const phrase = auditionNotes(next, id, 0)
    void engine.audition(
      id,
      phrase.length ? undefined : { at: 0, length: 2, pitch: 60, velocity: 0.8 },
      choice.sound,
    )
  }
  // While a key is held down, only the sound where it stops is heard.
  hearSoon(choice: Choice, replace?: TrackId) {
    window.clearTimeout(this.timer)
    this.timer = window.setTimeout(() => this.hear(choice, replace), 110)
  }
  // The song has started, or has changed underneath: the sound goes in again.
  again() {
    if (this.tried) this.hear(...this.tried)
  }
  // From now on it is part of the song.
  taken() {
    window.clearTimeout(this.timer)
    this.tried = undefined
  }
  // One note, at the pitch of the key that is pressed.
  strike({ sound, role }: Choice, pitch: number, replace?: TrackId) {
    window.clearTimeout(this.timer)
    const { engine, song } = this.studio
    const id = replace ?? role
    const note: Note = { at: 0, length: 1.5, pitch: pitch - song.tracks[id].octave * 12, velocity: 0.8 }
    void engine.audition(id, note, sound)
  }
  // The speakers get the song as it is again.
  restore() {
    const { engine, project, song } = this.studio
    if (engine.song !== song) engine.setProject(project)
  }
  stop() {
    window.clearTimeout(this.timer)
    this.studio.engine.stopAudition()
    this.restore()
  }
}
