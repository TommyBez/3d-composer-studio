import { isPitched, loopBeats, trackIds, tracks, type Instrument, type Song } from "../music/session.ts"
import { score } from "../music/score.ts"

const program: Partial<Record<Instrument, number>> = {
  piano: 0,
  house: 1,
  rhodes: 4,
  organ: 16,
  synth: 90,
  strings: 48,
  pad: 89,
  analog: 38,
  electric: 33,
  sub: 39,
  flute: 73,
  pluck: 46,
  bell: 10,
  saw: 81,
  square: 80,
}
const ppq = 480
function variable(value: number) {
  const bytes = [value & 127]
  while ((value >>= 7) > 0) bytes.unshift(128 | (value & 127))
  return bytes
}
const bytes = (text: string) => Array.from(new TextEncoder().encode(text))
function chunk(name: string, data: number[]) {
  const length = data.length
  return [...bytes(name), length >>> 24, (length >>> 16) & 255, (length >>> 8) & 255, length & 255, ...data]
}
type Event = { tick: number; bytes: number[] }
function track(events: Event[], name: string, end: number) {
  const label = bytes(name)
  const stream = [0, 255, 3, ...variable(label.length), ...label]
  let last = 0
  for (const event of events.sort((a, b) => a.tick - b.tick)) {
    stream.push(...variable(event.tick - last), ...event.bytes)
    last = event.tick
  }
  stream.push(...variable(Math.max(0, end - last)), 255, 47, 0)
  return chunk("MTrk", stream)
}

export function encodeMidi(song: Song) {
  const bpm = Math.round(60e6 / song.bpm)
  const end = loopBeats(song) * ppq
  const notes = score(song)
  const list = [
    track(
      [
        { tick: 0, bytes: [255, 81, 3, bpm >> 16, (bpm >> 8) & 255, bpm & 255] },
        { tick: 0, bytes: [255, 88, 4, 4, 2, 24, 8] },
        ...song.progression.map((chord, i) => ({
          tick: i * 4 * ppq,
          bytes: [255, 6, chord.length, ...bytes(chord)],
        })),
      ],
      "3D Composer Studio",
      end,
    ),
  ]
  for (const [i, id] of trackIds.entries()) {
    if (id === "vocal" || !notes[id].length) continue
    const channel = isPitched(id) ? i : 9
    const part = song.tracks[id]
    const events: Event[] = []
    if (channel !== 9) {
      events.push(
        { tick: 0, bytes: [192 + channel, program[part.instrument] ?? 0] },
        { tick: 0, bytes: [176 + channel, 7, Math.round(127 * part.volume)] },
        { tick: 0, bytes: [176 + channel, 10, Math.round(63.5 * (part.pan + 1))] },
      )
    }
    for (const n of notes[id]) {
      const start = Math.round(n.at * ppq)
      const stop = Math.min(end, Math.max(start + 1, Math.round((n.at + n.length) * ppq)))
      const velocity = Math.max(1, Math.round(127 * n.velocity * (channel === 9 ? part.volume : 1)))
      // Sung hooks are monophonic. Use conventional +/- two semitone pitch
      // bend and CC 11, and reset both before the following note.
      if (id === "lead" && n.expression) {
        const points = n.expression
        for (const [j, [cents, level]] of points.entries()) {
          const tick = start + Math.floor(((stop - start - 1) * j) / (points.length - 1))
          const bend = Math.max(0, Math.min(16383, 8192 + Math.round((cents * 8192) / 200)))
          events.push(
            { tick, bytes: [224 + channel, bend & 127, bend >> 7] },
            { tick, bytes: [176 + channel, 11, Math.min(127, Math.round(level * 1.04))] },
          )
        }
        events.push(
          { tick: stop, bytes: [224 + channel, 0, 64] },
          { tick: stop, bytes: [176 + channel, 11, 127] },
        )
      }
      events.push(
        { tick: start, bytes: [144 + channel, n.pitch, velocity] },
        { tick: stop, bytes: [128 + channel, n.pitch, 0] },
      )
    }
    list.push(track(events, tracks[id].name, end))
  }
  return new Uint8Array([...chunk("MThd", [0, 1, 0, list.length, ppq >> 8, ppq & 255]), ...list.flat()])
}
