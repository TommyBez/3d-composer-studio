import { test } from "node:test"
import assert from "node:assert/strict"
import { synthSounds, type SynthSound } from "../src/music/catalog.ts"
import { handPatterns } from "../src/music/hands.ts"
import { arrangeTrack } from "../src/music/score.ts"
import { session, setTrack, tracks, type Channel, type PlayedRole } from "../src/music/session.ts"
import { feels, styleInfo, styles, type Beat, type Style } from "../src/music/styles.ts"
import { chordAt, mod } from "../src/music/theory.ts"

// Arranged by code in score.ts, so they have no patterns.
const original: Style[] = ["Disco", "House", "Funk", "Lo-fi", "Techno", "Ambient"]
const presets = styles.filter((style) => !original.includes(style))
const patterns = (style: Style) => {
  const groove = styleInfo[style].groove
  assert.ok(groove, `${style}: manca il groove`)
  return groove
}
const strokes = /^[Xxo.-]+$/
const lanes = "kick snare rim clap hat pedal open ride bell crash tom mid high cowbell".split(" ")

function checkGrid(grid: string, allowed: RegExp, where: string) {
  assert.match(grid, allowed, `${where}: caratteri non ammessi in ${grid}`)
  assert.ok(grid.length > 0 && grid.length % 16 === 0, `${where}: ${grid} dura ${grid.length} sedicesimi`)
  // Un pattern può cominciare con la nota anticipata alla fine del giro precedente.
  assert.ok(grid[0] !== "-" || grid.at(-1) !== ".", `${where}: ${grid} tiene una nota mai attaccata`)
  assert.doesNotMatch(grid, /\.-/, `${where}: ${grid} tiene un silenzio`)
}
const attacks = (grid: string) => /[^.-]/.test(grid)

test("ogni stile ha un tempo tipico dentro i suoi limiti e un'intenzione valida", () => {
  for (const style of styles) {
    const { bpm, range, swing, swings, feel, duck } = styleInfo[style]
    const [slowest, fastest] = range
    assert.ok(slowest >= 55 && fastest <= 200 && slowest < fastest, `${style}: limiti ${range}`)
    assert.ok(bpm >= slowest && bpm <= fastest, `${style}: ${bpm} BPM fuori da ${range}`)
    assert.ok(swing >= 0 && swing <= 1 && [8, 16].includes(swings), `${style}: swing`)
    assert.ok(feels.includes(feel) && duck >= 0 && duck <= 1.2, `${style}: feel o duck`)
  }
})

test("ogni organico ha almeno quattro musicisti, con suoni esistenti e adatti alla loro parte", () => {
  for (const style of styles) {
    const { band } = styleInfo[style]
    assert.ok(band.length >= 4 && band.length <= 8, `${style}: ${band.length} musicisti`)
    for (const [role, sound] of band) {
      assert.ok(synthSounds.includes(sound), `${style}: ${sound} non esiste`)
      assert.ok(tracks[role].sounds.includes(sound), `${style}: ${sound} non può suonare ${role}`)
    }
    assert.ok(
      band.some(([role]) => role !== "lead" && role !== "bass"),
      `${style}: nessuno accompagna`,
    )
    const players = band.map((player) => player.join())
    assert.equal(new Set(players).size, players.length, `${style}: due musicisti uguali`)
  }
})

test("ogni stile, tranne i sei originali, è scritto con una grammatica valida e non tace mai", () => {
  for (const style of original) assert.equal(styleInfo[style].groove, undefined)
  for (const style of presets) {
    const { drums, fill, bass, harmony, piano, arp, percussion, lead, gate } = patterns(style)
    const checkBeat = (beat: Beat) => {
      for (const [lane, grid] of Object.entries(beat)) {
        assert.ok(lanes.includes(lane), `${style}: ${lane}`)
        checkGrid(grid, strokes, `${style}, ${lane}`)
      }
      assert.ok(Object.values(beat).some(attacks), `${style}: batteria muta`)
    }
    drums.forEach(checkBeat)
    if (fill) {
      checkBeat(fill)
      for (const grid of Object.values(fill)) assert.equal(grid.length, 16, `${style}: fill di una battuta`)
    }
    const parts = { harmony, piano, percussion, bass, arp }
    for (const [name, grids] of Object.entries(parts)) {
      const allowed = name === "bass" ? /^[0-8<>x.-]+$/ : name === "arp" ? /^[1-8.-]+$/ : strokes
      assert.ok(grids.length, `${style}: manca ${name}`)
      for (const grid of grids) {
        checkGrid(grid, allowed, `${style}, ${name}`)
        assert.ok(attacks(grid), `${style}, ${name}: ${grid} è muto`)
      }
    }
    assert.ok(
      lead.some((bar) => bar.length),
      `${style}: melodia vuota`,
    )
    for (const bar of lead)
      assert.ok(
        bar.every((at, i) => Number.isInteger(at) && at >= 0 && at < 16 && (!i || at > bar[i - 1])),
        `${style}: attacchi ${bar}`,
      )
    assert.ok(gate >= 0.3 && gate <= 1, `${style}: gate ${gate}`)
  }
})

