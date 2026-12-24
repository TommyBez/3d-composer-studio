import { Dialog } from "../controls.tsx"
import { useApp } from "../workspace.ts"

export default function Record() {
  const { ui } = useApp()
  return (
    <Dialog title="Record" close={ui.close}>
      {null}
    </Dialog>
  )
}
