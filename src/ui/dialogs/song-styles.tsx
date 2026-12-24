import { memo, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react"
import { Search, X } from "lucide-react"
import { applyStyle } from "../../music/edits.ts"
import { styleInfo, type Style } from "../../music/session.ts"
import { clamp } from "../../music/theory.ts"
import type { Studio } from "../../studio.ts"
import { beginsHere, IconButton } from "../controls.tsx"
import { useApp, useStore } from "../workspace.ts"
import { findStyles, type FoundGroup } from "./song-sheet.ts"

// All the styles by family. Moving through them applies each one at once, so
// that they can be compared while the song plays.
export const StyleList = memo(function StyleList({ begins }: { begins: boolean }) {
  const { studio: s } = useApp()
  const { style } = useStore(s, (s) => ({ style: s.song.style }))
  const [query, setQuery] = useState("")
  const groups = useMemo(() => findStyles(query), [query])
  const order = useMemo(() => groups.flatMap(({ styles }) => styles.map(({ style }) => style)), [groups])
  const list = useRef<HTMLDivElement>(null)
  const id = useId()

  // In the middle when the list opens or changes, then only as far as needed.
  const placed = useRef<typeof groups>(undefined)
  useEffect(() => {
    list.current
      ?.querySelector("[aria-selected=true]")
      ?.scrollIntoView({ block: placed.current === groups ? "nearest" : "center" })
    placed.current = groups
  }, [style, groups])

  function walk(e: KeyboardEvent) {
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[e.key]
    if (!step || !order.length) return
    e.preventDefault()
    const at = order.indexOf(s.song.style)
    choose(s, order[at < 0 ? 0 : clamp(at + step, 0, order.length - 1)])
  }
  return (
    <div className="song-styles" onKeyDown={walk}>
      <div className="song-search">
        <Search size={14} aria-hidden="true" />
        <input
          type="text"
          className="field"
          aria-label="Find a style"
          placeholder="Style, sound or tempo"
          autoComplete="off"
          spellCheck="false"
          role="combobox"
          aria-expanded="true"
          aria-controls={id}
          aria-activedescendant={order.includes(style) ? optionId(id, style) : undefined}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && order.length && !order.includes(s.song.style)) choose(s, order[0])
            if (e.key !== "Escape") return
            e.stopPropagation()
            if (query) setQuery("")
            else e.currentTarget.blur()
          }}
        />
        {query && (
          <IconButton
            icon={X}
            size={13}
            className="small"
            label="Clear the search"
            onClick={() => setQuery("")}
          />
        )}
      </div>
      <div
        ref={(element) => {
          list.current = element
          if (begins) beginsHere(element)
        }}
        id={id}
        className="song-list"
        role="listbox"
        aria-label="Styles"
        aria-activedescendant={order.includes(style) ? optionId(id, style) : undefined}
        tabIndex={0}
      >
        {groups.map(({ group, styles }) => (
          <Family
            key={group}
            id={id}
            name={group}
            styles={styles}
            chosen={styles.some((own) => own.style === style) ? style : undefined}
          />
        ))}
        {!groups.length && (
          <p className="form-hint">Nothing by that name. Try a family like jazz, an instrument or a tempo.</p>
        )}
      </div>
    </div>
  )
})

const optionId = (list: string, style: Style) => list + style.replaceAll(/\W/g, "")
function choose(s: Studio, style: Style) {
  if (style !== s.song.style) s.edit(applyStyle(s.song, style), "style")
}

// Only the families that hold the old style and the new one are drawn again.
const Family = memo(function Family({ id, name, styles, chosen }: FamilyProps) {
  const { studio: s } = useApp()
  return (
    <div role="group" aria-label={name}>
      <div className="caption" aria-hidden="true">
        {name}
      </div>
      {styles.map(({ style, by }) => (
        <div
          key={style}
          id={optionId(id, style)}
          role="option"
          aria-selected={style === chosen}
          aria-label={style + ", " + styleInfo[style].bpm + " BPM"}
          onClick={() => choose(s, style)}
        >
          <span className="cut">{style}</span>
          {by ? <small className="cut">{by}</small> : <em className="digits">{styleInfo[style].bpm}</em>}
        </div>
      ))}
    </div>
  )
})
type FamilyProps = { id: string; name: string; styles: FoundGroup["styles"]; chosen?: Style }
