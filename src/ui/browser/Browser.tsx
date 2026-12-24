import { Dialog } from "../controls.tsx"
import { useApp } from "../workspace.ts"

export default function Browser() {
  const { ui } = useApp()
  return (
    <Dialog title="Instruments" close={ui.close}>
      {null}
    </Dialog>
  )
}
