import { memo, useState } from "react"
import {
  AudioLines,
  CircleHelp,
  FileAudio,
  FileDown,
  FilePlus2,
  FolderOpen,
  KeyboardMusic,
  ListMusic,
  Mic,
  Music2,
  Piano,
  Play,
  Settings2,
  Upload,
  Volume2,
  Video,
  X,
  type LucideIcon,
} from "lucide-react"
import { cloudModels, providerName, type CloudModel, type Provider } from "../music/models.ts"
import type { Language } from "../voice/service.ts"
import { targets, type CaptureTarget } from "../music/edits.ts"
import { loopBeats, secondsPerBeat, tracks } from "../music/session.ts"
import type { LogEntry, Studio } from "../studio.ts"
import { Item, Sheet, Range, useStudio, type Controls, IconButton } from "./common.tsx"
import { TransportSheet } from "./Transport.tsx"
import { Mixer } from "./Mixer.tsx"

export const Panels = memo(function Panels(props: Controls) {
  const { studio: s, active, show } = props
  switch (active) {
    case "project":
      return (
        <Sheet title="Session" show={show} className="projects">
          <Item
            icon={FilePlus2}
            title="New song"
            onClick={() => {
              s.newSession()
              show()
            }}
          />
          <Item
            icon={ListMusic}
            title="Example songs"
            detail="Disco · Vespers · Nocturne"
            onClick={() => show("examples")}
          />
          <label className="menu-item">
            <FolderOpen size={18} />
            <span>
              <b>Open project</b>
            </span>
            <input
              type="file"
              className="file"
              accept=".helium,.json"
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (file) {
                  void s.openFile(file)
                  show()
                }
              }}
            />
          </label>
          <Item
            icon={FileDown}
            title="Save project"
            detail="Tracks and recording · .helium"
            onClick={() => {
              void s.export("project")
              show()
            }}
          />
          <hr />
          <Item icon={Settings2} title="Model and language" onClick={() => show("models")} />
          <Item icon={CircleHelp} title="Help and shortcuts" onClick={() => show("help")} />
        </Sheet>
      )
    case "examples":
      return (
        <Sheet title="Example songs" show={show} className="projects">
          <Item
            icon={Play}
            title="Disco"
            detail="122 BPM · Organ and house piano"
            onClick={() => {
              s.example()
              show()
            }}
          />
          <Item
            icon={Play}
            title="Vespers"
            detail="116 BPM · Electric piano and synth"
            onClick={() => {
              s.example("Vespers")
              show()
            }}
          />
          <Item
            icon={Play}
            title="Nocturne"
            detail="92 BPM · Piano and flute"
            onClick={() => {
              s.example("Nocturne")
              show()
            }}
          />
        </Sheet>
      )
    case "transport":
      return <TransportSheet {...props} />
    case "mixer":
      return <Mixer {...props} />
    case "download":
      return <Downloads {...props} />
    case "record":
      return <RecorderSheet {...props} />
    case "history":
      return <History {...props} />
    case "models":
      return <Models {...props} />
    case "volume":
      return <Volume {...props} />
    case "help":
      return <Help {...props} />
    default:
      return null
  }
})

const loopSeconds = ({ song }: Studio) => (loopBeats(song) * secondsPerBeat(song)).toFixed(1)

function Downloads({ studio: s, show }: Controls) {
  const { exporting, hasSound, seconds } = useStudio(s, (s) => ({
    exporting: s.exporting,
    hasSound: !!s.hasSound,
    seconds: loopSeconds(s),
  }))
  return (
    <Sheet title="Export" show={show} className="downloads">
      <Item
        icon={Video}
        title="Video with audio"
        disabled={exporting || !hasSound}
        detail="1080p projection · One full loop"
        onClick={() => {
          void s.export("video")
          show()
        }}
      />
      <Item
        icon={FileAudio}
        title="Audio WAV"
        disabled={exporting || !hasSound}
        detail={"Stereo · 24-bit · 44.1 kHz · " + seconds + " s"}
        onClick={() => {
          void s.export("wav")
          show()
        }}
      />
      <Item
        icon={ListMusic}
        title="Multitrack MIDI"
        disabled={!hasSound || exporting}
        detail="Notes, drums and tempo"
        onClick={() => {
          void s.export("midi")
          show()
        }}
      />
      <Item
        icon={FileDown}
        title="Project"
        disabled={exporting}
        detail="Tracks and recording · .helium"
        onClick={() => {
          void s.export("project")
          show()
        }}
      />
    </Sheet>
  )
}

