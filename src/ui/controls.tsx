import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type SelectHTMLAttributes,
} from "react"
import { ChevronDown, X, type LucideIcon } from "lucide-react"
import { clamp } from "../music/theory.ts"
import { useFrames } from "./frames.ts"
import { meterHeight, showPercent } from "./levels.ts"
import { drag } from "./pointer.ts"

type Native = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children">

/* Buttons */

export function Button({
  icon: Icon,
  kind = "soft",
  keys,
  tip,
  children,
  className = "",
  ...props
}: Native & {
  icon?: LucideIcon
  kind?: "soft" | "primary" | "plain" | "danger"
  keys?: string
  tip?: string
  children: ReactNode
}) {
  return (
    <button
      type="button"
      className={"button " + kind + " " + className}
      data-tip={tip}
      data-keys={keys}
      aria-keyshortcuts={keys}
      {...props}
    >
      {Icon && <Icon size={15} strokeWidth={2} />}
      {children}
    </button>
  )
}

export function IconButton({
  icon: Icon,
  label,
  keys,
  active,
  size = 17,
  className = "",
  ...props
}: Native & { icon: LucideIcon; label: string; keys?: string; active?: boolean; size?: number }) {
  return (
    <button
      type="button"
      className={"icon-button " + className + (active ? " active" : "")}
      aria-label={label}
      aria-keyshortcuts={keys}
      data-tip={label}
      data-keys={keys}
      {...props}
    >
      <Icon size={size} strokeWidth={1.9} />
    </button>
  )
}

// A letter that stays lit: mute, solo and the like.
export function Lamp({
  on,
  label,
  tone,
  children,
  className = "",
  ...props
}: Native & { on: boolean; label: string; tone?: "solo" | "mute" | "record"; children: ReactNode }) {
  return (
    <button
      type="button"
      className={"lamp " + (tone ?? "") + " " + className}
      aria-pressed={on}
      aria-label={label}
      data-tip={label}
      {...props}
    >
      {children}
    </button>
  )
}

// A word that is on or off.
export function Toggle({
  on,
  children,
  className = "",
  ...props
}: Native & { on: boolean; children: ReactNode }) {
  return (
    <button type="button" className={"toggle " + className} aria-pressed={on} {...props}>
      {children}
    </button>
  )
}

export function Segmented<T extends string>({
  label,
  value,
  options,
  change,
  className = "",
}: {
  label: string
  value: T
  options: readonly { value: T; name: ReactNode; label?: string; keys?: string }[]
  change: (value: T) => void
  className?: string
}) {
  const group = useRef<HTMLDivElement>(null)
  function walk(e: KeyboardEvent) {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    const at = options.findIndex((option) => option.value === value)
    const next = (at + step + options.length) % options.length
    change(options[next].value)
    ;(group.current?.children[next] as HTMLElement | undefined)?.focus()
  }
  return (
    <div
      ref={group}
      role="radiogroup"
      aria-label={label}
      className={"segmented " + className}
      onKeyDown={walk}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          aria-label={option.label}
          data-tip={option.label}
          data-keys={option.keys}
          tabIndex={option.value === value ? 0 : -1}
          onClick={() => change(option.value)}
        >
          {option.name}
        </button>
      ))}
    </div>
  )
}

