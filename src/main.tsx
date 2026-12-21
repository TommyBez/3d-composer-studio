import "@fontsource-variable/manrope"
import "@fontsource/ibm-plex-mono/latin-500.css"
import "./ui/studio.css"
import "./ui/panels.css"
import { createRoot } from "react-dom/client"
import { App } from "./ui/App.tsx"
import { loadProject } from "./music/project.ts"
import { Studio } from "./studio.ts"

let invalid = false
const previous = await loadProject().catch(() => {
  invalid = true
  return undefined
})
const studio = new Studio(previous)
const root = createRoot(document.getElementById("root")!)
root.render(<App studio={studio} />)
if (invalid) studio.error("Non ho potuto caricare il progetto salvato.")
if (import.meta.hot)
  import.meta.hot.dispose(() => {
    root.unmount()
    studio.dispose()
  })
