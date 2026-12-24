import { Dialog } from "../controls.tsx"
import { useApp } from "../workspace.ts"

export default function Help() {
  const { ui } = useApp()
  return (
    <Dialog title="Help" close={ui.close}>
      {null}
    </Dialog>
  )
}
