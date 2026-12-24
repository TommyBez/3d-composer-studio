import { useRef, type KeyboardEvent, type ReactNode } from "react"
import type { LucideIcon } from "lucide-react"

export type Choice<T extends string> = {
  value: T
  name: string
  // What it is for, in a few words.
  detail?: string
  figure?: string
  icon?: LucideIcon
  picture?: ReactNode
  // Why it cannot be chosen now.
  refused?: string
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
  const group = useRef<HTMLDivElement>(null)
  function walk(e: KeyboardEvent) {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    const count = options.length
    let next = options.findIndex((option) => option.value === value)
    do next = (next + step + count) % count
    while (options[next].refused && options[next].value !== value)
    change(options[next].value)
    ;(group.current?.children[next] as HTMLElement | undefined)?.focus()
  }
  return (
    <div
      ref={group}
      role="radiogroup"
      aria-label={label}
      className={"export-choices " + className}
      style={{ "--count": options.length } as object}
      onKeyDown={walk}
    >
      {options.map(({ value: own, name, detail, figure, icon: Icon, picture, refused }) => (
        <button
          key={own}
          type="button"
          role="radio"
          aria-checked={own === value}
          disabled={!!refused}
          data-tip={refused}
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
