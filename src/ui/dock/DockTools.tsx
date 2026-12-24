import { useLayoutEffect, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { useLayout } from "../workspace.ts"

// The tools of the open editor: in the header of the dock, next to its name, or
// in a row above the editor on a small screen, where the dock has no header.
export function DockTools({ children }: { children: ReactNode }) {
  const layout = useLayout()
  const [header, setHeader] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => setHeader(document.getElementById("dock-tools")), [layout])
  if (layout === "narrow") return <div className="dock-tools">{children}</div>
  return header && createPortal(children, header)
}
