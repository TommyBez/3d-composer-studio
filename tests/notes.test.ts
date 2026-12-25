import assert from "node:assert/strict"
import { test } from "node:test"
import { maxNotes } from "../src/music/notation.ts"
import { session, type Note } from "../src/music/session.ts"
import {
  add,
  bestTop,
  copy,
  described,
  highest,
  hitRows,
  humanize,
  isLoose,
  lineAfter,
  lineBefore,
  lowest,
  move,
  nearestLine,
  noteAt,
  noteBox,
  notesIn,
  paste,
  quantize,
  remove,
  snap,
  step,
  stretch,
  strokesIn,
  transpose,
  trim,
  weigh,
  type View,
} from "../src/ui/dock/notes/editing.ts"

const note = (at: number, pitch = 60, length = 1, velocity = 0.8): Note => ({ at, length, pitch, velocity })
const keys = Array.from({ length: highest - lowest + 1 }, (_, i) => highest - i)
const frame = { beats: 16, rows: keys, least: 0.25 }
const brief = (notes: Note[]) => notes.map(({ at, pitch, length }) => [at, pitch, length])
const view: View = {
  beats: 16,
  rows: keys,
  beat: 40,
  row: 12,
  left: 0,
  top: (highest - 72) * 12,
  width: 640,
  height: 192,
}

test("Le linee della griglia sono esatte, anche nelle terzine", () => {
  assert.equal(lineBefore(1.99, 4), 1.75)
  assert.equal(lineBefore(0.75, 4), 0.75)
  assert.equal(lineBefore(2 / 3, 3), 2 / 3)
  assert.equal(lineAfter(0.7, 3), 1)
  assert.equal(nearestLine(1.4, 3), 4 / 3)
  // Un tempo tra le linee raggiunge prima la più vicina, poi prosegue sulla griglia.
  assert.equal(step(0.09, 1, 4), 0.25)
  assert.equal(step(0.09, -1, 4), 0)
  assert.equal(step(0.25, 2, 4), 0.75)
  assert.equal(step(0.25, -1, 4), 0)
  assert.equal(step(1 / 3, 1, 3), 2 / 3)
})

test("Una nota tra le linee resta al suo posto finché non viene spostata davvero", () => {
  assert.equal(snap(0.09, 0.11, 4), 0.09)
  assert.equal(snap(0.09, 0.2, 4), 0.25)
  assert.equal(snap(0.09, 0.2), 0.2)
  assert.equal(snap(1, 1.6, 2), 1.5)
})

test("Il gruppo si sposta intero e si ferma ai bordi del loop e della tastiera", () => {
  const notes = [note(0.09), note(1, 64), note(3, 67), note(17, 50)]
  const chosen = new Set(notes.slice(0, 2))
  const moved = move(notes, chosen, { by: 1, down: -2 }, frame)
  assert.deepEqual(brief(moved.notes), [
    [1.09, 62, 1],
    [2, 66, 1],
    [3, 67, 1],
    [17, 50, 1],
  ])
  assert.equal(moved.selected.length, 2)
  // La nota oltre la fine del loop è sempre lo stesso oggetto.
  assert.equal(moved.notes[3], notes[3])
  assert.deepEqual(brief(notes)[0], [0.09, 60, 1])
  const left = move(notes, chosen, { by: -5, down: 0 }, frame)
  assert.equal(left.notes[0].at, 0)
  assert.equal(left.notes[1].at, 0.91)
  const right = move(notes, chosen, { by: 40, down: 400 }, frame)
  assert.equal(right.selected[1].at, 15.75)
  assert.equal(right.selected[0].pitch, lowest)
  assert.equal(right.selected[1].pitch, lowest + 4)
  // Una nota che si appoggia alla fine del loop non torna indietro da sola.
  const late = [note(15.95)]
  assert.equal(move(late, new Set(late), { by: 0, down: 1 }, frame).notes[0].at, 15.95)
  assert.equal(move(late, new Set(late), { by: 1, down: 1 }, frame).notes[0].at, 15.95)
})

