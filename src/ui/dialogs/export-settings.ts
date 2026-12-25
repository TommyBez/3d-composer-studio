import {
  depths,
  loopDelivery,
  mp3Rate,
  rates,
  targets,
  type Delivery,
  type Depth,
  type Format,
  type Rate,
  type Report,
  type Target,
} from "../../audio/delivery.ts"
import { encodeMidi } from "../../audio/midi.ts"
import { projectText } from "../../music/project.ts"
import { audible, loopBeats, secondsPerBeat, stemName, trackIds } from "../../music/session.ts"
import type { Project, Song } from "../../music/session.ts"
import { clamp } from "../../music/theory.ts"
import { fileTitle } from "../../music/title.ts"
import { pictures, type Picture } from "../../scene/picture.ts"
import type { Download } from "../../studio.ts"

export type Settings = {
  kind: Download
  target: Target
  // Of the mix. Stems are always WAV.
  format: Format
  depth: Depth
  rate: Rate
  ending: Delivery["ending"]
  repeats: number
  picture: Picture
}
export const kinds = ["wav", "stems", "video", "midi", "project"] as const satisfies readonly Download[]

const key = "3d-composer-export"
const usual: Settings = {
  kind: "wav",
  target: loopDelivery.target,
  format: "wav",
  depth: 24,
  rate: loopDelivery.rate,
  ending: loopDelivery.ending,
  repeats: 1,
  picture: "landscape",
}
const allowed: { [K in keyof Settings]: (value: unknown) => boolean } = {
  kind: (value) => kinds.includes(value as Download),
  target: (value) => Object.hasOwn(targets, value as string),
  format: (value) => value === "wav" || value === "mp3",
  depth: (value) => depths.includes(value as Depth),
  rate: (value) => rates.includes(value as Rate),
  ending: (value) => value === "loop" || value === "ring",
  repeats: (value) => Number.isInteger(value) && (value as number) > 0,
  picture: (value) => Object.hasOwn(pictures, value as string),
}

// The settings of the last export made in this browser.
export function lastSettings(): Settings {
  try {
    const kept = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>
    const valid = Object.entries(allowed).filter(([name, test]) => name in kept && test(kept[name]))
    return { ...usual, ...Object.fromEntries(valid.map(([name]) => [name, kept[name]])) }
  } catch {
    return usual
  }
}
export function keepSettings(settings: Settings) {
  try {
    localStorage.setItem(key, JSON.stringify(settings))
  } catch {
    // Storage may be blocked: they last as long as the window.
  }
}

export const loopSeconds = (song: Song) => loopBeats(song) * secondsPerBeat(song)
// The whole render stays in memory, so a file lasts ten minutes at most.
export const mostRepeats = (song: Song) => clamp(Math.floor(600 / loopSeconds(song)), 1, 64)

export const isMp3 = ({ kind, format }: Settings) => kind === "wav" && format === "mp3"
export const mp3Rates = rates.filter((rate) => rate <= 48000)

export function deliveryOf(settings: Settings, song: Song): Delivery {
  const { kind, target, rate, ending, repeats } = settings
  // An MP3 goes no higher than 48 kHz: half of the rates that do.
  const own = isMp3(settings) && !mp3Rates.includes(rate) ? ((rate / 2) as Rate) : rate
  return {
    // Players expect the sound of a video at 48 kHz.
    rate: kind === "video" ? 48000 : own,
    // Stems leave the desk before the finishing, where the loudness is made.
    target: kind === "stems" ? "mix" : target,
    ending,
    repeats: Math.min(repeats, mostRepeats(song)),
  }
}

// The tracks that sound, with the names their files have.
export function stems({ song }: Project) {
  return trackIds(song)
    .filter((id) => audible(song, id))
    .map((id, i) => ({ id, name: String(i + 1).padStart(2, "0") + " " + stemName(id, song) + ".wav" }))
}

