import {
  Fragment,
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
import { clamp, mod } from "../music/theory.ts"
import { useFrames } from "./frames.ts"
import { meterHeight, showPercent } from "./levels.ts"
import { drag } from "./pointer.ts"

type Native = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children">

// "Mod+Z" is ⌘Z on the keyboards of Apple, and Ctrl+Z on all the others.
const apple = /Mac|iPhone|iPad/.test(navigator.platform)
const shownKeys = (keys: string) =>
  apple
    ? keys.replace("Shift+", "⇧").replace("Mod+", "⌘")
    : keys.replace("Shift+Mod", "Ctrl+Shift").replace("Mod", "Ctrl")
const spokenKeys = (keys: string) =>
  keys.includes("Mod") ? keys.replace("Mod", "Control") + " " + keys.replace("Mod", "Meta") : keys
export const shortcut = (keys?: string) =>
  keys ? { "data-keys": shownKeys(keys), "aria-keyshortcuts": spokenKeys(keys) } : {}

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
      {...shortcut(keys)}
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
      data-tip={label}
      {...shortcut(keys)}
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

// Buttons of which one is on are a single stop for the Tab key. The arrows
// choose among them.
export const walkRadios =
  <T extends string>(values: readonly T[], value: T, change: (value: T) => void) =>
  (e: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    const next = mod(values.indexOf(value) + step, values.length)
    change(values[next])
    ;(e.currentTarget.children[next] as HTMLElement | undefined)?.focus()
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
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={"segmented " + className}
      onKeyDown={walkRadios(
        options.map((option) => option.value),
        value,
        change,
      )}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          aria-label={option.label}
          data-tip={option.label}
          {...shortcut(option.keys)}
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
  onChange,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & { label: string }) {
  const keyboard = useRef(false)
  return (
    <span className={"select " + className}>
      <select
        aria-label={label}
        {...props}
        onPointerDown={() => (keyboard.current = false)}
        onKeyDown={() => (keyboard.current = true)}
        onChange={(e) => {
          onChange?.(e)
          // The next letter is a shortcut again, not another choice.
          if (!keyboard.current) e.currentTarget.blur()
        }}
      >
        {children}
      </select>
      <ChevronDown size={13} aria-hidden="true" />
    </span>
  )
}

export const Keys = ({ children }: { children: string }) => (
  <kbd className="keys" aria-hidden="true">
    {shownKeys(children)}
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
    // A finger that goes up or down scrolls the page: it turns a knob sideways.
    const finger = e.pointerType !== "mouse"
    let from = latest.current
    let last = 0
    let turned = !finger
    setTurning(!finger)
    drag(e, {
      // Each step adds to the last, so that Shift slows down what follows.
      move(dx, dy, { shiftKey }) {
        const way = finger ? dx : -dy
        if (!turned) {
          if (Math.abs(way) < 6) return
          turned = true
          last = way
          setTurning(true)
        }
        from = clamp(from + ((way - last) * (max - min) * (shiftKey ? 0.2 : 1)) / 150, min, max)
        last = way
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
      // The press would move the focus from the input to the page.
      onMouseDown={(e) => e.preventDefault()}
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
  // What is being typed, until it is confirmed.
  const [text, setText] = useState<string>()
  const latest = useRef(value)
  useLayoutEffect(() => {
    latest.current = value
  })
  const set = (n: number) => {
    const next = clamp(Math.round(n), min, max)
    if (next === latest.current) return
    latest.current = next
    change(next)
  }
  return (
    <label
      className={"number-field " + className}
      // It would select nothing and send the next digits after the old ones.
      onClick={(e) => e.preventDefault()}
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
        value={text ?? value}
        size={Math.max(2, String(max).length)}
        onBlur={() => {
          if (text) set(+text)
          setText(undefined)
        }}
        onChange={(e) => setText(e.target.value.replace(/[^\d]/g, "").slice(0, 4))}
        onKeyDown={(e) => {
          const step = { ArrowUp: 1, ArrowDown: -1, PageUp: 10, PageDown: -10 }[e.key]
          if (step) {
            e.preventDefault()
            set((text ? +text : value) + step)
            setText(undefined)
          } else if (e.key === "Enter") e.currentTarget.blur()
          else if (e.key === "Escape") {
            e.stopPropagation()
            setText(undefined)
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

// Where the keyboard goes when the panel or window around it opens. It is a ref:
// the browser looks for the attribute, which React leaves out.
export const beginsHere = (element: Element | null) => element?.setAttribute("autofocus", "")

// A panel next to the button that opens it. Escape, or a press elsewhere,
// closes it. `children` exists only while it is open and until it has faded: if
// it left sooner, the focus would have no way back to the button.
export function Popover({
  button,
  label,
  children,
  side = "bottom",
  menu,
  className = "",
}: {
  button: (props: {
    popoverTarget: string
    style: CSSProperties
    "aria-expanded": boolean
    "aria-haspopup": "dialog" | "menu"
  }) => ReactNode
  label: string
  children: ReactNode | ((close: () => void) => ReactNode)
  side?: "bottom" | "bottom-end" | "top" | "top-end" | "right"
  // Whether all it contains is a Menu.
  menu?: boolean
  className?: string
}) {
  const id = "p" + useId().replace(/[^\w]/g, "")
  const panel = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  // Counts the openings: each one begins afresh. Zero has nothing inside.
  const [turn, setTurn] = useState(0)
  useEffect(() => {
    if (open || !turn) return
    const timer = setTimeout(() => setTurn(0), 200)
    return () => clearTimeout(timer)
  }, [open, turn])
  const close = () => panel.current?.hidePopover()
  return (
    <>
      {button({
        popoverTarget: id,
        style: Anchor("--" + id),
        "aria-expanded": open,
        "aria-haspopup": menu ? "menu" : "dialog",
      })}
      <div
        ref={panel}
        id={id}
        popover="auto"
        role={menu ? undefined : "dialog"}
        aria-label={menu ? undefined : label}
        className={"popover " + className}
        data-side={side}
        style={Anchored("--" + id)}
        onBeforeToggle={(e) => {
          if (e.newState !== "open") return
          setOpen(true)
          setTurn((turn) => turn + 1)
        }}
        onToggle={(e) => setOpen(e.newState === "open")}
      >
        {!!turn && (
          <Fragment key={turn}>{typeof children === "function" ? children(close) : children}</Fragment>
        )}
      </div>
    </>
  )
}

export function Menu({ children, label }: { children: ReactNode; label: string }) {
  const element = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => beginsHere(element.current!.querySelector("[role^=menuitem]:not(:disabled)")), [])
  function walk(e: KeyboardEvent) {
    // The focus goes back to the button, and on from there.
    if (e.key === "Tab") element.current!.closest<HTMLElement>("[popover]")?.hidePopover()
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
  // It must close while it is still on the page to give the focus back.
  useLayoutEffect(() => {
    const dialog = element.current!
    dialog.showModal()
    // Unless it says where to begin, nothing is chosen yet: the first button in
    // it only closes it.
    if (!dialog.querySelector("[autofocus]")) dialog.focus()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      ref={element}
      tabIndex={-1}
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
