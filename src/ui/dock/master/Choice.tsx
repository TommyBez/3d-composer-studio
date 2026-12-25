import { useRef, type KeyboardEvent } from "react"

// One of a few, all of them in view. The arrows walk through them, and when
// none is chosen the first can still be reached.
export function Choice<T extends string | number>({
  label,
  value,
  options,
  change,
  disabled,
}: {
  label: string
  value: T | undefined
  options: readonly { value: T; name: string; tip?: string }[]
  change: (value: T) => void
  disabled: boolean
}) {
  const group = useRef<HTMLDivElement>(null)
  const at = options.findIndex((option) => option.value === value)
  // What is already chosen would only be one more step to undo.
  const choose = (next: T) => next !== value && change(next)
  function walk(e: KeyboardEvent) {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    const next = (Math.max(at, 0) + step + options.length) % options.length
    choose(options[next].value)
    ;(group.current!.children[next] as HTMLElement).focus()
  }
  return (
    <div ref={group} role="radiogroup" aria-label={label} className="choice" onKeyDown={walk}>
      {options.map((option, i) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          className="toggle"
          aria-checked={i === at}
          tabIndex={i === Math.max(at, 0) ? 0 : -1}
          data-tip={option.tip}
          disabled={disabled}
          onClick={() => choose(option.value)}
        >
          {option.name}
        </button>
      ))}
    </div>
  )
}
