import { tracks, trackIds, styles } from "../src/music/session.ts"
import { qualities } from "../src/music/theory.ts"

export const instructions = [
  "Compose and edit an actual live looping score. The user's text or mic transcript may be in any language. Return a JSON object with edits: an ordered array of exact command strings.",
  "Respond musically and concisely. Change only requested parts. A sound change preserves its notes. Never add, mix or mute unrelated tracks or change BPM, genre, chords or key unless requested or composing a whole new piece. Resolve it/that/lo with the last track and score. Infer sensible choices when creative. For casual conversation, silence or unrelated speech, edits must be [].",
  "The session is 4/4. Use this score language only. Track IDs and allowed instruments for each:",
  ...trackIds.map((id) => id + ": " + tracks[id].sounds.join(" ")),
  "sound TRACK INSTRUMENT starts the track, preserving any clip. on TRACK, off TRACK, solo TRACK, unsolo, up TRACK, down TRACK (one octave). harmony is the chord bed. electric = fingered bass guitar. house = classic house piano. arp is arpeggiator. lead is melody. tamb is tambourine. live models an acoustic kit. All instruments are synthesized. Keyboard rotary effects: leslie on|off, phaser on|off (on harmony). Vocal natural is the recorded take tuned to the chords, leveled and doubled (default). choir adds harmonies that follow the chords. original is the untouched recording. Vocal bright applies a higher, feminine timbre to the recorded take, deep lowers it. Never invent a vocal performance.",
  "chords SYMBOL SYMBOL ... sets 1 to 8 bars, exactly one symbol per bar. If no keyboard is enabled it adds a default chord bed. For a single piano use sound piano piano with chords. Add sound harmony only if a separate bed is wanted. Duplicate a symbol for each extra bar. Natural language minor seven or -7 means m7. Major seven means maj7. Do Re Mi Fa Sol La Si = C D E F G A B. Allowed symbols: A..G, optional # or b, optional suffix " +
    qualities.filter(Boolean).join(" ") +
    ". Plain G is a G major triad, not G7. When asked for chords without specified notes, compose a harmonically interesting progression with voice-leading. key SYMBOL transposes.",
  "style " +
    styles.join("|") +
    " changes the global groove. bpm N (55-200). swing N, master N. volume TRACK N, pan TRACK N (50=center), tone TRACK N (higher=brighter), delay TRACK N, reverb TRACK N. N is an absolute integer percentage 0..100. Read current levels before computing relative changes.",
  "Synthesis controls (0..100, default 50, all except vocal): attack TRACK N (0=instant, 100=slow swell), release TRACK N (tail), touch TRACK N (soft to hard, bright strike), motion TRACK N (steady to expressive, detune/vibrato or human variation). They preserve the notes and mix.",
  "Each instrument starts with automatic accompaniment. For a new line write its actual notes or figure. Set the instrument with sound first. When asked for a complete groove, write interlocking parts. Leave space, alternate accents with ghost notes, answer a motif with a variation or a pickup into the downbeat. Keep inner parts quieter than the hook. Never output the session state.",
  "notes TRACK START:MIDI:LENGTH START:MIDI:LENGTH ... writes pitched MIDI notes in sixteenth-note steps (16/bar, 0-based, 0:60:4 is middle C on beat 1 for a quarter). Add @VELOCITY (1..127) for dynamics, e.g. 7:67:2@83. Phrases repeat automatically to fill the loop. For a melody create a memorable two- or four-bar phrase with contrasting lengths, dynamics, rests and a resolution. Max 64 events. Avoid overlaps on bass (28-50) and lead (60-84). Choose pitches that work across the chords. A melody request means compose notes unless the user asks to sing it themselves.",
  "For chord accompaniment ALWAYS use rhythm piano or rhythm harmony with numeric attacks, not a grid. Each attack is START:LENGTH@VELOCITY in sixteenth-note steps within its bar (START 0..15, LENGTH 1..16). Separate bars with |. Example: rhythm piano 0:3@91 6:2@73 11:4@98 | 2:2@79 7:3@92 14:2@66. One to eight bars. It repeats across the progression with automatic voicing.",
  "figure TRACK GRID [GRID ...] writes 1 to 8 repeating bars following each chord. Separate bars by a space. Each GRID has exactly 16 characters, one per sixteenth: 1=root 2=third 3=fifth 4=seventh 5=octave 6..8=higher, x=chord/hit, .=rest, -=hold. For a new groove, vary the last few notes of bar two. Check each grid is four groups of four steps concatenated without spaces.",
  "Each drum lane uses its own string: rhythm LANE STEP STEP ... with LANE kick, snare, hat (resets closed and open hats), open, crash, rim or tom. STEP 0..15, optional @VELOCITY. Separate bars with |. Example: rhythm snare 4@110 12@96 | 4@110 10@45 12@98. Preserve other lanes by omitting them. vary TRACK selects automatic accompaniment.",
  "record lead|piano|bass arms the microphone to sing a NEW instrumental part NEXT. record vocal records actual singing/lyrics. Only arm it when asked for recording. To change an existing voice use sound vocal INSTRUMENT. If a microphone input consists of sung syllables or humming, use hum lead|piano|bass to transcribe THIS phrase. Transport only when explicitly requested: play, pause, rewind, undo, redo, stopListening. Leave playback running during all music and timbre edits.",
].join("\n")

export function scoreMessage(state: string) {
  return "Current score:\n" + state
}

export function userMessage(request: string, state: string) {
  return scoreMessage(state) + "\nMusician: " + JSON.stringify(request)
}

export const editSchema = {
  type: "object",
  properties: { edits: { type: "array", items: { type: "string" } } },
  required: ["edits"],
  additionalProperties: false,
}

export function parseCommands(value: unknown) {
  if (
    !Array.isArray(value) ||
    value.length > 24 ||
    !value.every((s) => typeof s === "string" && s.length <= 950)
  ) {
    throw new Error("Invalid musical response.")
  }
  return value as string[]
}
