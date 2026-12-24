import { memo } from "react"
import {
  BoxSelect,
  ClipboardPaste,
  Copy,
  CopyPlus,
  Dices,
  Ellipsis,
  Eraser,
  Magnet,
  MoveDown,
  MoveUp,
  Pencil,
  RotateCcw,
  Rows3,
  Scissors,
  Trash2,
  ZoomIn,
  ZoomOut,
} from "lucide-react"
import { instruments, isPitched, roleOf, trackName, type TrackId } from "../../../music/session.ts"
import {
  Button,
  IconButton,
  Menu,
  MenuItem,
  NumberField,
  Popover,
  Segmented,
  Select,
} from "../../controls.tsx"
import { trackColor } from "../../instruments.ts"
import { useApp, useStore } from "../../workspace.ts"
import { DockTools } from "../DockTools.tsx"
import { grids, type Grid } from "./editing.ts"
import { editorOf, type Tool } from "./editor.ts"

const tools = [
  { value: "draw", name: <Pencil size={14} />, label: "Draw", keys: "B" },
  { value: "select", name: <BoxSelect size={14} />, label: "Select", keys: "B" },
] satisfies { value: Tool; [key: string]: unknown }[]

const coarse = matchMedia("(pointer: coarse)")

// Which track is open. On a small screen this is also the way to the others.
export function TrackPicker({ id }: { id: TrackId }) {
  const { studio: s } = useApp()
  const { song, tracks } = useStore(s, (s) => ({ song: s.song, tracks: s.tracks }))
  return (
    <span className="notes-track" style={{ "--accent": trackColor(id) } as React.CSSProperties}>
      <Select label="Track to edit" value={id} onChange={(e) => s.select(e.target.value as TrackId)}>
        {tracks.map((id) => (
          <option key={id} value={id}>
            {trackName(id, song) + " · " + instruments[song.tracks[id].instrument]}
          </option>
        ))}
      </Select>
    </span>
  )
}