function Volume({ studio: s, show }: Controls) {
  const { volume } = useStudio(s, (s) => ({ volume: Math.round(s.song.volume * 100) }))
  return (
    <Sheet title="Volume" show={show} className="master">
      <div className="inline">
        <Volume2 size={16} />
        <Range label="Main volume" value={volume} change={(v) => s.edit({ volume: v / 100 }, "volume")} />
        <b>{volume}%</b>
      </div>
    </Sheet>
  )
}

export function RecorderSheet({ studio: s, show }: Controls) {
  const { seconds } = useStudio(s, (s) => ({ seconds: loopSeconds(s) }))
  const [upload, setUpload] = useState(false)
  const icons: Record<CaptureTarget, LucideIcon> = {
    lead: Music2,
    bass: AudioLines,
    piano: Piano,
    vocal: Mic,
  }
  const detail: Record<CaptureTarget, string> = {
    lead: "Singing → notes",
    piano: "Rhythm and melody",
    bass: "Singing → bass line",
    vocal: "Keeps your voice",
  }
  return (
    <Sheet title={upload ? "Import audio" : "Record"} show={show} className="capture">
      <p>
        {upload
          ? "Select an audio file for the track."
          : "Four-beat count-in, then sing. Loop length: " + seconds + "\u00a0s."}
      </p>
      <div className="tile-grid">
        {[...targets].reverse().map((id) => {
          const Icon = icons[id]
          const contents = (
            <>
              <Icon size={20} color={tracks[id].color} />
              <b>{tracks[id].name}</b>
              <small>{detail[id]}</small>
            </>
          )
          if (upload)
            return (
              <label key={id} className="tile">
                {contents}
                <input
                  className="file"
                  type="file"
                  accept="audio/*"
                  aria-label={"Import " + tracks[id].name}
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    if (file) {
                      void s.openFile(file, id)
                      show()
                    }
                  }}
                />
              </label>
            )
          return (
            <button
              key={id}
              className="tile"
              onClick={() => {
                void s.recorder.begin(id)
                show()
              }}
            >
              {contents}
            </button>
          )
        })}
      </div>
      <Item
        icon={upload ? Mic : Upload}
        title={upload ? "Use the microphone" : "Import an audio file"}
        onClick={() => setUpload(!upload)}
      />
    </Sheet>
  )
}

function HistoryRow({ entry }: { entry: LogEntry }) {
  const { inference, transcript, changes, error } = entry
  const time = new Date(entry.at).toLocaleTimeString("en-US")
  const model = entry.provider
    ? providerName(entry.provider)
    : entry.source === "record"
      ? "Recording"
      : "Command"
  return (
    <details>
      <summary>
        <div className="lined">
          <small>
            {model} {inference ? " · " + inference.elapsedMs + " ms" : ""}
          </small>
          <time>{time}</time>
        </div>
        <b>{entry.text || "Voice input"}</b>
        <span>{error || changes.join(" · ") || "No changes"}</span>
      </summary>
      {transcript && (
        <p>
          {transcript.model} · {transcript.elapsedMs} ms · {entry.audioSeconds?.toFixed(1)} s
        </p>
      )}
      {inference && (
        <>
          <p>
            {inference.model} · {inference.device}
          </p>
          {inference.usage && (
            <p>
              {inference.usage.input} input tokens · {inference.usage.output} output tokens
              {typeof inference.usage.cost === "number"
                ? " · " + inference.usage.cost.toFixed(5) + " USD"
                : ""}
            </p>
          )}
          <h3>Model response</h3>
          <pre>{JSON.stringify(inference.edits, null, 2)}</pre>
          {!!entry.rejected?.length && (
            <>
              <h3>Rejected changes</h3>
              <pre>{entry.rejected.join("\n")}</pre>
            </>
          )}
        </>
      )}
      {entry.state && (
        <>
          <h3>Context sent</h3>
          <pre>{entry.state}</pre>
        </>
      )}
    </details>
  )
}
function History({ studio: s, show }: Controls) {
  const { history } = useStudio(s, (s) => ({ history: s.history }))
  return (
    <Sheet title="Activity" show={show} className="history">
      {!history.length ? (
        <p>Your requests, the model’s responses and the changes to the song will appear here.</p>
      ) : (
        history.map((entry, i) => <HistoryRow entry={entry} key={entry.at + "-" + entry.source + "-" + i} />)
      )}
      {!!history.length && (
        <button
          className="soft-action"
          onClick={() => {
            s.history = []
            s.changed()
          }}
        >
          Clear activity
        </button>
      )}
    </Sheet>
  )
}