test("Spostare non cancella mai le note vicine e conserva l'espressione del canto", () => {
  const sung: Note = {
    ...note(0),
    expression: [
      [0, 100],
      [12, 90],
    ],
  }
  const notes = [sung, note(1), note(1, 64)]
  const moved = move(notes, new Set([sung]), { by: 1, down: 0 }, frame)
  assert.equal(moved.notes.length, 3)
  assert.deepEqual(moved.selected[0].expression, sung.expression)
  assert.deepEqual(stretch(notes, new Set([sung]), 0.5, 16, 0.25).selected[0].expression, sung.expression)
})

test("Le durate cambiano insieme, senza sparire e senza uscire dal loop", () => {
  const notes = [note(0, 60, 1), note(1, 62, 0.1), note(15, 64, 3)]
  const all = new Set(notes)
  assert.deepEqual(brief(stretch(notes, all, 0.5, 16, 0.25).notes), [
    [0, 60, 1.5],
    [1, 62, 0.6],
    [15, 64, 1],
  ])
  assert.deepEqual(brief(stretch(notes, all, -4, 16, 0.25).notes), [
    [0, 60, 0.25],
    [1, 62, 0.1],
    [15, 64, 0.25],
  ])
  const trimmed = trim(notes, new Set([notes[0]]), 0.5, 16, 0.25)
  assert.deepEqual(brief(trimmed.selected), [[0.5, 60, 0.5]])
  assert.deepEqual(brief(trim(notes, new Set([notes[0]]), 9, 16, 0.25).selected), [[0.75, 60, 0.25]])
  assert.deepEqual(brief(trim(notes, new Set([notes[1]]), -9, 16, 0.25).selected), [[0, 62, 1.1]])
  // Senza un movimento la nota tenuta oltre la fine non viene accorciata.
  assert.equal(stretch(notes, all, 0, 16, 0.25).notes, notes)
})

test("Una nota nuova prende il posto di quella identica e rispetta il limite", () => {
  const notes = [note(0), note(1), note(20)]
  const added = add(notes, [note(1, 60, 0.5)])!
  assert.deepEqual(brief(added.notes), [
    [0, 60, 1],
    [1, 60, 0.5],
    [20, 60, 1],
  ])
  assert.equal(add([note(0.995)], [note(1)])!.notes.length, 1)
  assert.equal(add(notes, [note(1, 61)])!.notes.length, 4)
  const full = Array.from({ length: maxNotes }, (_, i) => note((i % 128) / 8, 12 + (i >> 7)))
  assert.equal(add(full, [note(0.01, 100)]), undefined)
  assert.deepEqual(remove(notes, new Set([notes[1]])).notes, [notes[0], notes[2]])
})

test("Quantizza le sole note scelte, senza portarle oltre la fine", () => {
  const notes = [note(0.09), note(1 / 3), note(15.95), note(16.1)]
  assert.equal(isLoose(notes[1], 3), false)
  assert.equal(isLoose(notes[1], 4), true)
  const some = quantize(notes, new Set(notes.slice(0, 1)), 4, 16)
  assert.deepEqual(
    some.notes.map((n) => n.at),
    [0, 1 / 3, 15.95, 16.1],
  )
  const all = quantize(notes, new Set(notes.slice(0, 3)), 4, 16)
  assert.deepEqual(
    all.notes.map((n) => n.at),
    [0, 0.25, 15.75, 16.1],
  )
})

test("L'ottava si sposta solo se c'è posto per tutte le note", () => {
  const notes = [note(0, 60), note(1, 110)]
  assert.equal(transpose(notes, new Set(notes), 12), undefined)
  assert.deepEqual(
    transpose(notes, new Set(notes), -12)!.notes.map((n) => n.pitch),
    [48, 98],
  )
})