export function Select({
  label,
  className = "",
  children,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & { label: string }) {
  return (
    <span className={"select " + className}>
      <select aria-label={label} {...props}>
        {children}
      </select>
      <ChevronDown size={13} aria-hidden="true" />
    </span>
  )
}

export const Keys = ({ children }: { children: string }) => (
  <kbd className="keys" aria-hidden="true">
    {children}
  </kbd>
)

/* Values */

type Value = {
  // The accessible name, unique on the page: "Piano reverb".
  label: string
  value: number
  change: (value: number) => void
  min?: number
  max?: number
  // Where a double click returns, and where the coloured part starts from.
  neutral?: number
  step?: number
  show?: (value: number) => string
  disabled?: boolean
}

// The native input under every drawn control keeps keyboard, screen readers
// and touch exploration working as everybody expects.
function useValue({ value, change, min = 0, max = 1, neutral, step = 0.01, show = showPercent }: Value) {
  const latest = useRef(value)
  useLayoutEffect(() => {
    latest.current = value
  })
  const steps = Math.round((max - min) / step)
  function set(next: number) {
    const fixed = min + Math.round((clamp(next, min, max) - min) / step) * step
    const clean = +fixed.toFixed(6)
    if (clean !== latest.current) {
      latest.current = clean
      change(clean)
    }
  }
  return {
    latest,
    set,
    part: clamp((value - min) / (max - min), 0, 1),
    text: show(value),
    reset: () => neutral !== undefined && set(neutral),
    input: {
      type: "range",
      min: 0,
      max: steps,
      step: 1,
      value: Math.round((value - min) / step),
      "aria-valuetext": show(value),
      onChange: (e: { currentTarget: HTMLInputElement }) => set(min + e.currentTarget.valueAsNumber * step),
    } as const,
  }
}

export function Knob({
  name,
  size = 34,
  className = "",
  ...value
}: Value & { name?: string; size?: number; className?: string }) {
  const { min = 0, max = 1, neutral, disabled, label } = value
  const { latest, set, part, text, reset, input } = useValue(value)
  const [turning, setTurning] = useState(false)
  const origin = neutral === undefined ? 0 : (neutral - min) / (max - min)
  function press(e: PointerEvent) {
    if (disabled || e.button) return
    e.currentTarget.querySelector("input")?.focus({ preventScroll: true })
    let from = latest.current
    let lastY = 0
    setTurning(true)
    drag(e, {
      // Each step adds to the last, so that Shift slows down what follows.
      move(_, dy, { shiftKey }) {
        from = clamp(from + ((lastY - dy) * (max - min) * (shiftKey ? 0.2 : 1)) / 150, min, max)
        lastY = dy
        set(from)
      },
      end: () => setTurning(false),
    })
  }
  return (
    <label
      className={"knob " + className + (turning ? " turning" : "") + (disabled ? " disabled" : "")}
      style={{ "--size": size + "px" } as CSSProperties}
      onPointerDown={press}
      onDoubleClick={reset}
      onClick={(e) => e.preventDefault()}
    >
      <input aria-label={label} className="unseen" disabled={disabled} {...input} />
      <svg viewBox="0 0 40 40" aria-hidden="true">
        <circle className="rail" cx="20" cy="20" r="17" pathLength="360" strokeDasharray="270 360" />
        <circle
          className="arc"
          cx="20"
          cy="20"
          r="17"
          pathLength="360"
          strokeDasharray={`0 ${Math.min(origin, part) * 270} ${Math.abs(part - origin) * 270} 720`}
        />
        <circle className="cap" cx="20" cy="20" r="12.5" />
        <path className="mark" d="M20 9.5v6.5" transform={`rotate(${part * 270 - 135} 20 20)`} />
      </svg>
      {name && (
        <span className="under">
          <span className="name">{name}</span>
          <span className="value digits" aria-hidden="true">
            {text}
          </span>
        </span>
      )}
    </label>
  )
}

export function Slider({ name, className = "", ...value }: Value & { name?: string; className?: string }) {
  const { min = 0, max = 1, neutral, disabled, label } = value
  const { part, text, reset, input } = useValue(value)
  const origin = neutral === undefined ? 0 : (neutral - min) / (max - min)
  const style = { "--from": Math.min(origin, part), "--to": Math.max(origin, part) } as CSSProperties
  const field = (
    <input
      aria-label={label}
      className={"slider " + (name ? "" : className)}
      disabled={disabled}
      style={style}
      onDoubleClick={reset}
      {...input}
    />
  )
  if (!name) return field
  return (
    <label className={"slider-row " + className}>
      <span className="name">{name}</span>
      {field}
      <span className="digits value" aria-hidden="true">
        {text}
      </span>
    </label>
  )
}

// A number that one types, drags up and down or steps with the arrows.
export function NumberField({
  label,
  value,
  change,
  min,
  max,
  unit,
  className = "",
  disabled,
}: {
  label: string
  value: number
  change: (value: number) => void
  min: number
  max: number
  unit?: string
  className?: string
  disabled?: boolean
}) {
  const [text, setText] = useState(String(value))
  const typing = useRef(false)
  useEffect(() => {
    if (!typing.current) setText(String(value))
  }, [value])
  const set = (n: number) => {
    const next = Number.isFinite(n) ? clamp(Math.round(n), min, max) : value
    setText(String(next))
    if (next !== value) change(next)
  }
  return (
    <label
      className={"number-field " + className}
      onPointerDown={(e) => {
        const input = e.currentTarget.querySelector("input")!
        if (disabled || e.button || document.activeElement === input) return
        // A press alone starts typing; a movement turns the number instead.
        e.preventDefault()
        let moved = false
        drag(e, {
          move(_, dy, { shiftKey }) {
            if (!moved && Math.abs(dy) < 4) return
            moved = true
            set(value - dy / (shiftKey ? 12 : 3))
          },
          end: (_, cancelled) => {
            if (moved || cancelled) return
            input.focus()
            input.select()
          },
        })
      }}
    >
      <input
        aria-label={label}
        role="spinbutton"
        aria-valuenow={value}
        aria-valuemin={min}
        aria-valuemax={max}
        inputMode="numeric"
        autoComplete="off"
        className="digits"
        disabled={disabled}
        value={text}
        size={Math.max(2, String(max).length)}
        onFocus={() => (typing.current = true)}
        onBlur={() => {
          typing.current = false
          set(text.trim() ? +text : value)
        }}
        onChange={(e) => setText(e.target.value.replace(/[^\d]/g, "").slice(0, 4))}
        onKeyDown={(e) => {
          const step = { ArrowUp: 1, ArrowDown: -1, PageUp: 10, PageDown: -10 }[e.key]
          if (step) {
            e.preventDefault()
            set(value + step)
          } else if (e.key === "Enter") e.currentTarget.blur()
          else if (e.key === "Escape") {
            e.stopPropagation()
            setText(String(value))
            typing.current = false
            requestAnimationFrame(() => (document.activeElement as HTMLElement | null)?.blur())
          }
        }}
      />
      {unit && <span className="caption">{unit}</span>}
    </label>
  )
}

/* Levels */

// `read` returns dB. The bar rises at once and falls 24 dB a second, with a line
// on the highest peak of the last second and a half.
export function LevelMeter({
  read,
  active,
  className = "",
}: {
  read: () => number
  active: boolean
  className?: string
}) {
  const element = useRef<HTMLSpanElement>(null)
  const state = useRef({ level: -90, peak: -90, held: 0, shown: "" })
  useFrames((now, elapsed) => {
    const own = state.current
    const db = active ? read() : -90
    own.level = Math.max(db > -90 ? db : -90, own.level - (24 * elapsed) / 1000)
    if (own.level >= own.peak || now - own.held > 1500) {
      if (own.level >= own.peak) own.held = now
      own.peak = Math.max(own.level, own.peak - (24 * elapsed) / 1000)
    }
    const height = meterHeight(own.level)
    const peak = meterHeight(own.peak)
    const shown = height.toFixed(3) + " " + peak.toFixed(3)
    if (shown !== own.shown && element.current) {
      own.shown = shown
      element.current.style.setProperty("--level", height.toFixed(3))
      element.current.style.setProperty("--peak", peak.toFixed(3))
      element.current.classList.toggle("over", own.peak > -0.1)
    }
    return peak > 0
  }, active)
  return <span ref={element} className={"level " + className} aria-hidden="true" />
}

/* Layers */

const Anchor = (name: string) => ({ anchorName: name }) as CSSProperties
const Anchored = (name: string) => ({ positionAnchor: name }) as CSSProperties

// A panel next to the button that opens it. Escape, or a press elsewhere,
// closes it; `children` exists only while it is open.
export function Popover({
  button,
  label,
  children,
  side = "bottom",
  className = "",
}: {
  button: (props: {
    popoverTarget: string
    style: CSSProperties
    "aria-expanded": boolean
    "aria-haspopup": "dialog"
  }) => ReactNode
  label: string
  children: ReactNode | ((close: () => void) => ReactNode)
  side?: "bottom" | "bottom-end" | "top" | "top-end" | "right"
  className?: string
}) {
  const id = "p" + useId().replace(/[^\w]/g, "")
  const panel = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const close = () => panel.current?.hidePopover()
  return (
    <>
      {button({
        popoverTarget: id,
        style: Anchor("--" + id),
        "aria-expanded": open,
        "aria-haspopup": "dialog",
      })}
      <div
        ref={panel}
        id={id}
        popover="auto"
        role="dialog"
        aria-label={label}
        className={"popover " + side + " " + className}
        style={Anchored("--" + id)}
        onBeforeToggle={(e) => setOpen(e.newState === "open")}
      >
        {open && (typeof children === "function" ? children(close) : children)}
      </div>
    </>
  )
}

export function Menu({ children, label }: { children: ReactNode; label: string }) {
  const element = useRef<HTMLDivElement>(null)
  useEffect(() => {
    element.current?.querySelector<HTMLElement>("[role^=menuitem]:not(:disabled)")?.focus()
  }, [])
  function walk(e: KeyboardEvent) {
    const items = [...element.current!.querySelectorAll<HTMLElement>("[role^=menuitem]:not(:disabled)")]
    const at = items.indexOf(document.activeElement as HTMLElement)
    const next = {
      ArrowDown: (at + 1) % items.length,
      ArrowUp: (at - 1 + items.length) % items.length,
      Home: 0,
      End: items.length - 1,
    }[e.key]
    if (next === undefined) return
    e.preventDefault()
    items[next]?.focus()
  }
  return (
    <div ref={element} role="menu" aria-label={label} className="menu" onKeyDown={walk}>
      {children}
    </div>
  )
}
export function MenuItem({
  icon: Icon,
  keys,
  detail,
  children,
  danger,
  checked,
  ...props
}: Native & {
  icon?: LucideIcon
  keys?: string
  detail?: string
  children: ReactNode
  danger?: boolean
  checked?: boolean
}) {
  return (
    <button
      type="button"
      role={checked === undefined ? "menuitem" : "menuitemcheckbox"}
      aria-checked={checked}
      className={danger ? "danger" : ""}
      {...props}
    >
      {Icon ? <Icon size={15} strokeWidth={1.9} /> : <i />}
      <span>
        {children}
        {detail && <small>{detail}</small>}
      </span>
      {keys && <Keys>{keys}</Keys>}
    </button>
  )
}

export function Dialog({
  title,
  close,
  children,
  footer,
  className = "",
}: {
  title: string
  close: () => void
  children: ReactNode
  // Always in view, below the contents that scroll.
  footer?: ReactNode
  className?: string
}) {
  const element = useRef<HTMLDialogElement>(null)
  const pressed = useRef(false)
  useEffect(() => {
    const dialog = element.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      ref={element}
      aria-label={title}
      className={"dialog " + className}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      // A selection that ends outside is not a press on the backdrop.
      onPointerDown={(e) => (pressed.current = e.target === e.currentTarget)}
      onClick={(e) => {
        if (pressed.current && e.target === e.currentTarget) close()
      }}
    >
      <div className="dialog-page">
        <header>
          <h2>{title}</h2>
          <IconButton icon={X} label="Close" onClick={close} />
        </header>
        <div className="contents">{children}</div>
        {footer && <footer>{footer}</footer>}
      </div>
    </dialog>
  )
}

// One tip for the whole page, over dialogs as well. It takes a moment to
// appear, then follows the pointer from a button to the next at once.
export function Tooltips() {
  const element = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const tip = element.current!
    let timer = 0
    let target: HTMLElement | undefined
    let closedAt = -Infinity
    function hide() {
      clearTimeout(timer)
      if (tip.matches(":popover-open")) {
        tip.hidePopover()
        closedAt = performance.now()
      }
      target = undefined
    }
    function show() {
      if (!target?.isConnected || target.getAttribute("aria-expanded") === "true") return
      tip.replaceChildren(target.dataset.tip!)
      if (target.dataset.keys) {
        const keys = document.createElement("kbd")
        keys.className = "keys"
        keys.textContent = target.dataset.keys
        tip.append(keys)
      }
      tip.showPopover()
      const { left, top, bottom, width } = target.getBoundingClientRect()
      const { offsetWidth: w, offsetHeight: h } = tip
      const above = bottom + 8 + h > innerHeight
      tip.style.left = clamp(left + width / 2 - w / 2, 6, Math.max(6, innerWidth - w - 6)) + "px"
      tip.style.top = (above ? top - h - 7 : bottom + 7) + "px"
    }
    function enter(e: Event) {
      if (e instanceof globalThis.PointerEvent && e.pointerType === "touch") return
      const next = (e.target as Element).closest?.<HTMLElement>("[data-tip]") ?? undefined
      if (next === target) return
      hide()
      if (!next || (e.type === "focusin" && !next.matches(":focus-visible"))) return
      target = next
      timer = window.setTimeout(show, performance.now() - closedAt < 250 ? 0 : 480)
    }
    const options = { capture: true, passive: true }
    document.addEventListener("pointerover", enter, options)
    document.addEventListener("focusin", enter, options)
    document.addEventListener("focusout", hide, options)
    document.addEventListener("pointerdown", hide, options)
    document.addEventListener("keydown", hide, options)
    document.addEventListener("scroll", hide, options)
    return () => {
      clearTimeout(timer)
      for (const name of ["pointerover", "focusin"]) document.removeEventListener(name, enter, options)
      for (const name of ["focusout", "pointerdown", "keydown", "scroll"])
        document.removeEventListener(name, hide, options)
    }
  }, [])
  return <div ref={element} popover="manual" className="tooltip" role="tooltip" />
}
