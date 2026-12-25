import type { ComponentProps, RefObject } from "react"
import { Search, X } from "lucide-react"
import { IconButton } from "../controls.tsx"
import "./search.css"

type Props = Omit<ComponentProps<"input">, "value" | "onChange"> & {
  field: RefObject<HTMLInputElement | null>
  label: string
  value: string
  change: (text: string) => void
}
export const SearchField = ({ field, label, value, change, ...props }: Props) => (
  <span className="search-field">
    <Search size={15} />
    <input
      ref={field}
      className="field"
      type="text"
      aria-label={label}
      autoComplete="off"
      autoCapitalize="off"
      spellCheck={false}
      value={value}
      onChange={(e) => change(e.target.value)}
      {...props}
    />
    {value && (
      <IconButton
        icon={X}
        size={14}
        className="small"
        label="Clear search"
        onClick={() => {
          change("")
          field.current!.focus()
        }}
      />
    )}
  </span>
)
