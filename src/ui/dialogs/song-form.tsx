import type { KeyboardEvent, ReactNode } from "react"
import { Minus, Plus } from "lucide-react"
import { clamp } from "../../music/theory.ts"
import { IconButton, NumberField } from "../controls.tsx"
import "./song-form.css"

// Names in a column, controls in the other, and under them what they mean.
export function Row({ name, hint, children }: { name: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="form-row">
      <span className="form-name">{name}</span>
      <div className="form-controls">{children}</div>
      {hint && <p className="form-hint">{hint}</p>}
    </div>
  )
}

// Escape first leaves the field somebody is typing in, and only then the window.
export function leaveField(e: KeyboardEvent) {
  if (e.key === "Escape" && (e.target as HTMLElement).matches("input:not([type=range])")) e.preventDefault()
}

// A number between two buttons that move it by one.
export function Stepper({
  label,
  less,
  more,
  value,
  min,
  max,
  unit,
  change,
  disabled,
  className = "",
}: {
  label: string
  // What the two buttons do to the music.
  less: string
  more: string
  value: number
  min: number
  max: number
  unit?: string
  change: (value: number) => void
  disabled?: boolean
  className?: string
}) {
  const move = (step: number) => change(clamp(value + step, min, max))
  return (
    <div className={"form-stepper " + className}>
      <IconButton
        icon={Minus}
        size={15}
        label={less}
        disabled={disabled || value <= min}
        onClick={() => move(-1)}
      />
      <NumberField
        label={label}
        unit={unit}
        value={value}
        min={min}
        max={max}
        change={change}
        disabled={disabled}
      />
      <IconButton
        icon={Plus}
        size={15}
        label={more}
        disabled={disabled || value >= max}
        onClick={() => move(1)}
      />
    </div>
  )
}
