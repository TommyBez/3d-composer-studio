import { instructions, parseCommands, scoreMessage, userMessage } from "./prompt.ts"
import { modelPath, models } from "./models.ts"
import { styles, trackIds, tracks } from "../src/music/session.ts"
import { qualities } from "../src/music/theory.ts"

const options = (words: readonly string[]) => words.map((s) => JSON.stringify(s)).join(" | ")
const sounds = trackIds
  .map((id) => JSON.stringify("sound " + id + " ") + " (" + options(tracks[id].sounds) + ")")
  .join(" | ")

// Only the score-edit language can be generated. The same operations are
// checked again in the browser, and never interpreted as application code.
const grammarSource = [
  'root ::= "{\\\"edits\\\":" " "? edits "}"',
  'edits ::= "[" ("\\\"" edit "\\\"" ("," " "? "\\\"" edit "\\\"")*)? "]"',
  'edit ::= toggle | sound | param | chords | style | tempo | fx | phrase | rhythm | comping | "unsolo" | "key " chord | figure | record | control | hum',
  "track ::= " + options(trackIds),
  'toggle ::= ("on " | "off " | "solo " | "vary " | "up " | "down ") track',
  "sound ::= " + sounds,
  'param ::= ("volume " | "tone " | "delay " | "reverb " | "pan " | "attack " | "release " | "touch " | "motion ") track " " number',
  'chords ::= "chords " chord (" " chord){0,7}',
  "chord ::= [A-G] [#b]? (" + options(qualities.filter(Boolean)) + ")?",
  'style ::= "style " (' + options(styles) + ")",
  'tempo ::= ("bpm " | "swing " | "master ") number',
  'fx ::= ("leslie " | "phaser ") ("on" | "off")',
  "number ::= [0-9] [0-9]? [0-9]?",
  'phrase ::= "notes " ("lead " | "bass " | "piano " | "arp " | "harmony ") note (" " note)*',
  'note ::= number ":" number ":" number ("@" number)?',
  'rhythm ::= "rhythm " ("kick " | "snare " | "hat " | "open " | "rim " | "tom " | "crash ") steps (" | " steps){0,7}',
  'comping ::= "rhythm " ("piano " | "harmony ") strikes (" | " strikes){0,7}',
  'strikes ::= strike (" " strike){0,15}',
  'strike ::= ("1" [0-5] | [0-9]) ":" ("1" [0-6] | [1-9]) ("@" number)?',
  'steps ::= step (" " step){0,15}',
  'step ::= ("1" [0-5] | [0-9]) ("@" number)?',
  'figure ::= "figure " ("bass " | "piano " | "arp " | "harmony " | "lead " | "percussion ") grid (" " grid){0,7}',
  "grid ::= [1-8x.-]{16}",
  'record ::= "record " ("lead" | "piano" | "bass" | "vocal")',
  'hum ::= "hum " ("lead" | "piano" | "bass")',
  'control ::= "play" | "pause" | "rewind" | "undo" | "redo" | "stopListening"',
].join("\n")

const systemPrompt =
  instructions +
  '\nSyntax illustrations:\nRestore the keys => {"edits":["on piano"]}\nSoul chords with a warm keyboard => {"edits":["chords Am9 Em7 Fmaj7 Dm9","sound harmony rhodes"]}\nMi bemolle per due misure, una di Rem, Fa maggiore settima => {"edits":["chords Eb Eb Dm Fmaj7"]}\nLittle echo on my keys => {"edits":["delay piano 22"]}\nNew playful plucked bass => {"edits":["sound bass electric","figure bass 1..35.2.1-..3.5."]}\nA whole breakbeat => {"edits":["sound drums machine","rhythm kick 0 6 10","rhythm snare 4 12","rhythm hat 2 6 10 14"]}\nForget the strings and give me a pad => {"edits":["sound harmony pad"]}\nI\'ll hum the keyboard rhythm => {"edits":["record piano"]}\nWhere are we? => {"edits":[]}\nOutput only the minimal changes. Compose new music rather than repeating examples.'

async function openComposer() {
  const { getLlama, LlamaChatSession, QwenChatWrapper } = await import("node-llama-cpp")
  const llama = await getLlama({ build: "never", gpu: "auto", progressLogs: false })
  const model = await llama.loadModel({ modelPath: modelPath("composer") })
  const context = await model.createContext({ contextSize: 6144, threads: 4 })
  const grammar = await llama.createGrammar({ grammar: grammarSource, trimWhitespaceSuffix: true })
  const chatWrapper = new QwenChatWrapper({ variation: "3.5", thoughts: "discourage" })
  const session = new LlamaChatSession({ contextSequence: context.getSequence(), systemPrompt, chatWrapper })
  // The state of this hybrid model cannot be rewound. Without a checkpoint
  // every request would evaluate all of the instructions again.
  await session.preloadPrompt("")
  await session.sequence.takeCheckpoint()
  return { session, grammar, device: llama.gpu || "cpu" }
}

let runtime: ReturnType<typeof openComposer> | undefined

function composer() {
  return (runtime ??= openComposer().catch((error) => {
    runtime = undefined
    throw error
  }))
}

// Read the score while the musician is still speaking. A later request is
// always compared token by token, so another score only loses the head start.
export async function readScore(state: string, signal?: AbortSignal) {
  const { session } = await composer()
  signal?.throwIfAborted()
  if (!state) return
  session.resetChatHistory()
  await session.preloadPrompt(scoreMessage(state), { signal })
  await session.sequence.takeCheckpoint()
}

export async function compose(request: string, state: string, signal?: AbortSignal) {
  const start = performance.now()
  const { session, grammar, device } = await composer()
  signal?.throwIfAborted()
  session.resetChatHistory()
  const prompt = userMessage(request, state)
  const result = await session.prompt(prompt, {
    grammar,
    temperature: 0.15,
    seed: 4,
    maxTokens: 768,
    signal,
  })
  const commands = parseCommands(JSON.parse(result).edits)
  return {
    edits: commands,
    model: models.composer.file,
    device,
    elapsedMs: Math.round(performance.now() - start),
  }
}
