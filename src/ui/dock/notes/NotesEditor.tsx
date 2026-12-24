import { Plus } from "lucide-react"
import { Button } from "../../controls.tsx"
import { shownTrack, useApp, useStore } from "../../workspace.ts"
import { Roll } from "./Roll.tsx"
import { Voice } from "./Voice.tsx"
import "./notes.css"

// The notes of the shown track: a piano roll, the pieces of a kit or a voice.
export default function NotesEditor() {
  const { studio: s, ui } = useApp()
  const { id } = useStore(s, (s) => ({ id: s.tracks.length ? shownTrack(s.song, s.selected) : undefined }))
  if (!id)
    return (
      <div className="notes-start">
        <h2>No notes yet</h2>
        <p>Add an instrument to write a melody or a rhythm by hand.</p>
        <div>
          <Button icon={Plus} onClick={() => ui.open("browser")}>
            Browse instruments
          </Button>
        </div>
      </div>
    )
  if (id === "vocal") return <Voice />
  return <Roll key={id} id={id} />
}
