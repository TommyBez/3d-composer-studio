import { memo, useCallback, useLayoutEffect, useRef, useState, type CSSProperties } from "react"
import { Mic, Upload } from "lucide-react"
import { audible, type Take } from "../../../music/session.ts"
import { plural } from "../../../music/theory.ts"
import { surface } from "../../arranger/clip.ts"
import { Button } from "../../controls.tsx"
import { Runner, useFrames } from "../../frames.ts"
import { trackColor } from "../../instruments.ts"
import { useApp, useStore } from "../../workspace.ts"
import { DockTools } from "../DockTools.tsx"
import { drawRuler } from "./paint.ts"
import { Ruler, seeking } from "./Ruler.tsx"
import { TrackPicker } from "./Tools.tsx"

// Half the height of a wave: on a tall page it would look like something else.
const tallest = 130

// The loudest points of a take, in as many slices as a wide screen can show.
const slices = 4096
const outlines = new WeakMap<Take, Float32Array>()
function outline(take: Take) {
  let peaks = outlines.get(take)
  if (peaks) return peaks
  peaks = new Float32Array(slices)
  const { samples } = take
  const size = samples.length / slices
  for (let i = 0; i < slices; i++) {
    const to = Math.floor((i + 1) * size)
    // One point in eight still finds the peak of anything that can be heard.
    for (let j = Math.floor(i * size); j < to; j += 8) peaks[i] = Math.max(peaks[i], Math.abs(samples[j]))
  }
  outlines.set(take, peaks)
  return peaks
}

type Look = { width: number; height: number; beats: number; color: string; heard: boolean }

// As it is played: a take shorter than the song starts again from its beginning.
function draw(canvas: HTMLCanvasElement, take: Take, { width, height, beats, color, heard }: Look) {
  const context = surface(canvas, width, height)
  const middle = Math.round(height / 2)
  const beat = width / beats
  for (let i = 1; i < beats; i++) {
    if (i % 4 && beat < 9) continue
    context.fillStyle = i % 4 ? "rgb(255 255 255 / 0.05)" : "rgb(255 255 255 / 0.14)"
    context.fillRect(Math.round(i * beat), 0, 1, height)
  }
  const peaks = outline(take)
  const loudest = Math.max(0.05, ...peaks)
  const room = Math.min((height - 24) / 2, tallest)
  const step = 3
  context.fillStyle = heard ? color : "#5d5c68"
  context.globalAlpha = 0.35
  context.fillRect(0, middle, width, 1)
  for (let x = 0; x < width; x += step) {
    const at = x / beat
    const repeat = Math.floor(at / take.beats)
    const from = ((at % take.beats) / take.beats) * slices
    const to = Math.max(from + 1, from + (step / beat / take.beats) * slices)
    let peak = 0
    for (let i = Math.floor(from); i < to && i < slices; i++) peak = Math.max(peak, peaks[i])
    const size = Math.max(0.5, (peak / loudest) * room)
    context.globalAlpha = repeat ? 0.42 : 0.95
    context.beginPath()
    context.roundRect(x, middle - size, 2, size * 2 + 1, 1)
    context.fill()
  }
}

export const Voice = memo(function Voice() {
  const { studio: s } = useApp()
  const { take, progression, heard, locked, section, cycling } = useStore(s, (s) => ({
    take: s.project.take,
    progression: s.song.progression,
    heard: audible(s.song, "vocal"),
    locked: s.locked,
    section: s.engine.section,
    cycling: s.engine.cycling,
  }))
  const beats = progression.length * 4
  const canvas = useRef<HTMLCanvasElement>(null)
  const ruler = useRef<HTMLCanvasElement>(null)
  const page = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const element = page.current
    if (!element) return
    const observer = new ResizeObserver(() =>
      setSize({ width: element.clientWidth, height: element.clientHeight }),
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [!take])
  useLayoutEffect(() => {
    if (!take || !size.width) return
    draw(canvas.current!, take, { ...size, beats, color: trackColor("vocal"), heard })
    const view = { beats, beat: size.width / beats, left: 0, width: size.width }
    drawRuler(ruler.current!, view, progression, { section, cycling })
  }, [take, size, beats, heard, progression, section, cycling])
  const record = () => void s.recorder.begin("vocal")
  const again = take && take.beats < beats
  const bar = size.width / progression.length
  const beatAt = useCallback(
    ({ clientX }: { clientX: number }) => {
      const { left, width } = page.current!.getBoundingClientRect()
      return ((clientX - left) / width) * beats
    },
    [beats],
  )
  return (
    <>
      <DockTools>
        <div className="notes-tools">
          <TrackPicker id="vocal" />
          {take && (
            <Button icon={Mic} disabled={locked} aria-label="Record your voice again" onClick={record}>
              Record again
            </Button>
          )}
          {take && (
            <span className="notes-state">
              <span>
                {plural(take.beats / 4, "bar")} recorded{again ? " · repeats until the end of the loop" : ""}
              </span>
            </span>
          )}
        </div>
      </DockTools>
      {take ? (
        <div className="notes voice-notes" style={{ "--accent": trackColor("vocal") } as CSSProperties}>
          <Ruler beats={beats} bar={bar} width={size.width} beatAt={beatAt} ruler={ruler} />
          <div ref={page} className="notes-view" onPointerDown={seeking(s, { bar, beats, beatAt })}>
            <canvas
              ref={canvas}
              role="img"
              aria-label={`Voice recording, ${plural(take.beats / 4, "bar")}`}
              style={size}
            />
          </div>
          <VoiceHead width={size.width} beats={beats} />
        </div>
      ) : (
        <EmptyVoice locked={locked} record={record} />
      )}
    </>
  )
})

function VoiceHead({ width, beats }: { width: number; beats: number }) {
  const { studio: s } = useApp()
  const { at, playing, bpm, lap } = useStore(s, (s) => ({
    at: s.playing ? 0 : s.engine.position,
    playing: s.playing,
    bpm: s.song.bpm,
    lap: s.engine.lap,
  }))
  const head = useRef<HTMLDivElement>(null)
  const runner = useRef<Runner>(undefined)
  useFrames(() => {
    if (!head.current) return
    runner.current ??= new Runner(head.current)
    const [from, to] = [lap.from, lap.to].map((at) => (at / beats) * width)
    const beat = playing ? s.engine.audiblePosition : at
    runner.current.move(beat - lap.from, { beats: lap.to - lap.from, bpm, from, to }, playing)
  }, playing)
  return (
    <div className="notes-heads" aria-hidden="true">
      <div ref={head} />
    </div>
  )
}

function EmptyVoice({ locked, record }: { locked: boolean; record: () => void }) {
  const { studio: s } = useApp()
  const file = useRef<HTMLInputElement>(null)
  return (
    <div className="notes-start">
      <h2>Your voice will be here</h2>
      <p>Sing or talk over the song. The studio can tune it to the chords and turn it into a choir.</p>
      <div>
        <Button kind="primary" icon={Mic} disabled={locked} onClick={record}>
          Record your voice
        </Button>
        <Button icon={Upload} disabled={locked} onClick={() => file.current?.click()}>
          Choose a recording
        </Button>
      </div>
      <input
        ref={file}
        type="file"
        className="unseen"
        tabIndex={-1}
        accept="audio/*"
        aria-label="Voice recording for the song"
        onChange={(e) => {
          const chosen = e.target.files?.[0]
          e.target.value = ""
          if (chosen) void s.openFile(chosen, "vocal")
        }}
      />
    </div>
  )
}
