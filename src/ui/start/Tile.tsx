import type { Song } from "../../music/session.ts"
import { singlePress } from "./press.ts"
import { Sketch } from "./Sketch.tsx"
import "./tile.css"

// A song, or the beginning of one: a press opens it.
export const Tile = ({
  song,
  groove,
  title,
  detail,
  tip,
  play,
}: {
  song: Song | (() => Song)
  groove?: boolean
  title: string
  detail: string
  tip?: string
  play: () => void
}) => (
  <li>
    <button
      type="button"
      className="song-tile"
      data-tip={tip}
      onClick={(e) => {
        singlePress(e)
        play()
      }}
    >
      <Sketch song={song} groove={groove} />
      <b className="cut">{title}</b>
      <small className="cut">{detail}</small>
    </button>
  </li>
)
