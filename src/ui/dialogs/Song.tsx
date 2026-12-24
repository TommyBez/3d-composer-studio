import { Dialog } from "../controls.tsx"
import { useApp } from "../workspace.ts"

export default function Song() {
  const { ui } = useApp()
  return (
    <Dialog title="Song" close={ui.close}>
      {null}
    </Dialog>
  )
}
