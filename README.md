# 3D Composer Studio

A music studio for composing by voice, humming a part and changing the sound while the loop keeps playing. Up to 32 tracks, played by 142 synthesized instruments, share one score across the mixer, the 3D projection and the exports.

**To listen right away**, open the studio and use the **3D Composer Studio → Example songs** menu. You can edit the three examples without a microphone or keys.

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
| Disco · 122 BPM | Listen to the offbeat piano. In **Mixer → Chords**, turn Leslie and Phaser off and on again on the organ. |
| Vespers · 116 BPM | Solo the electric piano, then bring the backing back to hear how the bass responds. |
| Nocturne · 92 BPM | Isolate the flute melody and change its vibrato with **Synthesis → Motion**. |

In **Mixer**, open a track by its name. The speaker next to the instrument plays an excerpt while the song is stopped, even on a channel that is turned off. **S** isolates a track during playback. **Notes** lets you add or remove events, choose their length and set the accents.

**Add instrument** opens the catalog, from keyboards, guitars and orchestra to synthesizers, drum kits and percussion from many traditions. Each choice becomes a new track, even when another track already has the same part.

**Style preset** offers 79 starting points, from House and Drill to Bebop, Samba and Baroque. A preset decides how the automatic parts play. It never touches notes you or the composer have written, and new songs start on **Free**, with no style at all. **Add the band** also brings in the usual instruments of the preset.

In **Synthesis**, **Attack** sets how quickly the note emerges, **Release** decides how much remains after it is let go, and **Touch** changes the energy and color of the attack. **Motion** acts differently on each instrument, for example on the flute's vibrato, the beating of the strings or the variability of the hits. Synthesis changes are heard from the next attack. The reset button returns the four controls to the center.

## Composing with words and singing

Voice commands and written requests use cloud models chosen by the server. Set `AI_GATEWAY_API_KEY` in the local `.env.local` file and restart the server. Each request may use Vercel credits. The key stays on the server and is excluded from Git.

While the microphone listens for commands, each phrase it picks up is sent as audio while you speak, to be transcribed, and its language is detected automatically. Where the network blocks WebSockets, as in some cloud workspaces, the phrase is sent whole when you stop speaking, and the words arrive a little later. The composer then receives the text and a description of the score, including any indication of detected singing. Recorded takes, imported files and video stay on the machine.

The microphone is opened without the browser's call processing, which can make the music sound muffled while it is on. The studio removes its own playback from the microphone signal instead. If a Bluetooth headset is connected, the studio prefers a built-in microphone, because using the headset's microphone lowers the quality of what you hear in it. Over speakers this works best when they and the microphone belong to the same device. With separate devices, commands may be understood a few seconds late, and a low bass playing alone may be mistaken for humming. Headphones avoid both.

With a composer ready, try these requests one at a time in an empty song.

1. “Four bars of disco at 122 BPM, two of D minor seventh, then F major seventh and G major. Play them with an organ.”
2. “Add a syncopated electric bass and tambourine. Leave room for the piano.”
3. “I'd like a house piano that hits the offbeats harder. Keep the chords.”
4. “Keep the same notes and shorten the piano's release.”

The composer is not tied to the presets. It can write every note, drum stroke, chord and rhythm by itself, add and remove instruments, and use a preset only when you ask for a genre and it helps.

**Activity** shows the text, the returned instructions, the context, any rejected changes and the costs reported by the gateway. Each response depends on the model and the current score. If something fails, you can carry on with the manual controls.

**Record or import** separates notes from voice. Melody, bass and piano turn singing into editable events, even without a composer. To give the chords your own rhythm, sing repeated syllables on one pitch into the **Piano** track. With **Voice**, the project keeps your take untouched and plays a finished version of it: tuned to the chords, leveled, cleaned of room noise and harsh sibilants, and placed in front of a backing that makes room for it. **Choir** adds harmonies that follow the chords, **High voice** and **Deep** change register, and **Original** plays the take as recorded. The program does not generate speech. To record a clean tune, use headphones and sing one note at a time after the four-beat count-in.

## Controls and files

| Key | Action |
| --- | --- |
| Space · Home | Play or pause · back to start |
| M | Start or stop listening for commands |
| H · V | Sing a melody to turn into notes · keep the voice |
| F · Esc | Full-screen projection · close or stop |
| ⌘/Ctrl + Z · with Shift | Undo · redo |

The studio saves the latest project in IndexedDB. From **Export** you can download a `.composer` project with any recording, a 24-bit 44.1 kHz stereo WAV, a multitrack MIDI file or a 1080p video of one loop. MIDI keeps the notes and dynamics. To get back the same sounds, effects and any vocals, use the project or the WAV.

The current music format covers 1 to 32 bars in 4/4, one chord per bar and 55–200 BPM. The projection uses WebGL 2 and has a 2D fallback view. Video encoding requires WebCodecs with H.264/AAC or VP9/Opus.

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
