import { memo } from "react"
import {
  duckOf,
  echoes,
  echoOf,
  repeatsOf,
  spaceOf,
  spaces,
  type Echo,
  type Song,
  type Space as Place,
} from "../../../music/session.ts"
import { styleInfo } from "../../../music/styles.ts"
import { Knob } from "../../controls.tsx"
import { useApp, useStore } from "../../workspace.ts"
import { Choice } from "./Choice.tsx"

const rooms: Record<Place, string> = {
  Room: "Small and close, gone in less than a second",
  Plate: "Dense and bright, a classic for voices",
  Hall: "Wide and deep, more than two seconds",
  Cathedral: "Huge and dark, for slow music",
}
const times: Record<Echo, string> = {
  0.25: "1/16",
  0.5: "1/8",
  0.75: "1/8 dotted",
  1: "1/4",
  1.5: "1/4 dotted",
  2: "1/2",
}
const roomOptions = spaces.map((value) => ({ value, name: value, tip: rooms[value] }))
const echoOptions = echoes.map((value) => ({ value, name: times[value] }))

// Where the Reverb and Delay knobs of all tracks send their sound.
export const Space = memo(function Space() {
  const { studio: s } = useApp()
  const { space, echo, repeats, duck, usualDuck, locked } = useStore(s, ({ song, locked }) => ({
    space: spaceOf(song),
    echo: echoOf(song),
    repeats: repeatsOf(song),
    duck: duckOf(song),
    usualDuck: styleInfo[song.style].duck,
    locked,
  }))
  return (
    <section className="master-part space" aria-label="Reverb and delay">
      <header>
        <h3 className="caption">Reverb</h3>
      </header>
      <Choice
        label="Reverb of the song"
        value={space}
        options={roomOptions}
        disabled={locked}
        change={(space) => s.edit({ space }, "space")}
      />
      <h3 className="caption">Delay</h3>
      <Choice
        label="Time of the delay"
        value={echo}
        options={echoOptions}
        disabled={locked}
        change={(echo) => s.edit({ echo }, "echo")}
      />
      <div className="master-knobs">
        <span className="master-knob" data-tip="How long the delay goes on">
          <Knob
            label="Repeats of the delay"
            name="Repeats"
            size={36}
            value={repeats}
            neutral={repeatsOf({} as Song)}
            disabled={locked}
            change={(repeats) => s.edit({ repeats }, "repeats")}
          />
        </span>
        <span className="master-knob" data-tip="How far the band steps back at every kick">
          <Knob
            label="Duck under the kick"
            name="Duck"
            size={36}
            value={duck}
            max={1.2}
            neutral={usualDuck}
            disabled={locked}
            change={(duck) => s.edit({ duck }, "duck")}
          />
        </span>
      </div>
    </section>
  )
})