test("La dinamica della selezione si scala e si umanizza insieme", () => {
  const notes = [note(0, 60, 1, 0.4), note(1, 60, 1, 0.8), note(2, 60, 1, 0.5)]
  const pair = new Set(notes.slice(0, 2))
  assert.deepEqual(
    weigh(notes, pair, 0.5).notes.map((n) => n.velocity),
    [0.2, 0.4, 0.5],
  )
  assert.equal(weigh(notes, pair, 9).notes[1].velocity, 1)
  // Tornata al punto di partenza, è di nuovo la parte di prima.
  assert.equal(weigh(notes, pair, 1).notes, notes)
  assert.ok(weigh(notes, pair, 0).notes[0].velocity > 0)
  const hand = humanize(notes, pair, () => 1)
  assert.ok(Math.abs(hand.notes[0].velocity - 0.448) < 1e-9)
  assert.equal(hand.notes[2], notes[2])
})

test("La copia riparte dopo il gruppo, sul battito dopo una figura e sulla battuta dopo una frase", () => {
  const span = (...notes: Note[]) => copy(notes, 4, true).span
  assert.equal(span(note(0, 60, 0.5)), 0.5)
  assert.equal(span(note(0.75, 60, 0.23)), 0.25)
  assert.equal(span(note(0, 60, 0.5), note(1, 60, 0.5)), 2)
  // Una coda appena più lunga non allontana la copia.
  assert.equal(span(note(0), note(1), note(2), note(3, 60, 1.2)), 4)
  assert.equal(span(note(0), note(4)), 8)
  const notes = [note(1.02, 60, 0.5), note(1.5, 64, 0.5), note(15, 67)]
  const clip = copy(notes.slice(0, 2), 4, true)
  assert.equal(clip.from, 1)
  const pasted = paste(notes, clip, 15, 16)!
  assert.deepEqual(brief(pasted.selected), [
    [15.02, 60, 0.5],
    [15.5, 64, 0.5],
  ])
  assert.equal(pasted.notes.length, 5)
  // Oltre la fine del loop non c'è posto.
  assert.equal(paste(notes, clip, 15.25, 16)!.selected.length, 2)
  assert.equal(paste(notes, clip, 15.5, 16)!.selected.length, 1)
  assert.equal(paste(notes, clip, 16, 16), undefined)
})

test("Si prende la nota sotto il puntatore, con i bordi per la durata", () => {
  // Il do centrale è sulla riga 47 dall'alto della tastiera.
  const notes = [note(1, 60, 1), note(2, 60, 0.5), note(2, 62, 0.05)]
  const { y } = noteBox(view, notes[0])
  const at = (x: number, first?: Set<Note>) => noteAt(notes, view, x, y + 6, { first })
  assert.equal(at(60)?.zone, "body")
  assert.equal(at(60)?.note, notes[0])
  assert.equal(at(42)?.zone, "start")
  assert.equal(at(77)?.zone, "end")
  // Dove comincia la nota seguente non si prende la fine di quella prima.
  assert.equal(at(81)?.note, notes[1])
  assert.equal(at(103)?.note, notes[1])
  assert.equal(at(103)?.zone, "end")
  // Appena dopo la fine si prende ancora il bordo, ma il posto è libero.
  assert.equal(at(99)?.beside, undefined)
  assert.equal(at(103)?.beside, true)
  assert.equal(at(108), undefined)
  assert.equal(noteAt(notes, view, 112, y + 6, { finger: true })?.zone, "end")
  assert.equal(at(38), undefined)
  // Una nota brevissima resta visibile e si può prendere.
  const tiny = noteBox(view, notes[2])
  assert.ok(tiny.width >= 5)
  assert.equal(noteAt(notes, view, tiny.x + 1, tiny.y + 6)?.note, notes[2])
  // Fra due note sovrapposte vince quella scelta.
  const over = [note(1, 60, 2), note(1.5, 60, 1)]
  assert.equal(noteAt(over, view, 70, y + 6)?.note, over[1])
  assert.equal(noteAt(over, view, 70, y + 6, { first: new Set([over[0]]) })?.note, over[0])
})

