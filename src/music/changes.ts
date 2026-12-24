import { characterOf } from "../ui/dock/master/characters.ts"
import { echoNames, params } from "./edits.ts"
import { wholePart } from "./score.ts"
import {
  changeKey,
  echoOf,
  instruments,
  isExtra,
  isFree,
  mastering,
  masterParams,
  roleOf,
  spaceOf,
  trackIds,
  trackName,
  type Channel,
  type Note,
  type Project,
  type Role,
  type Song,
  type TrackId,
} from "./session.ts"
import { keyName, plural } from "./theory.ts"

// What is different between two versions of a song, in a few words: what Undo
// takes back and Redo brings again.
export function changeOf(before: Project, after: Project): string {
  const [a, b] = [before.song, after.song]
  const changes = new Set<string | undefined>()
  if (before.name !== after.name) changes.add("Name of the song")
  const bars = b.progression.length - a.progression.length
  const key = !bars && newKey(a, b)
  const chords = b.progression.flatMap((chord, i) => (chord === a.progression[i] ? [] : [i + 1]))
  if (bars) changes.add(plural(Math.abs(bars), "bar") + (bars > 0 ? " added" : " removed"))
  else if (key) changes.add("Key " + key)
  else if (chords.length === 1) changes.add("Chord of bar " + chords[0])
  else if (chords.length) changes.add("Chords of " + chords.length + " bars")
  for (const setting of Object.keys(settings) as (keyof typeof settings)[]) {
    // A preset brings its groove.
    if (a[setting] === b[setting] || (a.style !== b.style && groove.has(setting))) continue
    changes.add(settings[setting](a, b))
  }
  const sung = !bars && before.take !== after.take
  if (sung) changes.add(after.take ? "Voice recorded" : "Recording removed")
  for (const id of new Set([...trackIds(a), ...trackIds(b)]))
    if (id !== "vocal" || !sung) changes.add(ofTrack(id, a, b, !!bars || !!key))
  changes.delete(undefined)
  return changes.size > 2 ? "Several changes" : [...changes].join(" · ") || "One change"
}

function newKey(a: Song, b: Song) {
  const key = keyName(b.progression[0])
  if (key === keyName(a.progression[0])) return
  const moved = changeKey({ ...a, tracks: {} as Song["tracks"] }, key).progression
  if (moved.join() === b.progression.join())
    return key.replace(/m?$/, key.endsWith("m") ? " minor" : " major")
}

const settings = {
  bpm: (a: Song, b: Song) => `Tempo ${a.bpm} to ${b.bpm} BPM`,
  style: (_: Song, b: Song) => "Style " + b.style,
  swing: () => "Swing",
  swings: () => "Swing",
  feel: () => "Feel",
  duck: () => "Duck under the kick",
  volume: () => "Main volume",
  leslie: () => "Rotary speaker",
  phaser: () => "Phaser",
  space: (_: Song, b: Song) => "Reverb " + spaceOf(b),
  echo: (_: Song, b: Song) => "Delay " + echoNames[echoOf(b)],
  repeats: () => "Repeats of the delay",
  master(a: Song, b: Song) {
    const moved = masterParams.filter((param) => a.master?.[param] !== b.master?.[param])
    if (moved.length === 1) return "Master " + mastering[moved[0]].toLowerCase()
    if (moved.length) return ["Master", characterOf(b)?.name].filter(Boolean).join(" ")
  },
}
const groove = new Set<string>(["swing", "swings", "feel", "duck"])

const words: Partial<Record<keyof Channel, string>> = {
  ...params,
  low: "Lows",
  mid: "Mids",
  high: "Highs",
  name: "Name",
  instrument: "Sound",
  solo: "Solo",
  octave: "Octave",
  rests: "Rests",
}
const parts = new Set<keyof Channel>(["notes", "figure", "pattern", "variant"])

// `along` tells that the written parts have moved with the bars or with the key.
function ofTrack(id: TrackId, a: Song, b: Song, along: boolean) {
  const [one, two] = [a.tracks[id], b.tracks[id]]
  if (one === two) return
  const player = ({ tracks }: Song) => tracks[id].name ?? instruments[tracks[id].instrument]
  if (!one) return player(b) + " added"
  if (!two) return player(a) + " removed"
  const name = trackName(id, a)
  const same = (key: keyof Channel) =>
    one[key] === two[key] || (key !== "notes" && JSON.stringify(one[key]) === JSON.stringify(two[key]))
  const changed = (Object.keys({ ...one, ...two }) as (keyof Channel)[]).filter((key) => !same(key))
  const has = (key: keyof Channel) => changed.includes(key)
  const switched = name + (two.enabled ? " on" : " off")
  if (changed.join() === "enabled") return switched
  if (!isExtra(id) && id !== "vocal") {
    if (isFree(a, id as Role)) return player(b) + " added"
    if (isFree(b, id as Role)) return player(a) + " removed"
  }
  // The hits of a percussion move to those of its new sound.
  const follows = along || (has("instrument") && roleOf(id) === "percussion")
  const part = !follows && changed.some((key) => parts.has(key)) ? ofPart(id, a, b) : undefined
  // A track that is given a part, or is heard alone, is turned on as well.
  const brought = new Set<keyof Channel>(parts)
  if (part || has("instrument") || has("solo")) brought.add("enabled")
  if (part || along) brought.add("rests")
  if (part) brought.add("octave")
  const found = changed.filter((key) => !brought.has(key))
  const count = found.length + (part ? 1 : 0)
  if (count > 1) return count + " changes in " + name
  return part ?? (found[0] === "enabled" ? switched : found[0] && words[found[0]] + " of " + name)
}

function ofPart(id: TrackId, a: Song, b: Song) {
  const [one, two] = [a.tracks[id], b.tracks[id]]
  const name = trackName(id, a)
  if (two.notes) {
    const count = moved(one.notes ?? wholePart(a, id), two.notes)
    if (count || one.notes) return count ? plural(count, "note") + " in " + name : undefined
  }
  return (one.variant === two.variant ? "Part of " : "Pattern of ") + name
}

// A note that has gone from one place to another counts once.
function moved(before: Note[], after: Note[]) {
  const text = ({ at, pitch, length, velocity }: Note) => [at, pitch, length, velocity].join()
  const missing = (list: Note[], other: Note[]) => {
    const notes = new Set(other)
    const others = list.filter((note) => !notes.has(note))
    const texts = others.length ? new Set(other.map(text)) : undefined
    return others.filter((note) => !texts!.has(text(note))).length
  }
  return Math.max(missing(before, after), missing(after, before))
}
