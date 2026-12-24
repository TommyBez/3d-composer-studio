import { useEffect, useMemo, useState } from "react"
import {
  AudioLines,
  Check,
  CircleAlert,
  Clapperboard,
  Download as Save,
  FileMusic,
  Layers,
  Package,
} from "lucide-react"
import { depths, rates, targets, type Depth, type Rate, type Target } from "../../audio/delivery.ts"
import { trackIds, trackName, type TrackId } from "../../music/session.ts"
import { plural } from "../../music/theory.ts"
import { fileTitle } from "../../music/title.ts"
import { pictures, type Picture } from "../../scene/picture.ts"
import type { Download } from "../../studio.ts"
import { beginsHere, Button, Dialog, Segmented } from "../controls.tsx"
import { trackColor } from "../instruments.ts"
import { useApp, useStore } from "../workspace.ts"
import { AnalysisView, useAnalysis } from "./export-analysis.tsx"
import { Choices, type Choice } from "./export-choices.tsx"
import {
  deliveryOf,
  fileName,
  fileSize,
  isMp3,
  keepSettings,
  lastSettings,
  loopSeconds,
  mostRepeats,
  mp3Rates,
  showSize,
  showTime,
  stems,
  type Settings,
} from "./export-settings.ts"
import { leaveField, Row, Stepper } from "./song-form.tsx"
import "./export.css"

const kinds = [
  { value: "wav", name: "Mix", detail: "One stereo file", icon: AudioLines },
  { value: "stems", name: "Stems", detail: "A file per track", icon: Layers },
  { value: "video", name: "Video", detail: "Stage and music", icon: Clapperboard },
  { value: "midi", name: "MIDI", detail: "Notes, no sound", icon: FileMusic },
  { value: "project", name: "Project", detail: "To go on working", icon: Package },
] as const satisfies Choice<Download>[]

const uses: Record<Target, string> = {
  mix: "What you hear now",
  streaming: "Spotify, YouTube",
  loud: "Clubs and DJ sets",
  broadcast: "Radio and TV",
}
const loudness = (Object.keys(targets) as Target[]).map((value) => {
  const target = targets[value]
  return {
    value,
    name: target.name,
    figure: "loudness" in target ? target.loudness + " LUFS" : undefined,
    detail: uses[value],
  }
})

const depthHints: Record<Depth, string> = {
  16: "CD quality, for players of any age.",
  24: "Studio quality, right for archives and distributors.",
  32: "For more work in another program: it cannot clip.",
}
const mp3Hint = "320 kbit/s: a small file to send, which plays anywhere. For more work, WAV is better."
const rateHints: Partial<Record<Rate, string>> = {
  48000: "48 kHz is the rate of video.",
  88200: "A high rate is for further work, in larger files.",
  96000: "A high rate is for further work, in larger files.",
}
const shapes = (Object.keys(pictures) as Picture[]).map((value) => {
  const { name, detail, size } = pictures[value]
  const [width, height] = size.map((side) => (side / 1920) * 26)
  return {
    value,
    name,
    figure: detail,
    detail: { landscape: "YouTube, screens", vertical: "Reels, Shorts, TikTok", square: "Posts" }[value],
    picture: <i className="export-shape" style={{ width, height }} aria-hidden="true" />,
  }
})

type Outcome = { done?: boolean; problem?: string }
// The export under way. It goes on without the window, which finds it again.
type Job = { since: number; cancelled: boolean; outcome: Promise<Outcome | undefined> }
let job: Job | undefined

