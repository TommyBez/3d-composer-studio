import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { crc32 } from "node:zlib"
import { encodeWav, zip } from "../src/audio/encoding.ts"

const rate = 48000
const sine = (hz: number, level: number, seconds = 1) =>
  Float32Array.from({ length: rate * seconds }, (_, i) => level * Math.sin((2 * Math.PI * hz * i) / rate))

// The samples of a file with whole numbers, in steps of its last bit.
function steps(file: ArrayBuffer, depth: 16 | 24) {
  const data = Buffer.from(file)
  const width = depth / 8
  return Float64Array.from({ length: data.readUInt32LE(40) / width }, (_, i) =>
    data.readIntLE(44 + i * width, width),
  )
}
// Power of one frequency in a signal, in dB, one being a full sine.
function tone(samples: Float64Array, hz: number) {
  let re = 0,
    im = 0
  for (const [i, x] of samples.entries()) {
    re += x * Math.cos((2 * Math.PI * hz * i) / rate)
    im += x * Math.sin((2 * Math.PI * hz * i) / rate)
  }
  return 20 * Math.log10((2 * Math.hypot(re, im)) / samples.length)
}

test("il dither trasforma la distorsione dei suoni più deboli in un fruscio costante", () => {
  for (const depth of [16, 24] as const) {
    const max = 2 ** (depth - 1) - 1
    // Two steps high, a sine becomes a staircase full of harmonics.
    const quiet = sine(1000, 2 / max)
    const bare = Float64Array.from(quiet, (x) => Math.round(x * max))
    const dithered = steps(encodeWav([quiet], rate, depth), depth)
    assert.ok(Math.abs(tone(dithered, 1000) - 20 * Math.log10(2)) < 0.1)
    const worst = (samples: Float64Array) => Math.max(...[3, 5, 7, 9].map((n) => tone(samples, n * 1000)))
    assert.ok(worst(bare) > -20 && worst(dithered) < -40, worst(bare) + " · " + worst(dithered))
    // The error is half a step, whatever is playing.
    const noise = (samples: Float32Array) => {
      const file = steps(encodeWav([samples], rate, depth), depth)
      return Math.sqrt(file.reduce((sum, x, i) => sum + (x - samples[i] * max) ** 2, 0) / file.length)
    }
    for (const level of [0, 0.3 / max, 100 / max]) assert.ok(Math.abs(noise(sine(997, level)) - 0.5) < 0.02)
  }
})

test("lo stesso mix produce sempre lo stesso file, e i canali hanno un fruscio diverso", () => {
  const silence = [new Float32Array(rate), new Float32Array(rate)]
  const file = encodeWav(silence, rate, 24)
  assert.deepEqual(new Uint8Array(file), new Uint8Array(encodeWav(silence, rate, 24)))
  const samples = steps(file, 24)
  let common = 0
  for (let i = 0; i < samples.length; i += 2) common += samples[i] * samples[i + 1]
  assert.ok(Math.abs(common / rate) < 0.01)
  assert.ok(samples.every((x) => Math.abs(x) <= 1))
})

test("a 32 bit il file conserva ogni campione, anche oltre il fondo scala", () => {
  const channels = [Float32Array.of(0, 1.5, -1e-9), Float32Array.of(-2, 0.1, 1)]
  const wav = Buffer.from(encodeWav(channels, 96000, 32))
  assert.equal(wav.readUInt32LE(4), wav.length - 8)
  assert.equal(wav.readUInt16LE(20), 3)
  assert.equal(wav.readUInt16LE(34), 32)
  assert.equal(wav.toString("ascii", 38, 42), "fact")
  assert.equal(wav.readUInt32LE(46), 3)
  assert.equal(wav.toString("ascii", 50, 54), "data")
  assert.equal(wav.readUInt32LE(54), 24)
  const samples = Array.from({ length: 6 }, (_, i) => wav.readFloatLE(58 + 4 * i))
  assert.deepEqual(samples, [0, -2, 1.5, Math.fround(0.1), Math.fround(-1e-9), 1])
})

test("l’archivio si apre con gli strumenti comuni e conserva nomi e contenuti", async () => {
  const files = [
    { name: "Batteria.wav", data: new Blob([encodeWav([sine(100, 0.5)], rate)]) },
    { name: "Città · più.txt", data: new Blob(["perché"]) },
    { name: "vuoto", data: new Blob([]) },
  ]
  const archive = await zip(files)
  assert.equal(archive.type, "application/zip")
  const bytes = Buffer.from(await archive.arrayBuffer())
  assert.equal(bytes.readUInt32LE(14), crc32(Buffer.from(await files[0].data.arrayBuffer())))
  const folder = mkdtempSync(join(tmpdir(), "archive-"))
  try {
    writeFileSync(join(folder, "a.zip"), bytes)
    const script = `import sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
z.extractall(sys.argv[2])
print("\\n".join(z.namelist()))`
    const names = execFileSync("python3", ["-I", "-c", script, join(folder, "a.zip"), folder], {
      encoding: "utf8",
      env: { ...process.env, PYTHONUTF8: "1" },
    })
    assert.deepEqual(
      names.trim().split("\n"),
      files.map(({ name }) => name),
    )
    for (const { name, data } of files)
      assert.ok(readFileSync(join(folder, name)).equals(Buffer.from(await data.arrayBuffer())), name)
  } finally {
    rmSync(folder, { recursive: true })
  }
})
