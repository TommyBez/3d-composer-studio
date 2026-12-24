import type { PointerEvent as Press } from "react"

export type Drag = {
  move: (dx: number, dy: number, event: PointerEvent) => void
  end?: (event: PointerEvent, cancelled: boolean) => void
}
// Follows a pointer from the press that `event` is until its release, wherever
// it goes. The distances are from the first point.
export function drag(event: Press, { move, end }: Drag) {
  const element = event.currentTarget
  const { clientX, clientY, pointerId } = event
  element.setPointerCapture(pointerId)
  const controller = new AbortController()
  const { signal } = controller
  const listen = (name: string, handle: (e: PointerEvent) => void) =>
    element.addEventListener(
      name,
      (e) => {
        if ((e as PointerEvent).pointerId === pointerId) handle(e as PointerEvent)
      },
      { signal },
    )
  const finish = (cancelled: boolean) => (e: PointerEvent) => {
    controller.abort()
    end?.(e, cancelled)
  }
  listen("pointermove", (e) => move(e.clientX - clientX, e.clientY - clientY, e))
  listen("pointerup", finish(false))
  listen("pointercancel", finish(true))
  listen("lostpointercapture", finish(true))
}
