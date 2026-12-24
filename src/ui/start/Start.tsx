import { useApp } from "../workspace.ts"
import { CommandBar } from "../shell/CommandBar.tsx"

export function Start() {
  const { ui } = useApp()
  return (
    <div className="start">
      <CommandBar large />
      <button onClick={() => ui.set({ begun: true })}>Empty studio</button>
    </div>
  )
}
