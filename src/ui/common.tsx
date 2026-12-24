import {
  useEffect,
  useRef,
  useSyncExternalStore,
  type ButtonHTMLAttributes,
  type ReactNode,
  type RefObject,
  type CSSProperties,
} from "react"
import { X, type LucideIcon } from "lucide-react"
import { instruments, type Instrument } from "../music/session.ts"
import type { Studio } from "../studio.ts"
import type { SoundGroup } from "./instruments.ts"

export type Panel =
  "examples" | "project" | "transport" | "mixer" | "download" | "history" | "record" | "help" | "volume"
export type Controls = { studio: Studio; show: (panel?: Panel) => void; active?: Panel }

// The studio is mutable, so a memoised component must draw only what it selects
// here and read the studio directly just in event handlers and frame loops.
// It then renders again exactly when one of the selected values changes.
export function useStudio<T extends object>(studio: Studio, select: (studio: Studio) => T): T {
  const last = useRef<T>(undefined)
  return useSyncExternalStore(studio.subscribe, () => {
    const next = select(studio)
    if (!last.current || !same(last.current, next)) last.current = next
    return last.current
  })
}
function same<T extends object>(a: T, b: T) {
  const keys = Object.keys(a) as (keyof T)[]
  return keys.length === Object.keys(b).length && keys.every((k) => k in b && Object.is(a[k], b[k]))
}

export function IconButton({
  icon: Icon,
  label,
  active,
  size = 18,
  children,
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  icon: LucideIcon
  label: string
  active?: boolean
  size?: number
}) {
  return (
    <button
      type="button"
      className={"icon " + className + (active ? " selected" : "")}
      title={label}
      aria-label={label}
      {...props}
    >
      <Icon size={size} strokeWidth={1.85} />
      {children}
    </button>
  )
}
export function Item({
  icon: Icon,
  title,
  detail,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { icon: LucideIcon; title: string; detail?: string }) {
  return (
    <button className="menu-item" type="button" {...rest}>
      <Icon size={18} />
      <span>
        <b>{title}</b>
        {detail && <small>{detail}</small>}
      </span>
      {children}
    </button>
  )
}
export function Sheet({
  title,
  show,
  children,
  footer,
  className = "",
  focus,
}: {
  title: string
  show: Controls["show"]
  children: ReactNode
  // Always in view, below the contents that scroll.
  footer?: ReactNode
  className?: string
  // Where to start typing. A touch keyboard would cover the sheet instead.
  focus?: RefObject<HTMLElement | null>
}) {
  const element = useRef<HTMLElement>(null)
  useEffect(() => {
    const prev = document.activeElement
    const start = matchMedia("(pointer: fine)").matches ? focus?.current : undefined
    ;(start ?? element.current)?.focus({ preventScroll: true })
    return () => {
      if (prev instanceof HTMLElement && prev.matches(":focus-visible")) prev.focus({ preventScroll: true })
    }
  }, [focus])
  return (
    <section
      ref={element}
      tabIndex={-1}
      role="dialog"
      aria-label={title}
      className={"sheet glass " + className}
    >
      <header>
        <h2>{title}</h2>
        <IconButton label="Close" icon={X} size={17} onClick={() => show()} />
      </header>
      <div className="contents">{children}</div>
      {footer && <footer>{footer}</footer>}
    </section>
  )
}

export function SoundOptions({ groups }: { groups: SoundGroup[] }) {
  const options = (sounds: Instrument[]) =>
    sounds.map((sound) => (
      <option key={sound} value={sound}>
        {instruments[sound]}
      </option>
    ))
  if (groups.length === 1) return options(groups[0][1])
  return groups.map(([name, sounds]) => (
    <optgroup key={name} label={name}>
      {options(sounds)}
    </optgroup>
  ))
}

export function Range({
  value,
  label,
  min = 0,
  max = 100,
  step = 1,
  change,
  color = "#fff",
  display,
}: {
  value: number
  label: string
  min?: number
  max?: number
  step?: number
  change: (n: number) => void
  color?: string
  display?: string
}) {
  const style = { "--track": color, "--progress": (100 * (value - min)) / (max - min) + "%" } as CSSProperties
  return (
    <input
      aria-label={label}
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      title={label + " · " + (display ?? value)}
      aria-valuetext={display}
      style={style}
      onChange={(e) => change(e.currentTarget.valueAsNumber)}
    />
  )
}

export function useFrame(render: (time: number) => void, fps = 30) {
  const latest = useRef(render)
  useEffect(() => {
    latest.current = render
  })
  useEffect(() => {
    let id = 0,
      timer = 0,
      last = -Infinity
    const period = 1000 / fps - 1
    const next = () => {
      id = requestAnimationFrame(draw)
    }
    // Sleep until shortly before a frame is due, so that a page at rest does
    // not wake up at every refresh.
    const draw = (time: number) => {
      const due = time - last >= period
      if (due) last = time
      timer = window.setTimeout(next, last + period - 7 - time)
      if (due) latest.current(time)
    }
    next()
    return () => {
      clearTimeout(timer)
      cancelAnimationFrame(id)
    }
  }, [fps])
}

export function Meter({ studio, count = 7 }: { studio: Studio; count?: number }) {
  const ref = useRef<HTMLSpanElement>(null)
  const levels = useRef<number[]>([])
  useFrame(() => {
    if (!ref.current) return
    const current = levels.current
    current.unshift(studio.recorder.level)
    current.length = Math.min(current.length, count)
    for (let i = 0; i < count; i++) {
      const bar = ref.current.children[i] as HTMLElement
      const value = current[i] ?? 0
      bar.style.transform = "scaleY(" + Math.max(0.09, value) + ")"
    }
  }, 26)
  return (
    <span aria-hidden="true" className="meter" ref={ref}>
      {Array.from({ length: count }, (_, i) => (
        <i key={i} />
      ))}
    </span>
  )
}