test("ogni genere offre variazioni diverse e due stili non hanno mai lo stesso ritmo", () => {
  const seen = new Map<string, Style>()
  for (const style of presets) {
    const { drums, bass, harmony, piano } = patterns(style)
    if (style !== "Free") {
      assert.ok(drums.length >= 3 && bass.length >= 3, `${style}: poche variazioni di basso o batteria`)
      assert.ok(harmony.length >= 2 && piano.length >= 2, `${style}: pochi accompagnamenti`)
    }
    for (const part of [drums.map((beat) => JSON.stringify(beat)), bass, harmony, piano])
      assert.equal(new Set(part).size, part.length, `${style}: variazioni uguali`)
    const rhythm = JSON.stringify([drums, bass])
    assert.ok(!seen.has(rhythm), `${style} e ${seen.get(rhythm)} suonano lo stesso ritmo`)
    seen.set(rhythm, style)
  }
})

const play = (style: Style, progression: string[], role: PlayedRole, patch: Partial<Channel>) =>
  arrangeTrack(setTrack({ ...session(), style, progression }, role, { enabled: true, ...patch }), role)
const tonesOf = (name: string) => {
  const { root, bass, tones } = chordAt(name)
  return new Set([bass, ...tones.map((t) => mod(root + t, 12))])
}

test("ogni battuta del basso entra sulla fondamentale, perché l'accordo può essere cambiato", () => {
  for (const style of presets)
    for (const line of patterns(style).bass) {
      const bars = line.match(/.{16}/g)!
      for (const [i, bar] of bars.entries()) {
        // The note of the first beat, or the one held from the previous bar.
        const first =
          bar[0] === "-"
            ? bars
                .at(i - 1)!
                .match(/[^.-]/g)!
                .at(-1)
            : /[^.x-]/.exec(bar)?.[0]
        assert.ok(!first || "18".includes(first), `${style}: ${bar} entra su ${first}`)
        // An approach leads to the next bar, nothing may come after it.
        assert.ok(!/[<>][^\d]*\d/.test(bar), `${style}: ${bar} torna indietro`)
      }
    }
  const progression = ["C", "G/B", "Am", "Fm9", "Dm7", "G7b13", "Bm7b5", "E7alt"]
  for (const style of presets)
    for (let variant = 0; variant < 12; variant++)
      for (const [bar, name] of progression.entries()) {
        const line = play(style, progression, "bass", { instrument: "electric", variant })
        const first = line.find((n) => n.at >= bar * 4 && n.at < bar * 4 + 4 && n.length > 0.1)
        assert.ok(!first || tonesOf(name).has(first.pitch % 12), `${style} ${variant}: ${name}`)
      }
})

test("il basso rispetta le alterazioni scritte nell'accordo", () => {
  const pitches = (progression: string[], style: Style, variant: number) =>
    new Set(
      play(style, progression, "bass", { instrument: "upright", variant })
        .filter((n) => n.at >= 4 && n.at < 7)
        .map((n) => n.pitch % 12),
    )
  // The sixth degree over G7b13 is E flat, the ninth over A7b9 is B flat.
  const thirteenth = pitches(["Dm7", "G7b13", "Cmaj7", "Cmaj7"], "Bebop", 0)
  assert.ok(thirteenth.has(3) && !thirteenth.has(4))
  const ninth = pitches(["Em7", "A7b9", "Dmaj7", "Dmaj7"], "Bebop", 2)
  assert.ok(ninth.has(10) && !ninth.has(11))
})