test("La pagina si apre dove c'è il maggior numero di note, su una riga intera", () => {
  const top = (pitches: number[], fit = 16) => {
    const notes = pitches.map((pitch, i) => note(i, pitch))
    return bestTop(notes, keys, fit)
  }
  const shown = (first: number, pitch: number, fit = 16) =>
    keys.indexOf(pitch) >= first && keys.indexOf(pitch) < first + fit
  // Una parte che ci sta tutta resta al centro.
  const centred = top([60, 64, 67], 16.4)
  assert.ok(Number.isInteger(centred))
  assert.equal(keys.indexOf(67) - centred, 4)
  assert.equal(centred + 15 - keys.indexOf(60), 4)
  // Una nota lontana non porta la pagina a metà strada, dove non c'è niente.
  const crowded = top([40, 41, 43, 45, 96])
  for (const pitch of [40, 41, 43, 45]) assert.ok(shown(crowded, pitch))
  assert.ok(!shown(crowded, 96))
  // Agli estremi della tastiera e senza note non si esce dalle righe.
  assert.equal(top([highest, highest - 1]), 0)
  assert.equal(top([lowest]), keys.length - 16)
  assert.ok(shown(top([]), 60))
  assert.equal(bestTop([note(0, 36)], [49, 42, 38, 36], 9), 0)
})

test("Il rettangolo prende tutte le note che tocca", () => {
  const notes = [note(0, 60), note(1, 64), note(2, 67), note(17, 60)]
  const row = (pitch: number) => highest - pitch
  const box = { from: 0.5, to: 1.2, top: row(64), bottom: row(60) + 0.5 }
  assert.deepEqual(notesIn(notes.slice(0, 3), view, box), [notes[0], notes[1]])
  assert.deepEqual(notesIn(notes.slice(0, 3), view, { ...box, from: 1 }), [notes[1]])
})

test("Le battute della batteria appartengono al sedicesimo più vicino", () => {
  const notes = [note(0.09, 36, 0.2), note(1 / 3, 42, 0.2), note(15.95, 36, 0.1), note(16, 36)]
  const cells = (pitch: number, at: number, per = 4) => strokesIn(notes, pitch, at, per, 16)
  assert.deepEqual(cells(36, 0), [notes[0]])
  assert.deepEqual(cells(42, 0.25), [notes[1]])
  assert.deepEqual(cells(36, 15.75), [notes[2]])
  assert.deepEqual(cells(36, 0.25), [])
  // Con una griglia larga un colpo in levare non occupa il battito accanto.
  assert.deepEqual(strokesIn([note(0.5, 36)], 36, 1, 1, 16), [])
  assert.equal(strokesIn([note(1 / 3, 42)], 42, 1 / 3, 3, 16).length, 1)
})

test("Le righe mostrano i pezzi essenziali e tutti quelli già suonati", () => {
  const { tracks } = session()
  const rows = (notes: Note[], all = false) => hitRows("drums", tracks.drums.instrument, notes, all)
  assert.deepEqual(rows([]), [49, 46, 42, 41, 38, 36])
  assert.ok(rows([note(0, 51)]).includes(51))
  assert.equal(rows([], true).length, 14)
  // Un colpo scritto per un altro strumento resta in vista.
  assert.equal(rows([note(0, 76)]).at(-1), 76)
  assert.deepEqual(hitRows("percussion", "tamb", [], false), [54])
})

test("I nomi dicono dove si trova una nota", () => {
  assert.equal(described(4, 62, true), "D4, bar 2 beat 1")
  assert.equal(described(5.5, 62, true), "D4, bar 2 beat 2, sixteenth 3")
  assert.equal(described(0, 38, false), "Snare, bar 1 beat 1")
})
