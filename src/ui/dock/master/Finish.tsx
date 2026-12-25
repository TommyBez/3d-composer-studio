import { memo } from "react"
import { useApp, useStore } from "../../workspace.ts"
import { characterOf, characters, complete } from "./characters.ts"
import { Choice } from "./Choice.tsx"
import { MasterKnob } from "./MasterKnob.tsx"

const options = characters.map(({ name, sound }) => ({ value: name, name, tip: sound }))

// One decision for people who trust their ears, and the knobs behind it.
export const Finish = memo(function Finish() {
  const { studio: s } = useApp()
  const { character, locked } = useStore(s, ({ song, locked }) => ({ character: characterOf(song), locked }))
  return (
    <section className="master-part finish" aria-label="Character of the song">
      <header>
        <h3 className="caption">Character</h3>
        {!character && <span className="caption">Your own</span>}
      </header>
      <Choice
        label="Character"
        value={character?.name}
        options={options}
        disabled={locked}
        change={(name) =>
          s.master(complete(characters.find((one) => one.name === name)!.master), "master-character")
        }
      />
      <p className="character-sound">{character?.sound ?? "Choose a character to start again from there."}</p>
      <div className="master-knobs">
        <MasterKnob param="glue" />
        <MasterKnob param="warmth" />
        <MasterKnob param="width" />
        <MasterKnob param="loudness" />
      </div>
    </section>
  )
})