test("i pattern che portano una clave ne tengono la direzione in ogni variazione", () => {
  // Son, rumba and bossa. A two-bar pattern moves at half the speed.
  const claves = [
    [0, 3, 6, 10, 12],
    [0, 3, 7, 10, 12],
    [0, 3, 6, 10, 13],
  ]
  const side = (grid: string) => {
    const step = grid.length / 16
    const strokes = (turn: number) =>
      Math.max(
        ...claves.map((clave) => clave.filter((t) => /[^.-]/.test(grid[((t + turn) % 16) * step])).length),
      )
    return Math.sign(strokes(0) - strokes(8))
  }
  const threeTwo = 1
  const twoThree = -1
  const carried: [Style, SynthSound[], number][] = [
    ["Bossa nova", ["claves"], threeTwo],
    ["Salsa", ["claves", "timbales"], threeTwo],
    ["Cha-cha", ["claves"], threeTwo],
    ["Highlife", ["claves", "agogo"], threeTwo],
    ["Samba", ["claves", "agogo"], twoThree],
  ]
  for (const [style, sounds, direction] of carried) {
    const { drums, harmony } = patterns(style)
    const grids = [
      ...sounds.flatMap((sound) => handPatterns(sound, style)!),
      ...drums.flatMap(({ rim = "", bell = "" }) => [rim, bell]),
      ...(style === "Samba" ? harmony : []),
      // A backbeat on the rim or a plain figure is not a clave.
    ].filter((grid) => grid.replace(/[.-]/g, "").length >= 5)
    assert.ok(grids.length >= 3, style)
    for (const grid of grids) {
      // The timbales end one of their bars with a roll on the low drum.
      if (/222$/.test(grid)) continue
      assert.equal(side(grid), direction, `${style}: ${grid}`)
    }
  }
  // The montuno is in the air on the three side and stays there.
  const [first, second] = patterns("Salsa").piano
  for (const grid of [first, second]) assert.match(grid, /^-x\.x\.x\.x/)

  // As played: the two bars of the bossa clave alternate in every variation.
  for (let variant = 0; variant < 12; variant++)
    for (const length of [4, 8]) {
      const progression = Array(length).fill("C")
      const rim = play("Bossa nova", progression, "drums", { variant }).filter((n) => n.pitch === 37)
      const hits = play("Bossa nova", progression, "percussion", { instrument: "claves", variant })
      for (const part of [rim, hits])
        for (let bar = 0; bar < length; bar++) {
          const [at] = part.filter((n) => Math.floor(n.at / 4) === bar).map((n) => n.at % 4)
          assert.equal(at, bar % 2 ? 1 : 0, `variazione ${variant}, battuta ${bar + 1}`)
        }
    }
})

test("archi e cori cambiano accordo sulla battuta, il montuno e la bossa possono anticiparlo", () => {
  const progression = ["C", "Fm", "G", "Am", "Dm7", "G7b9", "Em7", "A7"]
  for (const style of presets)
    for (const role of ["harmony", "piano"] as const)
      for (let variant = 0; variant < 12; variant++)
        for (const { at, pitch } of play(style, progression, role, { instrument: "strings", variant }))
          assert.ok(
            tonesOf(progression[Math.floor(at / 4)]).has(pitch % 12),
            `${style} ${role} ${variant}: ${pitch} al movimento ${at}`,
          )
  const early = (style: Style, role: PlayedRole) =>
    play(style, ["C", "Fm"], role, { instrument: "piano" }).filter((n) => n.at >= 3.5 && n.at < 4)
  for (const notes of [early("Salsa", "piano"), early("Bossa nova", "harmony")]) {
    assert.ok(notes.length)
    assert.ok(notes.every((n) => tonesOf("Fm").has(n.pitch % 12)))
  }
})

test("gli arpeggi restano nell'estensione del loro strumento senza spezzare il disegno", () => {
  const progression = ["C", "Am", "B", "F#", "Bbm9", "Eb13", "D7", "G/B"]
  for (const style of presets) {
    const { arp } = patterns(style)
    for (const [role, instrument] of styleInfo[style].band)
      if (role === "arp")
        for (const [variant, grid] of arp.entries()) {
          const notes = play(style, progression, "arp", { instrument, variant })
          for (let bar = 0; bar < progression.length; bar++) {
            const start = (bar * 16) % grid.length
            const digits = grid.slice(start, start + 16).match(/\d/g) ?? []
            const pitches = notes.filter((n) => Math.floor(n.at / 4) === bar).map((n) => n.pitch)
            assert.equal(pitches.length, digits.length)
            // A higher digit is a higher note: none was folded into another octave.
            for (let i = 1; i < digits.length; i++)
              assert.equal(
                Math.sign(pitches[i] - pitches[i - 1]),
                Math.sign(+digits[i] - +digits[i - 1]),
                `${style} ${instrument}: ${grid} su ${progression[bar]}`,
              )
          }
        }
  }
})