export default function Export() {
  const { studio: s, ui } = useApp()
  const { project, hasSound, isNew } = useStore(s, (s) => ({
    project: s.project,
    hasSound: !!s.hasSound,
    isNew: s.isNew,
  }))
  const [settings, setSettings] = useState(lastSettings)
  const { kind, target, format, depth, ending, picture } = settings
  const mp3 = isMp3(settings)
  function change(patch: Partial<Settings>) {
    const next = { ...settings, ...patch }
    setSettings(next)
    keepSettings(next)
  }
  const { song } = project
  const sounding = kind === "wav" || kind === "stems" || kind === "video"
  const measured = kind === "wav" || kind === "video"
  const refused = useRefusal(kind, hasSound, isNew)
  const delivery = deliveryOf(settings, song)
  const analysis = useAnalysis(project, delivery, measured && !refused)
  // How long the last notes ring is known only once they have been played.
  const written = measured && !analysis.waiting ? analysis.result?.audio.duration : undefined
  const known = !sounding || ending === "loop" || written !== undefined
  const seconds = written ?? loopSeconds(song) * delivery.repeats

  return (
    <Dialog
      title="Export"
      close={ui.close}
      className="export-dialog"
      footer={<Footer settings={settings} refused={refused} seconds={seconds} known={known} />}
    >
      <div className="export-page" tabIndex={-1} ref={beginsHere} onKeyDownCapture={leaveField}>
        <Choices
          label="What to export"
          className="export-kinds"
          value={kind}
          options={kinds}
          change={(kind) => change({ kind })}
        />
        {kind === "video" && (
          <Row name="Shape">
            <Choices
              label="Shape"
              className="export-shapes"
              value={picture}
              options={shapes}
              change={(picture) => change({ picture })}
            />
          </Row>
        )}
        {measured && (
          <Row name="Loudness">
            <Choices
              label="Loudness"
              className="export-targets"
              value={target}
              options={loudness}
              change={(target) => change({ target })}
            />
          </Row>
        )}
        {(kind === "wav" || kind === "stems") && (
          <Row
            name="Format"
            hint={[mp3 ? mp3Hint : depthHints[depth], rateHints[delivery.rate]].filter(Boolean).join(" ")}
          >
            {kind === "wav" && (
              <Segmented
                label="File"
                value={format}
                options={[
                  { value: "wav", name: "WAV" },
                  { value: "mp3", name: "MP3" },
                ]}
                change={(format) => change({ format })}
              />
            )}
            {!mp3 && (
              <Segmented
                label="Bit depth"
                value={String(depth)}
                options={depths.map((value) => ({
                  value: String(value),
                  name: value === 32 ? "32 bit float" : value + " bit",
                }))}
                change={(depth) => change({ depth: +depth as Depth })}
              />
            )}
            <Segmented
              label="Sample rate"
              value={String(delivery.rate)}
              options={(mp3 ? mp3Rates : rates).map((value) => ({
                value: String(value),
                name: value / 1000 + " kHz",
              }))}
              change={(rate) => change({ rate: +rate as Rate })}
            />
          </Row>
        )}
        {sounding && (
          <Row
            name="Length"
            hint={
              ending === "loop"
                ? "Repeats without a seam: the last notes ring over the first ones."
                : "Begins from silence and lets the last notes ring."
            }
          >
            <Segmented
              label="Ending"
              value={ending}
              options={[
                { value: "loop", name: "Loop" },
                { value: "ring", name: "Song with an ending" },
              ]}
              change={(ending) => change({ ending })}
            />
            <Stepper
              label="Times"
              less="Play it once less"
              more="Play it once more"
              unit={delivery.repeats === 1 ? "time" : "times"}
              value={delivery.repeats}
              min={1}
              max={mostRepeats(song)}
              change={(repeats) => change({ repeats })}
            />
          </Row>
        )}
        {measured && <AnalysisView analysis={analysis} target={target} empty={refused} />}
        {kind === "stems" && <Stems empty={refused} />}
        {kind === "midi" && <Notes empty={refused} />}
        {kind === "project" && <Contents />}
      </div>
    </Dialog>
  )
}

function useRefusal(kind: Download, hasSound: boolean, isNew: boolean) {
  const { studio: s } = useApp()
  const { notes } = useStore(s, (s) => ({
    notes: trackIds(s.song).some((id) => id !== "vocal" && s.engine.performance[id].length > 0),
  }))
  if (kind === "project") return
  if (!hasSound)
    return isNew
      ? "The song is empty. Add an instrument to have something to export."
      : "No track can be heard. Turn one on to export the song."
  if (kind === "midi" && !notes) return "MIDI holds notes, and this song is only a recorded voice."
  if (kind === "video" && typeof VideoEncoder === "undefined")
    return "This browser cannot write a video. Try with Chrome, Edge or Safari."
}