export const Tools = memo(function Tools({
  id,
  zoom,
  wider,
  closer,
}: {
  id: TrackId
  zoom: (factor: number) => void
  // Whether there is something to see farther away, and nearer.
  wider: boolean
  closer: boolean
}) {
  const { studio: s } = useApp()
  const editor = editorOf(s)
  const { name, written, figure, locked } = useStore(s, (s) => {
    const track = s.song.tracks[id]
    return {
      name: trackName(id, s.song),
      written: !!track?.notes,
      figure: !!(track?.figure || track?.pattern),
      locked: s.locked,
    }
  })
  const { tool, grid, allPieces, some, any, loose, clip, level } = useStore(editor, (editor) => ({
    tool: editor.tool,
    grid: editor.grid,
    allPieces: editor.allPieces,
    some: editor.selected.size > 0,
    any: editor.notes.length > 0,
    loose: editor.canQuantize,
    clip: !!editor.clip,
    level: editor.selected.size ? Math.round(editor.level) : 0,
  }))
  const pitched = isPitched(id)
  const kit = roleOf(id) === "drums"
  const automatic = () => s.track(id, { notes: undefined })
  const pieces = () => editor.set({ allPieces: !allPieces })
  const piecesName = allPieces ? "Fewer pieces" : "All pieces"
  const quantizeTip = loose
    ? "Move the notes to the nearest line of the grid"
    : any
      ? "The notes are already on the grid"
      : "There are no notes yet"
  return (
    <DockTools>
      <div className={"notes-tools" + (kit ? " kit" : "")}>
        <TrackPicker id={id} />
        <Segmented label="Tool" value={tool} options={tools} change={(tool) => editor.set({ tool })} />
        <span className={"notes-grid" + (grid.length > 4 ? " long" : "")}>
          <Magnet size={13} aria-hidden="true" />
          <Select
            label="Grid"
            data-tip="Where notes fall"
            value={grid}
            onChange={(e) => {
              const grid = e.target.value as Grid
              editor.set({ grid, length: 1 / grids[grid] })
            }}
          >
            {Object.keys(grids).map((name) => (
              <option key={name}>{name}</option>
            ))}
          </Select>
        </span>
        <Button className="quantize" tip={quantizeTip} disabled={!loose || locked} onClick={editor.quantize}>
          Quantize
        </Button>
        {kit && (
          <Button className="pieces-toggle" onClick={pieces}>
            {piecesName}
          </Button>
        )}
        <Popover
          menu
          label="Notes menu"
          side="bottom-end"
          button={(props) => <IconButton icon={Ellipsis} label="More for the notes" {...props} />}
        >
          {(close) => {
            const run = (action: () => unknown) => () => {
              close()
              action()
            }
            return (
              <Menu label="Notes">
                <MenuItem icon={BoxSelect} keys="Mod+A" disabled={!any} onClick={run(editor.selectAll)}>
                  Select all
                </MenuItem>
                <MenuItem icon={Copy} keys="Mod+C" disabled={!some} onClick={run(() => editor.copy())}>
                  Copy
                </MenuItem>
                <MenuItem
                  icon={Scissors}
                  keys="Mod+X"
                  disabled={!some || locked}
                  onClick={run(() => editor.cut())}
                >
                  Cut
                </MenuItem>
                <MenuItem
                  icon={ClipboardPaste}
                  keys="Mod+V"
                  disabled={!clip || locked}
                  onClick={run(() => editor.paste())}
                >
                  Paste
                </MenuItem>
                <MenuItem
                  icon={CopyPlus}
                  keys="Mod+D"
                  disabled={!some || locked}
                  onClick={run(editor.duplicate)}
                >
                  Duplicate
                </MenuItem>
                <hr />
                <MenuItem icon={Magnet} keys="Q" disabled={!loose || locked} onClick={run(editor.quantize)}>
                  Quantize to {grid}
                </MenuItem>
                {pitched && (
                  <>
                    <MenuItem
                      icon={MoveUp}
                      keys="Shift+↑"
                      disabled={!any || locked}
                      onClick={run(() => editor.octave(1))}
                    >
                      Octave up
                    </MenuItem>
                    <MenuItem
                      icon={MoveDown}
                      keys="Shift+↓"
                      disabled={!any || locked}
                      onClick={run(() => editor.octave(-1))}
                    >
                      Octave down
                    </MenuItem>
                  </>
                )}
                <MenuItem icon={Dices} disabled={!any || locked} onClick={run(editor.humanize)}>
                  Humanize velocities
                </MenuItem>
                <hr />
                {kit && (
                  <MenuItem icon={Rows3} onClick={run(pieces)}>
                    {piecesName}
                  </MenuItem>
                )}
                {coarse.matches && (
                  <>
                    <MenuItem icon={ZoomIn} disabled={!closer} onClick={run(() => zoom(1.6))}>
                      Zoom in
                    </MenuItem>
                    <MenuItem icon={ZoomOut} disabled={!wider} onClick={run(() => zoom(1 / 1.6))}>
                      Zoom out
                    </MenuItem>
                  </>
                )}
                {(kit || coarse.matches) && <hr />}
                <MenuItem
                  icon={Trash2}
                  keys="⌫"
                  disabled={!some || locked}
                  onClick={run(() => editor.remove())}
                >
                  Delete selection
                </MenuItem>
                {(written || figure) && (
                  <MenuItem icon={RotateCcw} disabled={locked} onClick={run(automatic)}>
                    Back to automatic
                  </MenuItem>
                )}
                <MenuItem icon={Eraser} danger disabled={!any || locked} onClick={run(editor.clear)}>
                  Clear the part
                </MenuItem>
              </Menu>
            )
          }}
        </Popover>
        {some && (
          <span className="notes-velocity" data-tip="How hard the selected notes are played">
            <span className="caption">Velocity</span>
            <NumberField
              label="Velocity"
              value={level}
              min={1}
              max={127}
              disabled={locked}
              change={editor.setLevel}
            />
          </span>
        )}
        <span className="notes-state">
          <span>
            {written ? "Written by hand" : figure ? "Follows the chords" : "Follows chords and style"}
          </span>
          {written && (
            <Button
              kind="plain"
              icon={RotateCcw}
              aria-label={name + " back to automatic"}
              tip="Let the part follow chords and style again"
              disabled={locked}
              onClick={automatic}
            >
              Automatic
            </Button>
          )}
        </span>
        <span className="notes-zoom">
          <IconButton
            icon={ZoomOut}
            size={14}
            className="small"
            label="Zoom the notes out"
            disabled={!wider}
            onClick={() => zoom(1 / 1.6)}
          />
          <IconButton
            icon={ZoomIn}
            size={14}
            className="small"
            label="Zoom the notes in"
            disabled={!closer}
            onClick={() => zoom(1.6)}
          />
        </span>
      </div>
    </DockTools>
  )
})
