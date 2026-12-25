import type { ReactNode } from "react"
import type { LucideIcon } from "lucide-react"
import { walkRadios } from "../controls.tsx"

export type Choice<T extends string> = {
  value: T
  name: string
  // What it is for, in a few words.
  detail?: string
  figure?: string
  icon?: LucideIcon
  picture?: ReactNode
}

// One of a few, each of which says what it is for.
export function Choices<T extends string>({
  label,
  value,
  options,
  change,
  className = "",
}: {
  label: string
  value: T
  options: readonly Choice<T>[]
  change: (value: T) => void
  className?: string
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={"export-choices " + className}
      style={{ "--count": options.length } as object}
      onKeyDown={walkRadios(
        options.map((option) => option.value),
        value,
        change,
      )}
    >
      {options.map(({ value: own, name, detail, figure, icon: Icon, picture }) => (
        <button
          key={own}
          type="button"
          role="radio"
          aria-checked={own === value}
          tabIndex={own === value ? 0 : -1}
          onClick={() => change(own)}
        >
          {Icon && <Icon size={18} strokeWidth={1.8} />}
          {picture}
          <span>
            <b>{name}</b>
            {figure && <em className="digits">{figure}</em>}
            {detail && <small>{detail}</small>}
          </span>
        </button>
      ))}
    </div>
  )
}
