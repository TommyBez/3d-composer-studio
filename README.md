# 3D Composer Studio

A music studio in the browser. Describe a song in words, hum a part, play it by hand or draw it note by note, and hear it change while the loop keeps playing. Up to 32 tracks, played by 142 synthesized instruments, share one score across the arrangement, the note editor, the mixer, the 3D stage and the exports.

![The studio with the Disco example: arrangement, mixer and sound of a track](.github/studio.webp)

**To listen right away**, open the studio and choose one of the **Examples** on the first page, or press a style to start with a band that plays. There are 79 of them under **All styles**. Neither needs a microphone or keys.

## Getting started

You need Node.js 24 or later and pnpm 11.25.0. The tested setup is macOS on Apple Silicon with Chromium.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open [the studio on localhost](http://127.0.0.1:5173/). The WebAssembly synthesizer is already included. To try the optimized build, run `pnpm build`, then `pnpm start`, and open [the compiled version](http://127.0.0.1:4173/).

Both servers listen on the local interface. Browser storage is separate for each address and port. To move from one version to the other, export the project and use **Open a file**. The `dist` folder contains the client. The command and transcription APIs also need the server. This configuration is meant for a personal workstation. A Chromium browser can also install the page as an app, with its own window and icon.

## The studio

| Part        | What it is for                                                                                                                                                                            |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Arrangement | All the tracks over the bars and their chords. Click a chord to change it, the ruler to move the playhead, a clip to open its notes. Drag along the top of the ruler to repeat some bars. |
| Sound       | The instrument of the selected track, how it is shaped, its channel and the pattern it plays.                                                                                             |
| Notes       | A piano roll for pitched parts, a grid of pieces for drums, the waveform for a voice.                                                                                                     |
| Mixer       | A strip for each track: fader, pan, three bands, compressor, saturation, reverb and delay.                                                                                                |
| Master      | Tone, glue, warmth, width and loudness of the whole song, the room and the echo, with a spectrum and loudness meters.                                                                     |
| Stage       | The score in three dimensions, full screen with **F**. It is also the picture of the videos.                                                                                              |

### First listen

| Song              | What to try                                                                                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Disco · 122 BPM   | Listen to the offbeat piano. In **Sound**, turn Rotary speaker and Phaser off and on again on the organ.                                               |
| Vespers · 116 BPM | Solo the electric piano with **S**, then bring the backing back to hear how the bass responds.                                                         |
| Nocturne · 92 BPM | Isolate the flute melody and change its vibrato with **Motion**. The drums rest until the third bar: in **Sound**, **Plays in** decides it bar by bar. |

**Add instrument** opens the catalog, from keyboards, guitars and orchestra to synthesizers, drum kits and percussion from many traditions. Moving to a sound plays the part of the track with it while the song is stopped. Each choice becomes a new track, even when another track already has the same part. A double click on its name gives it a name of your own, which stems and MIDI files use too.

A **style** decides how the automatic parts play, from House and Drill to Bebop, Samba and Baroque. It never touches notes you or the composer have written, and new songs start on **Free**, with no style at all. **Add the band**, or **Switch to its band** when there is one already, brings in the usual instruments of the style. The first note you edit turns an automatic part into a written one, and the editor can always go back.

In **Sound**, **Attack** sets how quickly the note emerges, **Release** decides how much remains after it is let go, and **Touch** changes the energy and color of the attack. **Motion** acts differently on each instrument, for example on the flute's vibrato, the beating of the strings or the variability of the hits. These changes are heard from the next attack. A double click on any control brings it back to its usual value.

## Composing with words and singing

Voice commands and written requests use cloud models chosen by the server. Set `AI_GATEWAY_API_KEY` in the local `.env.local` file and restart the server. Each request may use Vercel credits. The key stays on the server and is excluded from Git.

While the microphone listens for commands, each phrase it picks up is sent as audio while you speak, to be transcribed, and its language is detected automatically. Where the network blocks WebSockets, as in some cloud workspaces, the phrase is sent whole when you stop speaking, and the words arrive a little later. The composer then receives the text and a description of the score, including any indication of detected singing. Recorded takes, imported files and video stay on the machine.

The microphone is opened without the browser's call processing, which can make the music sound muffled while it is on. The studio removes its own playback from the microphone signal instead. If a Bluetooth headset is connected, the studio prefers a built-in microphone, because using the headset's microphone lowers the quality of what you hear in it. Over speakers this works best when they and the microphone belong to the same device. With separate devices, commands may be understood a few seconds late, and a low bass playing alone may be mistaken for humming. Headphones avoid both.

With a composer ready, try these requests one at a time in an empty song.

1. “Four bars of disco at 122 BPM, two of D minor seventh, then F major seventh and G major. Play them with an organ.”
2. “Add a syncopated electric bass and tambourine. Leave room for the piano.”
3. “I'd like a house piano that hits the offbeats harder. Keep the chords.”
4. “Make it eight bars. The drums come in at the fifth.”
5. “Mix it like a warm record from the seventies, in a plate reverb.”

The composer is not tied to the styles. It can write every note, drum stroke, chord and rhythm by itself, leave a track silent in some bars, mix and master, and use a style only when you ask for a genre and it helps.

**Activity** shows the text, the returned instructions, the context, any rejected changes and the costs reported by the gateway. Each response depends on the model and the current score. If something fails, you can carry on with the manual controls.

**Record** separates notes from voice. Melody, bass and piano turn singing into editable events, even without a composer. To give the chords your own rhythm, sing repeated syllables on one pitch into the **Piano** track. With **Voice**, the project keeps your take untouched and plays a finished version of it: tuned to the chords, leveled, cleaned of room noise and harsh sibilants, and placed in front of a backing that makes room for it. **Choir** adds harmonies that follow the chords, **High voice** and **Deep** change register, and **Original** plays the take as recorded. The program does not generate speech. To record a clean tune, use headphones and sing one note at a time after the four-beat count-in.

## Playing by hand

**K** opens a keyboard for the selected track: play it with the letters of the computer, with a MIDI keyboard or on the screen. Drums become pads. **Record** counts four beats and writes what you play into the loop, on the grid you choose and with its swing, or exactly as played. A whole take is one step of undo.

To work on a few bars, drag along the top of the ruler, or press **L** for the bars around the playhead. Only they go round, and what you play, hum or sing is written in them alone: the rest of the part stays as it was.

## Sound and exports

One audio engine written in Rust plays, mixes and finishes the song, live and in the exports, so a file sounds like what you hear. Every track has its own channel strip, and every instrument was measured on every part, so that changing the sound of a track does not upset the mix. Room, plate, hall and cathedral are algorithmic reverbs, and the finishing ends in a limiter that also catches the peaks between the samples.

| Export  | What you get                                                                                                                                                                                                                                                               |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mix     | A stereo WAV at 16, 24 or 32 bit and 44.1 to 96 kHz, or an MP3 at 320 kbit/s, as mixed or brought to the loudness of streaming services (−14 LUFS), of a loud master (−9) or of broadcast (−23). The window shows its waveform, loudness and true peak before you save it. |
| Stems   | A WAV for each track, aligned, in one archive.                                                                                                                                                                                                                             |
| Video   | The stage with the music, in landscape, vertical or square.                                                                                                                                                                                                                |
| MIDI    | Notes, dynamics, chords and tempo, a track for each instrument.                                                                                                                                                                                                            |
| Project | Everything, with the recorded voice, to open it again here or in another browser.                                                                                                                                                                                          |

Mix, stems and video can repeat without a seam or have an ending, for as many laps as you like. The window starts to render as soon as it opens, on up to eight cores of the computer, and proposes a file name that says which version it is. MP3 files are encoded by [LAME](https://lame.sourceforge.io).

The studio saves your songs in the browser (IndexedDB) as you work. **Songs and examples**, in the project menu, opens, duplicates, renames and deletes them. Export a project to keep a copy elsewhere.

**To bring something in**, drop a file anywhere on the window. A project opens as it was. A MIDI file becomes a song, up to 128 bars of it: its tracks take the closest instruments, and its chords are read from the markers or from the notes, so that you can add automatic parts around them. A WAV or an MP3 becomes the voice.

The current music format covers 1 to 128 bars in 4/4, one chord per bar and 55–200 BPM. The stage uses WebGL 2 and has a 2D fallback view. Video encoding requires WebCodecs with H.264/AAC or VP9/Opus.

## Keyboard

| Key                     | Action                                                                  |
| ----------------------- | ----------------------------------------------------------------------- |
| Space · Home            | Play or pause · back to start                                           |
| ⌘/Ctrl + K              | Ask the composer                                                        |
| M                       | Start or stop listening for commands                                    |
| H · V                   | Sing a melody to turn into notes · keep the voice                       |
| K                       | Play by hand: letters are keys, Z and X change octave, C and V how hard |
| L                       | Repeat some bars, or stop                                               |
| C                       | Metronome                                                               |
| F · Esc                 | Stage · close or stop                                                   |
| ⌘/Ctrl + Z · with Shift | Undo · redo                                                             |
| ?                       | All the shortcuts, with those of the note editor                        |

## Development and tests

```sh
pnpm typecheck
pnpm test
pnpm exec playwright install chromium
pnpm test:e2e
```

The standard tests replay recorded responses locally and use test audio inputs. The browser test server uses port 5188 and disables the cloud key.

To change the audio engine, install Rust and the WebAssembly target. `pnpm dsp` runs the native tests and recompiles `public/instruments.wasm` from [dsp/src](dsp/src). After changing the module, reload the page, and rebuild if you use `pnpm start`.

```sh
rustup target add wasm32-unknown-unknown
pnpm dsp
```
