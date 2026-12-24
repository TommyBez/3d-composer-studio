import { memo, useEffect, useRef } from "react"
import { AudioLines, FileMusic } from "lucide-react"
import { useApp } from "../workspace.ts"

// A file can be dropped anywhere, over a window too. Without this the browser
// would leave the studio to show it.
export const DropArea = memo(function DropArea() {
  const { studio: s, ui } = useApp()
  const area = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const show = (open: boolean) => area.current?.togglePopover(open)
    const carriesFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files")
    function over(e: DragEvent) {
      if (!carriesFiles(e)) return
      e.preventDefault()
      e.dataTransfer!.dropEffect = s.locked ? "none" : "copy"
      show(!s.locked)
    }
    // Nothing is entered when the pointer leaves the window.
    const leave = (e: DragEvent) => e.relatedTarget || show(false)
    function drop(e: DragEvent) {
      if (!carriesFiles(e)) return
      e.preventDefault()
      show(false)
      const [file] = e.dataTransfer!.files
      if (!file || s.locked) return
      ui.close()
      void s.openFile(file)
    }
    window.addEventListener("dragover", over)
    window.addEventListener("dragleave", leave)
    window.addEventListener("drop", drop)
    return () => {
      window.removeEventListener("dragover", over)
      window.removeEventListener("dragleave", leave)
      window.removeEventListener("drop", drop)
    }
  }, [s, ui])
  return (
    <div ref={area} popover="manual" className="drop-area" role="status">
      <div>
        <strong>Drop it to open it</strong>
        <p>
          <FileMusic size={16} aria-hidden="true" />A project or a MIDI file becomes the song
        </p>
        <p>
          <AudioLines size={16} aria-hidden="true" />A WAV or MP3 becomes the voice
        </p>
      </div>
    </div>
  )
})
