import { Dialog } from "../controls.tsx"
import { useApp } from "../workspace.ts"

export default function Library() {
  const { ui } = useApp()
  return (
    <Dialog title="Songs" close={ui.close}>
      {null}
    </Dialog>
  )
}
