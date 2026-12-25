import { memo, useMemo } from "react"
import { ChevronLeft } from "lucide-react"
import { Button } from "../../controls.tsx"
import { useApp, useLayout } from "../../workspace.ts"
import { DockTools } from "../DockTools.tsx"
import { deskKeys, useAtOnce } from "../mixer/desk.ts"
import { Finish } from "./Finish.tsx"
import { Loudness } from "./Loudness.tsx"
import { Space } from "./Space.tsx"
import { Spectrum } from "./Spectrum.tsx"
import "./master.css"

export default memo(function Master() {
  return useAtOnce() && <Finishing />
})

// The finishing of the song: its character, tone, loudness and rooms.
function Finishing() {
  const { studio: s, ui } = useApp()
  const layout = useLayout()
  const keys = useMemo(() => deskKeys(s), [s])
  return (
    <>
      {layout === "narrow" && (
        <DockTools>
          <Button
            icon={ChevronLeft}
            kind="plain"
            aria-label="Back to the mixer"
            onClick={() => ui.set({ dock: "mixer" })}
          >
            Mixer
          </Button>
          <h2 className="master-title">Master</h2>
        </DockTools>
      )}
      <div className="master" onKeyDown={keys}>
        <div className="master-page">
          <Finish />
          <Spectrum />
          <Loudness />
          <Space />
        </div>
      </div>
    </>
  )
}