function Models({ studio: s, show }: Controls) {
  const { provider, models, language } = useStudio(s, (s) => ({
    provider: s.provider,
    models: s.models,
    language: s.language,
  }))
  return (
    <Sheet title="Model and language" show={show} className="models">
      <label>
        Composer
        <select value={provider} onChange={(e) => s.setProvider(e.currentTarget.value as Provider)}>
          {Object.keys(cloudModels).map((key) => (
            <option key={key} value={key} disabled={!models.cloud}>
              {cloudModels[key as CloudModel]}
            </option>
          ))}
          <option value="local">Qwen · Local</option>
        </select>
      </label>
      <p>
        {provider === "local"
          ? models.composer
            ? models.localModel
            : "Install the local model with pnpm models composer."
          : "The composer receives text and the score. Audio stays on your device. Requests use Vercel credits."}
      </p>
      {!models.cloud && <p>To use cloud models, set AI_GATEWAY_API_KEY on the server.</p>}
      <hr />
      <label>
        Microphone language
        <select
          value={language}
          onChange={(e) => {
            s.language = e.target.value as Language
            s.changed()
          }}
        >
          <option value="auto">Automatic</option>
          <option value="it">Italian</option>
          <option value="en">English</option>
        </select>
      </label>
      <p>{models.speech ? "Whisper · Local transcription" : "Install Whisper with pnpm models speech."}</p>
      <Item icon={ListMusic} title="View activity" onClick={() => show("history")} />
    </Sheet>
  )
}

function Help({ studio: s, show }: Controls) {
  const hints = [
    "A funk groove with electric piano and syncopated bass at 110 BPM",
    "Give the chords an organ sound with a Leslie effect",
    "Write a five-note melody that rises and then stops",
  ]
  return (
    <Sheet title="Quick guide" show={show} className="guide">
      <p>
        Press the microphone to speak. To turn a tune into notes or record your voice, use{" "}
        <AudioLines size={14} />. Recordings are cleaner with headphones.
      </p>
      <h3>Try a request</h3>
      {hints.map((text) => (
        <button
          key={text}
          className="example"
          onClick={() => {
            s.submit(text)
            show()
          }}
        >
          {text}
        </button>
      ))}
      <h3>
        <KeyboardMusic size={14} /> Shortcuts
      </h3>
      {[
        ["Play or pause", "Space"],
        ["Voice commands", "M"],
        ["Hum a melody", "H"],
        ["Record your voice", "V"],
        ["Projection", "F"],
        ["Undo", "⌘ Z"],
        ["Stop or close", "Esc"],
      ].map(([label, key]) => (
        <div className="lined" key={key}>
          {label}
          <kbd>{key}</kbd>
        </div>
      ))}
      <p>The current song is saved in this browser. Download the project to open it elsewhere.</p>
      <IconButton label="Back to the studio" icon={X} onClick={() => show()}>
        Close
      </IconButton>
    </Sheet>
  )
}
