import type { SynthSound } from "./catalog.ts"
import type { Style } from "./session.ts"

// What the hands of a tradition play, in sixteenths. The digits are the hits
// of the instrument in the order of the catalogue and the letters are the same
// hits played softly. 4 is the first hit with the second, 5 with the third.
// Variations mix the entries of a list bar by bar, so those that carry a clave
// must all begin on the same side of it: three and two, but two and three in
// the samba.
export const traditions: Partial<Record<SynthSound, string[]>> = {
  // Tumbao: heel and toe keep the time, slap on two, open tones on four.
  congas: ["cc3ccc11cc322c11", "cc3c1c11cc3c2c22", "c.3.c.11c.32.c11", "1c3c11c31c3c1122"],
  // Martillo.
  bongos: ["1aaa1a2a1aaa1a2a", "1aaa1a2a1a1a1a22", "1a1aa12a1aaa1122"],
  // Cascara on the shell in 3-2 clave.
  timbales: ["1.1a.a.11.a.1a.a", "1.a1.a.11.a.a1.a", "1.1a.a.11.a.1222"],
  // Tresillo.
  cowbell: ["1..1..1.1..1..1.", "1..1..1...1.1...", "1..1..1.a..1.a1."],
  claves: ["1..1..1...1.1...", "1..1..1...1.1..1", "1..1...1..1.1..."],
  woodblock: ["1..2..1...2.1...", "1.1.2..1.1..2.2.", "1.12.12.1.12.2.."],
  // One long scrape, two short.
  guiro: ["2...1.1.2...1.1.", "2..11.1.2..11.1.", "2...1.112...1.1."],
  // Teleco-teco.
  agogo: ["1.1.22.1.1.2.22.", "1.1.22.1.1.22.1.", "1.1.2.1.2.11.22."],
  // Baiao: the open note is the offbeat.
  triangle: ["bb1bbb1bbb1bbb1b", "b.1bb.1bb.1bb.1b", "bb1.bb1bbb1.b11b"],
  castanets: ["1...1aa11...1.1.", "1.aa1.1.1.aa1.1.", "1..11.1.1aaa1.1."],
  clap: ["....1.......1...", "....1..1....1...", "....1.......1.11", "....1.......1..1"],
  snap: ["....1.......1...", "....1.......1.1.", "....1.....1.1..."],
  sleigh: ["1.a.1.a.1.a.1.a.", "1...1...1...1...", "1.aa1.aa1.aa1.aa"],
  cuica: ["1..2.1..2..1.2..", "1.2..1.21..2.11.", "..1.2..1..1.2.2."],
  // The low drum of the samba leans on the second beat.
  surdo: ["2...1...2...1.1.", "2..b1...2..b1..1", "2...1..12...1.11"],
  cajon: ["1.c.3.c1.c1.3.cc", "1.cc3.c11.c.3.c3", "1.c13.c.1.113.c."],
  djembe: ["1..3..221.1.3.22", "1.b31.221.b31.22", "3.b2.31.3.b2.311"],
  // Maqsum, saidi and malfuf.
  darbuka: ["1.2.bb2.1.bb2.bb", "1.2.bb1.1.bb2.bb", "1bb2bb2b1bb2bb2b"],
  // Keherwa and its variations.
  tabla: ["4.1.2.3.2.a.5.2.", "4.1b2.3b2.ab5.2b", "4.b42.1.3.b32.12"],
  taiko: ["1.a.1.a.1.a.1.11", "1..1..1.1..133..", "1...22.21.1.2222", "1aa1aa1a1aa13333"],
}

// The same instrument somewhere else.
export const dialects: Partial<Record<Style, Partial<Record<SynthSound, string[]>>>> = {
  // As slow as the clave on the rim of the drums: it takes two bars.
  "Bossa nova": {
    claves: [
      "1.....1.....1.......1.....1.....",
      "1.....1.......1.....1.....1.....",
      "1.....1.....1.......1...1.......",
    ],
  },
  "Cha-cha": {
    // Slap on two, the open tones on four and its offbeat.
    congas: ["c...3...c...1.1.", "c...3...c.a.1.1.", "c.c.3.c.c.c.1.1."],
    cowbell: ["1...1...1...1...", "1...1.a.1...1.a.", "1..a1...1..a1.1."],
    // One clave for every two tumbaos.
    claves: [
      "1.....1.....1.......1...1.......",
      "1.....1.......1.....1...1.......",
      "1.....1.....1.......1...1.....a.",
    ],
  },
  Bachata: {
    bongos: ["1.a.1.a.1.a.2...", "1.a.1.a.1.aa2.2.", "1aa.1aa.1aa.2.a."],
    guiro: ["1.aa1.aa1.aa1.aa", "1.a.1.aa1.a.1.aa", "1.aa1.aa1.aa11aa"],
  },
  // One long scrape on each beat, two short after it.
  Merengue: { guiro: ["2.112.112.112.11", "2.112.112.112111", "2...2.112...2.11"] },
  Cumbia: { guiro: ["2.112.112.112.11", "2.1.2.112.1.2.11", "2.112.112.112111"] },
  Salsa: {
    // The low drum answers on the three side of the clave.
    congas: ["cc322c11cc3ccc11", "cc3c2c22cc3c1c11", "c.32.c11c.3.c.11", "1c3c11221c3c11c3"],
    // The mambo bell.
    cowbell: ["1.a.1aa.1.a.1aa1", "1.1a1.1a.a1a1.1a", "1.a.1.a.1.a.1.a."],
  },
  // Two and three, like the tamborim and the cavaquinho.
  Samba: { claves: ["1.1.11.1.1.1.11.", "1.1.11.1.1.11.1.", "..1..1..1..1..1."] },
  // The gankogui, on the same side of the clave as the rim.
  Highlife: { agogo: ["2..1..1...1.1...", "2.11.1.1.11.1.1.", "2..1...1..1.1..."] },
  Flamenco: {
    clap: ["..1.1.1...1.1.1.", "a.1.1.1.a.1a1.1.", "..1a1.1...1a1.11"],
    cajon: ["1.c3.c2.1.c3c.2c", "1cc3.c2.1cc3cc22", "1..3..2.1.33.32."],
  },
  Phonk: { cowbell: ["1.1a1.11a11.1.1.", "1..1..1.1.1a1.1.", "11.1a.1.11.1a11."] },
  Epic: { taiko: ["1..1..1.1..1..1.", "1.aa1.aa1.1a1111", "1...1...1.1.1.11"] },
  Cinematic: { taiko: ["1.........a.1...", "1.......1.....11", "1.....1.....a.1."] },
  March: { triangle: ["1.......1.......", "1...1...1...1...", "1...1.1.1...1.1."] },
  // Nothing but a single stroke that rings.
  Classical: { triangle: ["1...............", "1.......1.......", "1...........1.1."] },
  Baroque: { castanets: ["1...1.1.1...1.1.", "1.111.1.1.111.1.", "1.1.1.111.1.1.1."] },
}

export const handPatterns = (sound: SynthSound, style: Style) => dialects[style]?.[sound] ?? traditions[sound]
