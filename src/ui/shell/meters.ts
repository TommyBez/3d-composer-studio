import { useEffect } from "react"
import { useApp } from "../workspace.ts"

// Asks the engine to measure for as long as a meter is on the page and moving.
export function useMeters(active: boolean) {
  const { studio } = useApp()
  useEffect(() => (active ? studio.engine.watch() : undefined), [studio, active])
}
