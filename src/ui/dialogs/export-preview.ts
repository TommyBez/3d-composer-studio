import { useEffect, useRef, useState } from "react"
import { mod } from "../../music/theory.ts"
import { useApp, useStore } from "../workspace.ts"

export type Preview = {
  listening: boolean
  play: (from: number) => void
  stop: () => void
  // Seconds from the beginning of the file, as heard now.
  position: () => number
}
type Voice = { source: AudioBufferSourceNode; level: GainNode; seconds: number; loop: boolean }

// Plays a finished file on a clock of its own, apart from the song. When the
// file is written again it goes on from the same point, so that two settings
// can be compared by ear.
export function usePreview(audio: AudioBuffer | undefined, loop: boolean): Preview {
  const { studio: s } = useApp()
  const { playing } = useStore(s, (s) => ({ playing: s.playing }))
  const [listening, setListening] = useState(false)
  const context = useRef<AudioContext>(undefined)
  const voice = useRef<Voice>(undefined)
  // The time on the clock at which the file would have begun.
  const epoch = useRef(0)

  function position() {
    const own = voice.current
    const clock = context.current
    if (!own || !clock) return 0
    const at = Math.max(0, clock.currentTime - (clock.outputLatency || 0) - epoch.current)
    return own.loop ? mod(at, own.seconds) : Math.min(at, own.seconds)
  }
  function silence() {
    const own = voice.current
    const clock = context.current
    voice.current = undefined
    if (!own || !clock) return
    own.source.onended = null
    own.level.gain.setTargetAtTime(0, clock.currentTime, 0.005)
    own.source.stop(clock.currentTime + 0.04)
  }
  function start(file: AudioBuffer, from: number) {
    const clock = (context.current ??= new AudioContext())
    silence()
    void clock.resume()
    const source = clock.createBufferSource()
    const level = clock.createGain()
    source.buffer = file
    source.loop = loop
    source.connect(level).connect(clock.destination)
    const at = clock.currentTime + 0.02
    level.gain.setValueAtTime(0, at)
    level.gain.linearRampToValueAtTime(1, at + 0.006)
    const first = loop ? mod(from, file.duration) : Math.min(from, file.duration - 0.05)
    source.start(at, first)
    epoch.current = at - first
    source.onended = stop
    voice.current = { source, level, seconds: file.duration, loop }
  }
  function stop() {
    silence()
    setListening(false)
  }
  function play(from: number) {
    if (!audio) return
    if (s.playing) s.engine.pause()
    start(audio, from)
    setListening(true)
  }

  // The space bar stops what is heard, and here that is the file. A button
  // reached with the keyboard is pressed as everywhere.
  useEffect(() => {
    if (!listening) return
    function pressed(e: KeyboardEvent) {
      if (e.key !== " " || (e.target as Element).matches("button:focus-visible, input")) return
      e.preventDefault()
      e.stopPropagation()
      stop()
    }
    window.addEventListener("keydown", pressed, true)
    return () => window.removeEventListener("keydown", pressed, true)
  }, [listening])
  // The song and the file never play together.
  useEffect(() => {
    if (playing) stop()
  }, [playing])
  useEffect(() => {
    if (!voice.current) return
    if (audio) start(audio, position())
    else stop()
  }, [audio, loop])
  useEffect(
    () => () => {
      silence()
      const clock = context.current
      context.current = undefined
      // After the last few milliseconds of the fade.
      setTimeout(() => void clock?.close(), 80)
    },
    [],
  )
  return { listening, play, stop, position }
}
