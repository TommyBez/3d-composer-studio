// How loud every sound is on every part, and how loud its notes reach the
// compressor of the channel: the level for which the knob does not change the
// loudness. To run again when the synthesizers change. It takes some minutes, and
// writes src/audio/levels.ts.
import { writeFileSync } from "node:fs"
import { squeeze } from "../src/audio/desk.ts"
import { pitched } from "../src/audio/timbres.ts"
import { catalog, type SynthSound } from "../src/music/catalog.ts"
import { session, setTrack, type PlayedRole, type Song } from "../src/music/session.ts"
import { onChannel } from "../tests/audio-thread.ts"

function measure(song: Song, role: PlayedRole) {
  const dry = onChannel(song, role, { ratio: 1, makeup: 0 }).loudness
  let level = dry + 3
  // Louder than before: the notes are softer than that.
  for (let i = 0; i < 4; i++) level -= 2 * (onChannel(song, role, squeeze(0.5, level, role)).loudness - dry)
  return { level, dry }
}

// On average the parts of these two are as loud as those of all the styles.
const styles = ["Neo soul", "Synth-pop"]
const mean = (numbers: number[]) => Number((numbers.reduce((a, b) => a + b) / numbers.length).toFixed(1))
const levels: string[] = []
const loudness: string[] = []
for (const [name, { family }] of Object.entries(catalog)) {
  const instrument = name as SynthSound
  const parts = family === "Drum kits" ? ["drums"] : family === "Percussion" ? ["percussion"] : pitched
  const found = (parts as PlayedRole[]).map((role) => {
    const song = setTrack(session(), role, { instrument, enabled: true, solo: true })
    return styles.map((style) => measure({ ...song, style }, role))
  })
  levels.push(`  ${name}: [${found.map((all) => mean(all.map((one) => one.level))).join(", ")}],\n`)
  loudness.push(`  ${name}: [${found.map((all) => mean(all.map((one) => one.dry))).join(", ")}],\n`)
  console.log(levels.at(-1)!.trim())
}
writeFileSync(
  new URL("../src/audio/levels.ts", import.meta.url),
  `import type { SynthSound } from "../music/catalog.ts"

// Written by scripts/measure-levels.ts. The numbers of a sound are for harmony,
// bass, piano, arpeggio and lead: percussion and drums have only one part.

// How loud its notes reach the compressor of the channel, in dB.
export const levels: Record<SynthSound, readonly number[]> = {
${levels.join("")}}

// How loud the whole part leaves a channel at full gain, in LUFS.
export const loudness: Record<SynthSound, readonly number[]> = {
${loudness.join("")}}
`,
)
