import "@fontsource-variable/manrope"
import "@fontsource/ibm-plex-mono/latin-500.css"
import "./ui/tokens.css"
import "./ui/controls.css"
import { createRoot } from "react-dom/client"
import { Hands } from "./hands/hands.ts"
import { App } from "./ui/App.tsx"
import { Workspace } from "./ui/workspace.ts"
import { loadProject } from "./music/library.ts"
import { Studio } from "./studio.ts"

let invalid = false
const previous = await loadProject().catch(() => {
  invalid = true
  return undefined
})
const studio = new Studio(previous)
const hands = new Hands(studio)
const root = createRoot(document.getElementById("root")!)
root.render(<App studio={studio} ui={new Workspace()} hands={hands} />)
if (invalid) studio.error("The saved project could not be loaded.")
if (import.meta.hot)
  import.meta.hot.dispose(() => {
    root.unmount()
    hands.dispose()
    studio.dispose()
  })