// Of the many files of a song, which one this is: what is not as usual in it.
function version(settings: Settings, song: Song) {
  const { kind, depth, picture } = settings
  const { target, rate, ending, repeats } = deliveryOf(settings, song)
  const goal = targets[target]
  const about = [
    kind === "stems" && "stems",
    kind === "video" && "video " + pictures[picture].detail.replace(":", "x"),
    "loudness" in goal && `${goal.name} ${goal.loudness} LUFS`,
  ].filter(Boolean)
  const times = repeats > 1 ? " x" + repeats : ""
  if (ending === "ring") about.push("with ending" + times)
  else if (times || !about.length) about.push("loop" + times)
  if (kind !== "video" && !isMp3(settings) && depth !== usual.depth)
    about.push(depth === 32 ? "32 bit float" : depth + " bit")
  if (kind !== "video" && rate !== usual.rate) about.push(rate / 1000 + " kHz")
  const text = about.join(", ")
  return text[0].toUpperCase() + text.slice(1)
}
// Without the extension. Notes and projects have a single version.
export const fileName = (title: string, settings: Settings, song: Song) =>
  fileTitle(title) +
  (settings.kind === "midi" || settings.kind === "project" ? "" : " - " + version(settings, song))

// Bytes, as far as they can be known before writing them.
export function fileSize(project: Project, settings: Settings, seconds: number) {
  const { kind, depth } = settings
  const wave = seconds * deliveryOf(settings, project.song).rate * 2 * (depth / 8)
  switch (kind) {
    case "wav":
      return isMp3(settings) ? (seconds * mp3Rate) / 8 : wave
    case "stems":
      return wave * stems(project).length
    case "video":
      return (seconds * (14_000_000 + 256_000)) / 8
    case "midi":
      return encodeMidi(project.song).length
    case "project":
      return new Blob([projectText(project)]).size
  }
}

export function showSize(bytes: number) {
  const [unit, name] = bytes < 1e6 ? [1e3, "KB"] : bytes < 1e9 ? [1e6, "MB"] : [1e9, "GB"]
  const value = bytes / unit
  return (value < 10 ? value.toFixed(1) : Math.round(value)) + " " + name
}
export function showTime(seconds: number, digits = 1) {
  const all = +seconds.toFixed(digits)
  const rest = (all % 60).toFixed(digits)
  return Math.floor(all / 60) + ":" + rest.padStart(digits ? digits + 3 : 2, "0")
}

// What the measures mean for whoever listens. Streaming services bring every
// song to about -14 LUFS, and an MP3 raises the peaks by up to one dB.
export type Verdict = { tone: "good" | "careful" | "bad"; text: string }
export function verdict({ integrated, truePeak }: Report, target: Target): Verdict {
  if (!(integrated > -70)) return { tone: "bad", text: "There is almost nothing to hear in this file." }
  const goal = targets[target]
  const lufs = (value: number) => value.toFixed(1) + " LUFS"
  if ("loudness" in goal) {
    const off = integrated - goal.loudness
    if (off < -0.6)
      return {
        tone: "careful",
        text: `The peaks stop it at ${lufs(integrated)}. Drive on the loudest track, or a part that holds its notes, brings it closer.`,
      }
    if (off > 0.6) return { tone: "careful", text: `Louder than asked by ${off.toFixed(1)} dB.` }
    return { tone: "good", text: ready[target as keyof typeof ready] }
  }
  if (truePeak > 0) return { tone: "bad", text: "The peaks go over 0 dB and may distort. Lower the volume." }
  const turned = Math.round(integrated + 14)
  if (turned > 1)
    return { tone: "good", text: `Loud. Streaming services will turn it down by about ${turned} dB.` }
  if (turned < -2)
    return {
      tone: "careful",
      text: `Quieter than most music by about ${-turned} dB. Streaming evens it out.`,
    }
  if (truePeak > -0.9)
    return { tone: "careful", text: "The peaks are close to 0 dB: an MP3 of this file may distort." }
  if (turned < 0) return { tone: "good", text: `Within ${-turned} dB of the level of streaming services.` }
  return { tone: "good", text: "As loud as most music on streaming services." }
}
const ready = {
  streaming: "Ready for streaming services: they will play it as it is.",
  loud: "As loud as club music. Streaming services will turn it down by about 5 dB.",
  broadcast: "Ready for radio and television.",
}
