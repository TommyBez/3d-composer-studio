# 3D Composer Studio

A music studio for composing by voice, humming a part and changing the sound while the loop keeps playing. Eight tracks share one score across the mixer, the 3D projection and the exports.

**To listen right away**, open the studio and choose **Play the demo**. If you already have a song open, use the **3D Composer Studio → Example songs** menu. You can edit the three examples without a microphone, keys or installed models.

## Getting started

You need Node.js 24 or later and pnpm 11.25.0. The tested setup is macOS on Apple Silicon with Chromium.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open [the studio on localhost](http://127.0.0.1:5173/). The WebAssembly synthesizer is already included. To try the optimized build, run `pnpm build`, then `pnpm start`, and open [the compiled version](http://127.0.0.1:4173/).

Both servers listen on the local interface. Browser storage is separate for each address and port. To move from one version to the other, export the project and use **Open project**. The `dist` folder contains the client. The command and transcription APIs also need the server. This configuration is meant for a personal workstation.

## First listen

| Song | What to try |
| --- | --- |
| [Disco](docs/disco.helium) · 122 BPM | Listen to the offbeat piano. In **Mixer → Chords**, turn Leslie and Phaser off and on again on the organ. |
| [Vespers](docs/vespro.helium) · 116 BPM | Solo the electric piano, then bring the backing back to hear how the bass responds. |
| [Nocturne](docs/notturno.helium) · 92 BPM | Isolate the flute melody and change its vibrato with **Synthesis → Motion**. |
| [Funk](docs/sessione-funk.helium) · 120 BPM | Load the file with **Open project** in the menu. The melodic part comes from a twelve-note recognition test. |

In **Mixer**, open a track by its name. The speaker next to the instrument plays an excerpt while the song is stopped, even on a channel that is turned off. **S** isolates a track during playback. **Notes** lets you add or remove events, choose their length and set the accents.

In **Synthesis**, **Attack** sets how quickly the note emerges, **Release** decides how much remains after it is let go, and **Touch** changes the energy and color of the attack. **Motion** acts differently on each instrument, for example on the flute's vibrato, the beating of the strings or the variability of the hits. Synthesis changes are heard from the next attack. The reset button returns the four controls to the center.

## Composing with words and singing

For voice commands, install Whisper with `pnpm models speech` (about 574 MB). Transcription happens on the studio's machine. Click the model name next to the request to choose the composer and the microphone language.

To interpret written or transcribed commands, configure one of these two modes.

- **Cloud**. Set `AI_GATEWAY_API_KEY` in the local `.env.local` file and restart the server. When the key is configured, the first choice is Gemini Helium direct. Each request may use Vercel credits. The server sends the text and a description of the score, including any indication of detected singing. Audio and video stay on the machine. The key stays on the server and is excluded from Git.
- **Local**. `pnpm models composer` installs quantized Qwen3.5-4B (about 2.74 GB). Select **Qwen · Local**. The first request includes loading the model. To install both local models, use `pnpm models`. The script requires `curl` and checks the size and SHA-256 digest of each file.

With a composer ready, try these requests one at a time in an empty song.

1. “Four bars of disco at 122 BPM, two of D minor seventh, then F major seventh and G major. Play them with an organ.”
2. “Add a syncopated electric bass and tambourine. Leave room for the piano.”
3. “I'd like a house piano that hits the offbeats harder. Keep the chords.”
4. “Keep the same notes and shorten the piano's release.”

**Activity** shows the text, the model, the returned instructions, the context, any rejected changes and the costs reported by the gateway. Each response depends on the model and the current score. If something fails, you can carry on with the manual controls.

**Record or import** separates notes from voice. Melody, bass and piano turn singing into editable events, even without a composer. To give the chords your own rhythm, sing repeated syllables on one pitch into the **Piano** track. With **Voice**, the project keeps your take and can change its pitch, formants and space. The program does not generate speech. To record a clean tune, use headphones and sing one note at a time after the four-beat count-in.

## Controls and files

| Key | Action |
| --- | --- |
| Space · Home | Play or pause · back to start |
| M | Start or stop listening for commands |
| H · V | Sing a melody to turn into notes · keep the voice |
| F · Esc | Full-screen projection · close or stop |
| ⌘/Ctrl + Z · with Shift | Undo · redo |

The studio saves the latest project in IndexedDB. From **Export** you can download a `.helium` project with any recording, a 24-bit 44.1 kHz stereo WAV, a multitrack MIDI file or a 1080p video of one loop. MIDI keeps the notes and dynamics. To get back the same sounds, effects and any vocals, use the project or the WAV.

The current music format covers one to eight bars in 4/4, one chord per bar and 55–200 BPM. The projection uses WebGL 2 and has a 2D fallback view. Video encoding requires WebCodecs with H.264/AAC or VP9/Opus.

## Development and tests

```sh
pnpm typecheck
pnpm test
pnpm exec playwright install chromium
pnpm test:e2e
```

The standard tests replay recorded responses locally and use test audio inputs. The browser test server uses port 5188 and disables the cloud key.

To change the synthesizer, install Rust and the WebAssembly target. `pnpm dsp` runs the native tests and recompiles `public/instruments.wasm` from [dsp/src](dsp/src). After changing the module, reload the page, and rebuild if you use `pnpm start`.

```sh
rustup target add wasm32-unknown-unknown
pnpm dsp
```

- `pnpm timbres` requires FFmpeg with the ebur128 filter and creates five comparisons of instruments without effects in `prove/timbri`.
- `pnpm examples` requires Chromium and the compiled server running on port 4173. It exports the four projects and the two intermediate stages of Nocturne to `prove/esempi`. Both commands accept an empty destination folder as an argument, for example `pnpm examples prove/seconda-prova`.
- `pnpm reports` regenerates the model reports from the saved responses. The separate `compare*.mjs` scripts can instead make paid calls if configured.

[Technical choices and sources](docs/ricerca.md) · [Verification method and limits](docs/verifica.md)
