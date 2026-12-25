import { previous } from "./first.ts"
import "@fontsource-variable/manrope"
import "@fontsource/ibm-plex-mono/latin-500.css"
import "./ui/tokens.css"
import "./ui/controls.css"
import { createRoot } from "react-dom/client"
import { Hands } from "./hands/hands.ts"
import { App } from "./ui/App.tsx"
import { fetchParts } from "./ui/Boundary.tsx"
import { Workspace } from "./ui/workspace.ts"
import { Held, loadProject } from "./music/library.ts"
import { Studio } from "./studio.ts"

let problem = ""
const project = await previous.catch((error) => {
  problem = error instanceof Held ? error.message : "The saved project could not be loaded."
  // The songs come as soon as the other tab is closed.
  if (error instanceof Held)
    void loadProject(undefined, { wait: true }).then((project) => {
      if (project?.id && studio.isNew) void studio.open(project.id)
    })
  return undefined
})
const studio = new Studio(project)
const hands = new Hands(studio)
const root = createRoot(document.getElementById("root")!)
root.render(<App studio={studio} ui={new Workspace()} hands={hands} />)
if (problem) studio.error(problem)
// Once the page is there: the desk, for the first sound, and the other parts of
// the interface.
const idle = window.requestIdleCallback ?? ((run: () => void) => window.setTimeout(run, 200))
idle(() => {
  studio.engine.prepare()
  void fetchParts()
})
if (import.meta.hot)
  import.meta.hot.dispose(() => {
    root.unmount()
    hands.dispose()
    studio.dispose()
  })
