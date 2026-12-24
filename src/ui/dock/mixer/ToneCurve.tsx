import { memo } from "react"
import { curve, stripBands } from "./tone.ts"

const [width, height] = [76, 30]
const points = 39

// What the three bands do to the sound, from the lows to the highs.
export const ToneCurve = memo(function ToneCurve({ low, mid, high }: Record<"low" | "mid" | "high", number>) {
  const gains = [low, mid, high].map((value) => (value - 0.5) * 24)
  const y = (db: number) => (height / 2 - (db / 15) * (height / 2 - 2)).toFixed(1)
  const line = curve(stripBands, gains, points)
    .map((db, i) => (i * width) / (points - 1) + " " + y(db))
    .join("L")
  return (
    <svg
      className={"tone-curve" + (gains.some(Boolean) ? "" : " flat")}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <path className="area" d={`M0 ${y(0)}L${line}L${width} ${y(0)}Z`} />
      <path className="line" d={"M" + line} />
    </svg>
  )
})
