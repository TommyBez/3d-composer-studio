import { useEffect, useRef } from "react"
import { useApp } from "../../workspace.ts"
import { frequencyAt } from "../mixer/tone.ts"

const fftSize = 8192
const bins = new Float32Array(fftSize / 2)
const sums = new Float64Array(fftSize / 2 + 1)

// A tap on what leaves the studio, there only while somebody looks. The output
// may not exist yet when the music is asked to start, and may be built anew.
export function useTap(active: boolean) {
  const { engine } = useApp().studio
  const tap = useRef<{ from: AudioNode; node: AnalyserNode }>(undefined)
  const close = () => {
    tap.current?.from.disconnect(tap.current.node)
    tap.current = undefined
  }
  useEffect(() => (active ? close : undefined), [engine, active])
  return () => {
    const { output } = engine
    if (output !== tap.current?.from) close()
    if (output && !tap.current) {
      const node = new AnalyserNode(output.context, { fftSize, smoothingTimeConstant: 0 })
      output.connect(node)
      tap.current = { from: output, node }
    }
    return tap.current?.node
  }
}

// The energy of what plays, in dB, along the axis from 20 Hz to 20 kHz. Each
// point takes a sixth of an octave around it, as the ear does more or less: a
// mix with nothing missing is close to an even line.
export function energies(node: AnalyserNode, out: Float32Array) {
  node.getFloatFrequencyData(bins)
  for (let i = 0; i < bins.length; i++) sums[i + 1] = sums[i] + 10 ** (bins[i] / 10)
  const step = node.context.sampleRate / fftSize
  const below = (hz: number) => {
    const at = Math.min(hz / step + 0.5, bins.length)
    const i = Math.floor(at)
    return sums[i] + (at - i) * (bins.length > i ? sums[i + 1] - sums[i] : 0)
  }
  const last = out.length - 1
  for (let i = 0; i <= last; i++)
    out[i] = 10 * Math.log10(below(frequencyAt((i + 1) / last)) - below(frequencyAt((i - 1) / last)))
}