function Footer({
  settings,
  refused,
  seconds,
  known,
}: {
  settings: Settings
  refused?: string
  seconds: number
  known: boolean
}) {
  const { studio: s } = useApp()
  const { project, title, exporting, progress } = useStore(s, (s) => ({
    project: s.project,
    title: s.title,
    exporting: s.exporting,
    progress: s.progress,
  }))
  const { kind, format, depth, picture } = settings
  // Notes and projects are ready at once, whatever else is being written.
  const atOnce = kind === "midi" || kind === "project"
  // It follows the settings until somebody writes another.
  const [written, setWritten] = useState<string>()
  const usual = fileName(title, settings, project.song)
  const name = written || usual
  const extension = useExtension(settings)
  const [outcome, setOutcome] = useState<Outcome>()
  useEffect(() => setOutcome(undefined), [settings, project, name])
  useEffect(() => {
    if (s.exporting) void job?.outcome.then(setOutcome)
  }, [])
  const size = useMemo(
    () => (refused ? 0 : fileSize(project, settings, seconds)),
    [project, settings, seconds, refused],
  )
  function write() {
    const { notice } = s
    const own: Job = {
      since: performance.now(),
      cancelled: false,
      outcome: s
        .export(kind, { name, delivery: deliveryOf(settings, project.song), format, depth, picture })
        .then(() => {
          if (own.cancelled) return
          return s.notice?.error && s.notice !== notice ? { problem: s.notice.message } : { done: true }
        }),
    }
    if (!atOnce) job = own
    setOutcome(undefined)
    void own.outcome.then(setOutcome)
  }

  const line = exporting && (
    <i className="export-line" style={{ scale: (progress ?? 0) / 100 + " 1" }} aria-hidden="true" />
  )
  if (exporting && !atOnce) {
    const what = "Writing the " + words[exporting]
    return (
      <div className="export-footer">
        {line}
        <div role="progressbar" aria-label={what} aria-valuenow={progress}>
          <b>
            <span>
              {what} · <span className="digits">{progress}%</span>
            </span>
          </b>
          <small>You can close this window: it goes on by itself.</small>
        </div>
        <Button
          onClick={() => {
            // This button takes the place of the other: not for a double click.
            if (!job || performance.now() - job.since < 400) return
            job.cancelled = true
            s.cancelExport()
          }}
        >
          Cancel
        </Button>
      </div>
    )
  }
  const facts = [
    kind === "video" && pictures[picture].size.join(" × "),
    !atOnce && showTime(seconds) + (known ? "" : " and the last notes"),
    (kind === "video" || !known ? "about " : "") + showSize(size),
  ]
  const details = [
    ...(outcome?.done ? ["Saved in your downloads"] : refused ? [] : facts),
    exporting && "Still writing the " + words[exporting],
  ].filter(Boolean)
  return (
    <div className="export-footer export-file">
      {line}
      {refused ? (
        <b>Nothing to export yet</b>
      ) : (
        <label className="export-name">
          <input
            className="field"
            aria-label="File name"
            spellCheck="false"
            autoComplete="off"
            maxLength={150}
            placeholder={usual}
            value={written ?? usual}
            onChange={(e) => setWritten(e.target.value)}
            onBlur={() => setWritten((text = "") => fileTitle(text, "") || undefined)}
            onKeyDown={(e) => {
              if (e.key === "Enter") write()
              if (e.key !== "Escape") return
              e.preventDefault()
              setWritten(undefined)
              e.currentTarget.blur()
            }}
          />
          {extension && "." + extension}
        </label>
      )}
      <small role="status">
        {outcome?.problem ? (
          <span className="problem">
            <CircleAlert size={13} />
            {outcome.problem}
          </span>
        ) : (
          <>
            {outcome?.done && <Check size={13} />}
            <span className="cut">{details.join(" · ")}</span>
          </>
        )}
      </small>
      <Button kind="primary" icon={Save} disabled={!!refused} tip={refused} onClick={write}>
        Export {words[kind]}
      </Button>
    </div>
  )
}
// What a video will be depends on the browser, which takes a moment to say.
const extensions = { stems: "zip", video: undefined, midi: "mid", project: "composer" }
function useExtension({ kind, format, picture }: Settings) {
  const [video, setVideo] = useState<string>()
  useEffect(() => {
    if (kind !== "video") return
    void import("../../scene/export.ts")
      .then(({ videoExtension }) => videoExtension(picture))
      .then(setVideo, () => setVideo(undefined))
  }, [kind, picture])
  return kind === "wav" ? format : (extensions[kind] ?? video)
}
const words: Record<Download, string> = {
  wav: "mix",
  stems: "stems",
  video: "video",
  midi: "MIDI",
  project: "project",
}

