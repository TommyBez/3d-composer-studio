import { Dialog } from "../controls.tsx"
import { useApp } from "../workspace.ts"

export default function Export() {
  const { ui } = useApp()
  return (
    <Dialog title="Export" close={ui.close}>
      {null}
    </Dialog>
  )
}
