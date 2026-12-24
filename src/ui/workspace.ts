import { createContext, use, useRef, useSyncExternalStore } from "react"
import { audible, trackIds, type Song, type TrackId } from "../music/session.ts"
import { clamp } from "../music/theory.ts"
import type { Studio } from "../studio.ts"
import type { Hands } from "../hands/hands.ts"

export type View = "studio" | "stage"
// The sound of a track has its own column where there is room for it.
export type DockTab = "notes" | "mixer" | "master" | "sound"
export type DialogName = "library" | "browser" | "export" | "record" | "song" | "activity" | "help"
// What a window is opened for: a track that takes another sound, a part of the
// song.
export type Browsing = { replace?: TrackId; part?: "harmony" }

// The editor has its share of a tall window, and on a touch screen a strip to hold it by.
const touch = matchMedia("(pointer: coarse)")
export const usualDock = () =>
  Math.round(clamp(300 + (innerHeight - 900) * 0.6, 300, 520)) + (touch.matches ? 16 : 0)

const key = "3d-composer-workspace"
type Kept = { view: View; dock?: DockTab; dockSize: number; inspector: boolean; zoom: number }

// How this browser looks at the song: nothing here is saved with it.
export class Workspace {
  view: View = "studio"
  dock?: DockTab = "notes"
  dockSize = usualDock()
  inspector = true
  // Width of a bar in the arrangement. Zero fits the whole loop.
  zoom = 0
  // How far the arrangement of a song is scrolled. Nothing is drawn from here.
  place: { project?: string; left: number; top: number } = { left: 0, top: 0 }
  // The keys to play the selected track by hand.
  keys = false
  dialog?: DialogName
  browsing: Browsing = {}
  // An empty song opens on the start page until somebody begins to work on it.
  begun = false
  private listeners = new Set<() => void>()

  constructor() {
    try {
      const kept = JSON.parse(localStorage.getItem(key) ?? "{}") as Partial<Kept>
      if (kept.view === "stage") this.view = "stage"
      if (["notes", "mixer", "master", "sound"].includes(kept.dock!)) this.dock = kept.dock
      if (kept.dock === null || (!kept.dock && layoutNow() === "narrow")) this.dock = undefined
      if (Number.isFinite(kept.dockSize)) this.dockSize = clamp(kept.dockSize!, 180, 640)
      if (Number.isFinite(kept.zoom)) this.zoom = clamp(kept.zoom!, 0, 1200)
      if (typeof kept.inspector === "boolean") this.inspector = kept.inspector
    } catch {
      // Storage may be blocked: the usual layout is fine.
    }
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  set(patch: Partial<Omit<Workspace, "set" | "subscribe">>) {
    Object.assign(this, patch)
    this.listeners.forEach((listener) => listener())
    const { view, dock, dockSize, inspector, zoom } = this
    try {
      localStorage.setItem(key, JSON.stringify({ view, dock: dock ?? null, dockSize, inspector, zoom }))
    } catch {
      // The layout lasts as long as the page.
    }
  }
  open(dialog: DialogName, browsing: Browsing = {}) {
    this.set({ dialog, browsing })
  }
  close = () => this.set({ dialog: undefined })
  // The same button opens a part of the dock and closes it.
  toggleDock(tab: DockTab) {
    this.set({ dock: this.dock === tab && this.view === "studio" ? undefined : tab, view: "studio" })
  }
}

// A single column on a phone, no side column on a tablet.
export type Layout = "narrow" | "medium" | "wide"
const wide = matchMedia("(min-width: 1080px)")
const narrow = matchMedia("(max-width: 759px), (max-height: 479px)")
const layoutNow = (): Layout => (narrow.matches ? "narrow" : wide.matches ? "wide" : "medium")
function watchLayout(changed: () => void) {
  for (const query of [wide, narrow]) query.addEventListener("change", changed)
  return () => {
    for (const query of [wide, narrow]) query.removeEventListener("change", changed)
  }
}
export const useLayout = () => useSyncExternalStore(watchLayout, layoutNow)

export type App = { studio: Studio; ui: Workspace; hands: Hands }
export const AppContext = createContext<App>(undefined!)
export const useApp = () => use(AppContext)

// The studio and the workspace are mutable, so a component must draw only what
// it selects here and read them directly just in event handlers and frame
// loops. It then renders again exactly when one of the values changes.
type Store = { subscribe: (listener: () => void) => () => void }
export function useStore<S extends Store, T extends object>(store: S, select: (store: S) => T): T {
  const last = useRef<T>(undefined)
  return useSyncExternalStore(store.subscribe, () => {
    const next = select(store)
    if (!last.current || !same(last.current, next)) last.current = next
    return last.current
  })
}
function same<T extends object>(a: T, b: T) {
  const keys = Object.keys(a) as (keyof T)[]
  return keys.length === Object.keys(b).length && keys.every((k) => k in b && Object.is(a[k], b[k]))
}

// The track that inspector and editor show: the one chosen, or the first heard.
export function shownTrack(song: Song, selected?: TrackId): TrackId {
  if (selected && Object.hasOwn(song.tracks, selected)) return selected
  const ids = trackIds(song)
  return ids.find((id) => audible(song, id)) ?? ids[0]
}
