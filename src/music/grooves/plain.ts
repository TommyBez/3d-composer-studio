import type { StyleInfo } from "../styles.ts"

// A plain pulse, the starting point of a song without a style.
export const plain: StyleInfo = {
  bpm: 120,
  range: [55, 200],
  swing: 0,
  swings: 16,
  feel: "live",
  duck: 0.48,
  calm: false,
  band: [
    ["drums", "live"],
    ["bass", "electric"],
    ["harmony", "synth"],
    ["piano", "piano"],
  ],
  groove: {
    drums: [
      { kick: "X.......x.......", snare: "....X.......X...", hat: "x.o.x.o.x.o.x.o." },
      { kick: "X.....x...x.....", snare: "....X.......X...", hat: "x.x.x.x.x.x.x.x." },
      { kick: "X...x...x...x...", snare: "....X.......X...", hat: "..x...x...x...x." },
      { kick: "X.........x.....", snare: "........X.......", hat: "x...o...x...o..." },
    ],
    fill: { snare: "....X...o.x.x.X." },
    bass: ["1-------1-----5-", "1-----1-5---8---", "1---1---1---1---", "1-------5-------1-----3-5-----<-"],
    harmony: ["X---------------", "X-------x-------", "X-----x---------"],
    piano: ["X---x---x---x---", "X-----x---x-----", "X-x-x-x-X-x-x-x-"],
    arp: ["1.2.3.4.3.2.3.2.", "1.2.3.4.5.4.3.2.", "1...3...4...3..."],
    lead: [
      [0, 4, 8, 12],
      [0, 6, 8],
      [0, 2, 4, 8, 12],
    ],
    gate: 0.85,
    percussion: ["x.o.x.o.x.o.x.o.", "..x...x...x...x.", "x.ooX.oox.ooX.oo"],
  },
}
