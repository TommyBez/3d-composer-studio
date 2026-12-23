import { entry, standardHit, type SynthSound } from "../music/catalog.ts"
import {
  instruments,
  isExtra,
  isPitched,
  loopBeats,
  roleOf,
  roles,
  trackIds,
  trackName,
  type Song,
  type TrackId,
} from "../music/session.ts"
import { score, type Score } from "../music/score.ts"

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

// Sixteen channels for each port, and the tenth one of them is for the drums.
// The base tracks have their own channel. The others take what is left of the
// first port, then of the next ones.
function seats(ids: TrackId[]) {
  const drums = { port: 0, channel: 9 }
  const own = new Map<TrackId, number>(
    ids.filter((id) => !isExtra(id)).map((id) => [id, isPitched(id) ? roles.indexOf(roleOf(id)) : 9]),
  )
  const taken = new Set([9, ...own.values()])
  let next = 0
  return ids.map((id) => {
    if (!isPitched(id)) return drums
    const channel = own.get(id)
    if (channel !== undefined) return { port: 0, channel }
    while (next < 16 ? taken.has(next) : next % 16 === 9) next++
    return { port: next >> 4, channel: next++ % 16 }
  })
}

function partEvents(song: Song, id: TrackId, notes: Score[TrackId], channel: number) {
  const part = song.tracks[id]
  const end = loopBeats(song) * ppq
  const events: Event[] = []
  if (channel !== 9)
    events.push(
      { tick: 0, bytes: [192 + channel, entry(part.instrument as SynthSound).gm] },
      { tick: 0, bytes: [176 + channel, 7, Math.round(127 * part.volume)] },
      { tick: 0, bytes: [176 + channel, 10, Math.round(63.5 * (part.pan + 1))] },
    )
  // Sung hooks are monophonic. Use conventional +/- two semitone pitch
  // bend and CC 11, and reset both before the following note.
  const bends = roleOf(id) === "lead" || roleOf(id) === "bass"
  for (const n of notes) {
    const start = Math.round(n.at * ppq)
    const stop = Math.min(end, Math.max(start + 1, Math.round((n.at + n.length) * ppq)))
    const velocity = Math.max(1, Math.round(127 * n.velocity * (channel === 9 ? part.volume : 1)))
    const pitch = channel === 9 ? (standardHit[n.pitch] ?? n.pitch) : n.pitch
    if (bends && n.expression) {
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
      { tick: start, bytes: [144 + channel, pitch, velocity] },
      { tick: stop, bytes: [128 + channel, pitch, 0] },
    )
  }
  return events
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
  const ids = trackIds(song).filter((id) => id !== "vocal" && notes[id].length)
  const places = seats(ids)
  const ports = places.some(({ port }) => port > 0)
  // The drums tracks share one channel, and so the kit of the first. Zero is
  // the standard kit, already there.
  const kit = ids.find((id) => roleOf(id) === "drums")
  for (const [i, id] of ids.entries()) {
    const { port, channel } = places[i]
    const sound = song.tracks[id].instrument
    const program = entry(sound as SynthSound).gm
    const events = partEvents(song, id, notes[id], channel)
    if (id === kit && program) events.unshift({ tick: 0, bytes: [201, program] })
    if (ports) events.unshift({ tick: 0, bytes: [255, 33, 1, port] })
    const name = trackName(id) + (isExtra(id) ? " - " + instruments[sound] : "")
    list.push(track(events, name, end))
  }
  return new Uint8Array([...chunk("MThd", [0, 1, 0, list.length, ppq >> 8, ppq & 255]), ...list.flat()])
}
