// How loud the notes of every sound on every part reach the compressor of the
// channel: the level for which its knob does not change the loudness. To run
// again when the synthesizers change. It takes some minutes, and writes
// src/audio/levels.ts.
import { writeFileSync } from "node:fs"
import { squeeze } from "../src/audio/desk.ts"
import { pitched } from "../src/audio/timbres.ts"
import { catalog, type SynthSound } from "../src/music/catalog.ts"
import { session, setTrack, type PlayedRole, type Song } from "../src/music/session.ts"
import { onChannel } from "../tests/audio-thread.ts"

function levelOf(song: Song, role: PlayedRole) {
  const dry = onChannel(song, role, { ratio: 1, makeup: 0 }).loudness
  let level = dry + 3
  // Louder than before: the notes are softer than that.
  for (let i = 0; i < 4; i++) level -= 2 * (onChannel(song, role, squeeze(0.5, level, role)).loudness - dry)
  return level
}

// On average the parts of these two are as loud as those of all the styles.
const styles = ["Neo soul", "Synth-pop"]
const lines = Object.entries(catalog).map(([name, { family }]) => {
  const instrument = name as SynthSound
  const parts = family === "Drum kits" ? ["drums"] : family === "Percussion" ? ["percussion"] : pitched
  const levels = (parts as PlayedRole[]).map((role) => {
    const song = setTrack(session(), role, { instrument, enabled: true, solo: true })
    const found = styles.map((style) => levelOf({ ...song, style }, role))
    return Number((found.reduce((a, b) => a + b) / styles.length).toFixed(1))
  })
  console.log(instrument, ...levels)
  return `  ${instrument}: [${levels.join(", ")}],\n`
})
writeFileSync(
  new URL("../src/audio/levels.ts", import.meta.url),
  `import type { SynthSound } from "../music/catalog.ts"

// How loud the notes of every sound reach the compressor of its channel, in dB:
// as harmony, bass, piano, arpeggio and lead. Percussion and drums have only
// one part to play. Written by scripts/measure-levels.ts.
export const levels: Record<SynthSound, readonly number[]> = {
${lines.join("")}}
`,
)
