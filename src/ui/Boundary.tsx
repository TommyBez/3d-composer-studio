import { Component, lazy, type ComponentType, type ReactNode } from "react"
import { FileDown, RotateCcw } from "lucide-react"
import type { Studio } from "../studio.ts"
import { Button } from "./controls.tsx"

type Props = {
  children: ReactNode
  // What stands in for the part that failed, with the way to try again.
  fallback?: (again: () => void) => ReactNode
  failed?: () => void
}

// Keeps an error inside the part of the page where it happened: without this
// a single one would leave the whole page empty.
export class Boundary extends Component<Props, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch() {
    for (const forget of missing) forget()
    missing.clear()
    this.props.failed?.()
  }
  private again = () => this.setState({ failed: false })
  render() {
    return this.state.failed ? this.props.fallback?.(this.again) : this.props.children
  }
}

// A part of the page that is loaded when it is needed. One that does not arrive
// is asked for again the next time, and only after the error has been seen: until
// then the page would go on asking.
const missing = new Set<() => void>()
export function later(load: () => Promise<{ default: ComponentType }>) {
  let Loaded: ComponentType | undefined
  return function Later() {
    Loaded ??= lazy(() =>
      load().catch((error) => {
        missing.add(() => (Loaded = undefined))
        throw error
      }),
    )
    return <Loaded />
  }
}

export function PanelFault({ again }: { again: () => void }) {
  return (
    <div className="fault" role="alert">
      <p>This panel ran into a problem. The song goes on.</p>
      <Button icon={RotateCcw} onClick={again}>
        Open it again
      </Button>
    </div>
  )
}

export function PageFault({ studio }: { studio: Studio }) {
  return (
    <main className="fault page" role="alert">
      <h1>The studio ran into a problem</h1>
      <p>Your song is kept in this browser. Reload the page to go on, or save a copy of it first.</p>
      <div>
        <Button icon={RotateCcw} kind="primary" onClick={() => location.reload()}>
          Reload the studio
        </Button>
        <Button icon={FileDown} onClick={() => void studio.export("project")}>
          Save a copy to disk
        </Button>
      </div>
    </main>
  )
}