/* What the other files hold */

function Stems({ empty }: { empty?: string }) {
  const { studio: s } = useApp()
  const { project } = useStore(s, (s) => ({ project: s.project }))
  const files = stems(project)
  const silent = s.tracks.length - files.length
  return (
    <Holds
      title="What will be written"
      empty={empty}
      about={
        `${plural(files.length, "file")} in one zip, taken after the mixer and before the master.` +
        " They start together, so they line up in any program." +
        (silent > 0
          ? ` ${plural(silent, "track")} that cannot be heard now ${silent === 1 ? "is" : "are"} left out.`
          : "")
      }
      items={files.map(({ id, name }) => ({ id, name }))}
    />
  )
}

function Notes({ empty }: { empty?: string }) {
  const { studio: s } = useApp()
  const { song, performance } = useStore(s, (s) => ({ song: s.song, performance: s.engine.performance }))
  const parts = trackIds(song).filter((id) => id !== "vocal" && performance[id].length)
  return (
    <Holds
      title="What will be written"
      empty={empty}
      about={
        "Notes, dynamics, chords and tempo, a track for each instrument, for a notation program or another studio." +
        " Sounds, effects and the recorded voice stay here."
      }
      items={parts.map((id) => ({
        id,
        name: trackName(id, song),
        detail: plural(performance[id].length, "note"),
      }))}
    />
  )
}

function Contents() {
  const { studio: s } = useApp()
  const { project, tracks } = useStore(s, (s) => ({ project: s.project, tracks: s.tracks }))
  const { song, take } = project
  const holds = [
    plural(tracks.length, "track") + " with notes, sounds and mixer",
    plural(song.progression.length, "bar") + " at " + song.bpm + " BPM, with chords and style",
    "Rooms, echo and master",
    take && "The recorded voice, " + showTime(take.samples.length / take.sampleRate) + " long",
  ].filter((text) => text !== undefined)
  return (
    <section className="export-holds" aria-label="What will be written">
      <h3>What will be written</h3>
      <p className="form-hint">
        Everything the studio knows about the song. Keep it as a copy, or open it on another computer with
        Open a file in the project menu.
      </p>
      <ul className="export-contents">
        {holds.map((text) => (
          <li key={text}>
            <Check size={14} />
            {text}
          </li>
        ))}
      </ul>
    </section>
  )
}

function Holds({
  title,
  about,
  items,
  empty,
}: {
  title: string
  about: string
  items: { id: TrackId; name: string; detail?: string }[]
  empty?: string
}) {
  return (
    <section className="export-holds" aria-label={title}>
      <h3>{title}</h3>
      <p className="form-hint">{empty ?? about}</p>
      {!empty && (
        <ul className="export-files">
          {items.map(({ id, name, detail }) => (
            <li key={id}>
              <i style={{ background: trackColor(id) }} />
              <span className="cut">{name}</span>
              {detail && <small>{detail}</small>}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
