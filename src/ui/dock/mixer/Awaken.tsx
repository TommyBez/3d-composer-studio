import type { Song, TrackId } from "../../../music/session.ts"
import { Button } from "../../controls.tsx"
import { useApp, useStore } from "../../workspace.ts"

// With many tracks it is easy to lose sight of the one that silences the rest.
export function Awaken() {
  const { studio: s } = useApp()
  const { soloed, muted, locked } = useStore(s, (s) => ({
    soloed: s.tracks.filter((id) => s.song.tracks[id].solo).length,
    muted: s.tracks.filter((id) => sleeps(s.song, id, !!s.project.take)).length,
    locked: s.locked,
  }))
  const wake = (patch: { solo: false } | { enabled: true }) => {
    const { tracks } = s.song
    const woken = Object.entries(tracks).map(([id, channel]) => {
      const touched = "solo" in patch || sleeps(s.song, id as TrackId, !!s.project.take)
      return [id, touched && s.tracks.includes(id as TrackId) ? { ...channel, ...patch } : channel]
    })
    s.edit({ tracks: Object.fromEntries(woken) })
  }
  return (
    <>
      {soloed > 0 && (
        <Button className="awaken" disabled={locked} onClick={() => wake({ solo: false })}>
          {"Solo off · " + soloed}
        </Button>
      )}
      {muted > 0 && (
        <Button className="awaken" disabled={locked} onClick={() => wake({ enabled: true })}>
          {"Mute off · " + muted}
        </Button>
      )}
    </>
  )
}
// A voice that was never recorded has nothing to unmute.
const sleeps = (song: Song, id: TrackId, take: boolean) =>
  !song.tracks[id].enabled && (id !== "vocal" || take)
