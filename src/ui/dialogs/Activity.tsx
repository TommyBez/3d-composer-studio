import { Dialog } from "../controls.tsx"
import { useApp } from "../workspace.ts"

export default function Activity() {
  const { ui } = useApp()
  return (
    <Dialog title="Activity" close={ui.close}>
      {null}
    </Dialog>
  )
}
