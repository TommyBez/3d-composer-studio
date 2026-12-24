import { memo } from "react"
import { masterOf } from "../../../audio/house.ts"
import { mastering, type Master } from "../../../music/session.ts"
import { Knob } from "../../controls.tsx"
import { showDb, showPercent } from "../../levels.ts"
import { useApp, useStore } from "../../workspace.ts"

export type MasterParam = keyof typeof mastering

// The tone goes from -6 to +6 dB.
export const toneDb = (value: number) => (value - 0.5) * 12
const tone = (value: number) => showDb(toneDb(value))
const look: Record<MasterParam, { tip: string; show: (value: number) => string }> = {
  low: { tip: "The weight of kick and bass", show: tone },
  mid: { tip: "The body of voices and chords", show: tone },
  high: { tip: "Air and shine on top", show: tone },
  glue: { tip: "Lets the whole band move as one", show: showPercent },
  warmth: { tip: "Thickens the sound, as tape does", show: showPercent },
  width: { tip: "From mono to wider than the speakers", show: (value) => showPercent(value * 2) },
  loudness: { tip: "How hard the song pushes against the limit", show: showPercent },
}

export const MasterKnob = memo(function MasterKnob({ param }: { param: MasterParam }) {
  const { studio: s } = useApp()
  const { value, usual, locked } = useStore(s, ({ song, locked }) => ({
    value: masterOf(song)[param],
    usual: masterOf({ ...song, master: undefined })[param],
    locked,
  }))
  const name = mastering[param]
  return (
    <span className="master-knob" data-tip={look[param].tip}>
      <Knob
        label={"Master " + name.toLowerCase()}
        name={name}
        size={36}
        value={value}
        neutral={usual}
        show={look[param].show}
        disabled={locked}
        change={(value) => s.master({ [param]: value } as Master, "master-" + param)}
      />
    </span>
  )
})
