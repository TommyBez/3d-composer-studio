import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode, type CSSProperties } from "react"
import { X, type LucideIcon } from "lucide-react"
import type { Studio } from "../studio.ts"

export type Panel =
  | "examples"
  | "project"
  | "transport"
  | "mixer"
  | "download"
  | "history"
  | "record"
  | "help"
  | "models"
  | "volume"
export type Controls = { studio: Studio; show: (panel?: Panel) => void; active?: Panel }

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
  className = "",
}: {
  title: string
  show: Controls["show"]
  children: ReactNode
  className?: string
}) {
  const element = useRef<HTMLElement>(null)
  useEffect(() => {
    const prev = document.activeElement
    element.current?.focus({ preventScroll: true })
    return () => {
      if (prev instanceof HTMLElement && prev.matches(":focus-visible")) prev.focus({ preventScroll: true })
    }
  }, [])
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
        <IconButton label="Chiudi" icon={X} size={17} onClick={() => show()} />
      </header>
      <div className="contents">{children}</div>
    </section>
  )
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
      last = -Infinity
    const draw = (time: number) => {
      id = requestAnimationFrame(draw)
      if (time - last < 1000 / fps - 1) return
      last = time
      latest.current(time)
    }
    id = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(id)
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
