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
        <Sheet title="Sessione" show={show} className="projects">
          <Item
            icon={FilePlus2}
            title="Nuovo brano"
            onClick={() => {
              s.newSession()
              show()
            }}
          />
          <Item
            icon={ListMusic}
            title="Brani di esempio"
            detail="Disco · Vespro · Notturno"
            onClick={() => show("examples")}
          />
          <label className="menu-item">
            <FolderOpen size={18} />
            <span>
              <b>Apri progetto</b>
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
            title="Salva progetto"
            detail="Tracce e registrazione · .helium"
            onClick={() => {
              void s.export("project")
              show()
            }}
          />
          <hr />
          <Item icon={Settings2} title="Modello e lingua" onClick={() => show("models")} />
          <Item icon={CircleHelp} title="Guida e scorciatoie" onClick={() => show("help")} />
        </Sheet>
      )
    case "examples":
      return (
        <Sheet title="Brani di esempio" show={show} className="projects">
          <Item
            icon={Play}
            title="Disco"
            detail="122 BPM · Organo e house piano"
            onClick={() => {
              s.example()
              show()
            }}
          />
          <Item
            icon={Play}
            title="Vespro"
            detail="116 BPM · Piano elettrico e synth"
            onClick={() => {
              s.example("Vespro")
              show()
            }}
          />
          <Item
            icon={Play}
            title="Notturno"
            detail="92 BPM · Pianoforte e flauto"
            onClick={() => {
              s.example("Notturno")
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
    <Sheet title="Esporta" show={show} className="downloads">
      <Item
        icon={Video}
        title="Video con audio"
        disabled={exporting || !hasSound}
        detail="Proiezione 1080p · Un giro completo"
        onClick={() => {
          void s.export("video")
          show()
        }}
      />
      <Item
        icon={FileAudio}
        title="Audio WAV"
        disabled={exporting || !hasSound}
        detail={"Stereo · 24 bit · 44,1 kHz · " + seconds + " s"}
        onClick={() => {
          void s.export("wav")
          show()
        }}
      />
      <Item
        icon={ListMusic}
        title="MIDI multitraccia"
        disabled={!hasSound || exporting}
        detail="Note, batteria e tempo"
        onClick={() => {
          void s.export("midi")
          show()
        }}
      />
      <Item
        icon={FileDown}
        title="Progetto"
        disabled={exporting}
        detail="Tracce e registrazione · .helium"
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
        <Range label="Volume generale" value={volume} change={(v) => s.edit({ volume: v / 100 }, "volume")} />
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
    lead: "Canto → note",
    piano: "Ritmo e melodia",
    bass: "Canto → linea di basso",
    vocal: "Conserva la voce",
  }
  return (
    <Sheet title={upload ? "Importa audio" : "Registra"} show={show} className="capture">
      <p>
        {upload
          ? "Seleziona un file audio per la traccia."
          : "Quattro battiti di preparazione, poi canta. Il loop dura " + seconds + " s."}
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
                  aria-label={"Importa " + tracks[id].name}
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
        title={upload ? "Usa il microfono" : "Importa un file audio"}
        onClick={() => setUpload(!upload)}
      />
    </Sheet>
  )
}

function HistoryRow({ entry }: { entry: LogEntry }) {
  const { inference, transcript, changes, error } = entry
  const time = new Date(entry.at).toLocaleTimeString("it-IT")
  const model = entry.provider
    ? providerName(entry.provider)
    : entry.source === "record"
      ? "Registrazione"
      : "Comando"
  return (
    <details>
      <summary>
        <div className="lined">
          <small>
            {model} {inference ? " · " + inference.elapsedMs + " ms" : ""}
          </small>
          <time>{time}</time>
        </div>
        <b>{entry.text || "Ingresso vocale"}</b>
        <span>{error || changes.join(" · ") || "Nessuna modifica"}</span>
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
              {inference.usage.input} token in ingresso · {inference.usage.output} in uscita
              {typeof inference.usage.cost === "number"
                ? " · " + inference.usage.cost.toFixed(5) + " USD"
                : ""}
            </p>
          )}
          <h3>Risposta del modello</h3>
          <pre>{JSON.stringify(inference.edits, null, 2)}</pre>
          {!!entry.rejected?.length && (
            <>
              <h3>Modifiche scartate</h3>
              <pre>{entry.rejected.join("\n")}</pre>
            </>
          )}
        </>
      )}
      {entry.state && (
        <>
          <h3>Contesto inviato</h3>
          <pre>{entry.state}</pre>
        </>
      )}
    </details>
  )
}
function History({ studio: s, show }: Controls) {
  const { history } = useStudio(s, (s) => ({ history: s.history }))
  return (
    <Sheet title="Attività" show={show} className="history">
      {!history.length ? (
        <p>Qui troverai le tue richieste, le risposte del modello e le modifiche al brano.</p>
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
          Cancella attività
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
    <Sheet title="Modello e lingua" show={show} className="models">
      <label>
        Compositore
        <select value={provider} onChange={(e) => s.setProvider(e.currentTarget.value as Provider)}>
          {Object.keys(cloudModels).map((key) => (
            <option key={key} value={key} disabled={!models.cloud}>
              {cloudModels[key as CloudModel]}
            </option>
          ))}
          <option value="local">Qwen · Locale</option>
        </select>
      </label>
      <p>
        {provider === "local"
          ? models.composer
            ? models.localModel
            : "Installa il modello locale con pnpm models composer."
          : "Il compositore riceve testo e partitura. L’audio resta sul dispositivo. Le richieste utilizzano i crediti Vercel."}
      </p>
      {!models.cloud && <p>Per i modelli cloud configura AI_GATEWAY_API_KEY sul server.</p>}
      <hr />
      <label>
        Lingua del microfono
        <select
          value={language}
          onChange={(e) => {
            s.language = e.target.value as Language
            s.changed()
          }}
        >
          <option value="auto">Automatica</option>
          <option value="it">Italiano</option>
          <option value="en">English</option>
        </select>
      </label>
      <p>{models.speech ? "Whisper · Trascrizione locale" : "Installa Whisper con pnpm models speech."}</p>
      <Item icon={ListMusic} title="Vedi attività" onClick={() => show("history")} />
    </Sheet>
  )
}

function Help({ studio: s, show }: Controls) {
  const hints = [
    "Una base funk con piano elettrico e basso sincopato a 110 BPM",
    "Dai agli accordi il suono di un organo con effetto Leslie",
    "Scrivi una melodia di cinque note che salga e poi si fermi",
  ]
  return (
    <Sheet title="Guida rapida" show={show} className="guide">
      <p>
        Premi il microfono per parlare. Per trasformare un motivo in note o registrare la voce, usa{" "}
        <AudioLines size={14} />. In cuffia la registrazione è più pulita.
      </p>
      <h3>Prova una richiesta</h3>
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
        <KeyboardMusic size={14} /> Scorciatoie
      </h3>
      {[
        ["Riproduci o metti in pausa", "Spazio"],
        ["Comandi vocali", "M"],
        ["Canticchia una melodia", "H"],
        ["Registra la voce", "V"],
        ["Proiezione", "F"],
        ["Annulla modifica", "⌘ Z"],
        ["Interrompi o chiudi", "Esc"],
      ].map(([label, key]) => (
        <div className="lined" key={key}>
          {label}
          <kbd>{key}</kbd>
        </div>
      ))}
      <p>Il brano corrente si salva in questo browser. Scarica il progetto per riaprirlo altrove.</p>
      <IconButton label="Torna allo studio" icon={X} onClick={() => show()}>
        Chiudi
      </IconButton>
    </Sheet>
  )
}
