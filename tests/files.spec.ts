import { expect, test, type Page } from "@playwright/test"
import { encodeMidi } from "../src/audio/midi.ts"
import { encodeWav } from "../src/audio/encoding.ts"
import { exampleSong } from "../src/music/examples.ts"
import { projectText } from "../src/music/project.ts"
import { addTrack, session } from "../src/music/session.ts"
import { openStudio } from "./page.ts"

// Un file che arriva sulla finestra come dal gestore dei file.
async function carry(page: Page, name: string, type: string, data: Uint8Array | string) {
  const bytes = [...(typeof data === "string" ? Buffer.from(data) : data)]
  return page.evaluateHandle(
    ({ name, type, bytes }) => {
      const files = new DataTransfer()
      files.items.add(new File([new Uint8Array(bytes)], name, { type }))
      return files
    },
    { name, type, bytes },
  )
}
async function drop(page: Page, name: string, type: string, data: Uint8Array | string) {
  const dataTransfer = await carry(page, name, type, data)
  await page.dispatchEvent("body", "dragover", { dataTransfer })
  await expect(page.locator(".drop-area")).toBeVisible()
  await page.dispatchEvent("body", "drop", { dataTransfer })
  await expect(page.locator(".drop-area")).toBeHidden()
}

test("un progetto lasciato sulla finestra si apre, e la scheda prende il suo nome", async ({ page }) => {
  await openStudio(page)
  await expect(page).toHaveTitle("3D Composer Studio")
  await drop(page, "notte.composer", "", projectText({ song: exampleSong("Nocturne"), name: "Notte" }))
  await expect(page.getByText("Project opened")).toBeVisible()
  await expect(page.getByRole("textbox", { name: "Song name" })).toHaveValue("Notte")
  await expect(page).toHaveTitle("Notte · 3D Composer Studio")
  // Without a name of its own it takes the one of the file.
  await drop(page, "sera.composer", "", projectText({ song: exampleSong("Vespers") }))
  await expect(page).toHaveTitle("sera · 3D Composer Studio")
})

test("un file MIDI diventa un brano con le sue tracce e il suo nome", async ({ page }) => {
  await openStudio(page)
  const { song } = addTrack(session(true), "lead", {
    instrument: "violin",
    notes: [{ at: 0, length: 2, pitch: 76, velocity: 0.8 }],
  })
  await drop(page, "Il mio brano.mid", "audio/midi", encodeMidi(song))
  await expect(page.getByText("MIDI file opened")).toBeVisible()
  await expect(page.getByText("8 tracks · 122 BPM")).toBeVisible()
  await expect(page.getByRole("textbox", { name: "Song name" })).toHaveValue("Il mio brano")
  await expect(page.getByText("Violin").first()).toBeVisible()
})

test("un audio lasciato sulla finestra diventa la voce", async ({ page }) => {
  await openStudio(page)
  const tone = Float32Array.from({ length: 44100 }, (_, i) => 0.4 * Math.sin((i * 2 * Math.PI * 220) / 44100))
  await drop(page, "canto.wav", "audio/wav", new Uint8Array(encodeWav([tone], 44100)))
  await expect(page.getByText("Voice recorded")).toBeVisible()
})

test("un file sbagliato si rifiuta con una ragione, e il testo trascinato non c’entra", async ({ page }) => {
  const { errors } = await openStudio(page)
  await drop(page, "foto.mid", "audio/midi", "RIFF")
  await expect(page.getByText("This MIDI file has no music that can be read.")).toBeVisible()
  await drop(page, "foto.png", "image/png", "PNG")
  const refused = page.getByText("Choose a .composer project or a MIDI file.")
  await expect(refused).toBeVisible()
  // Activity has nothing to add: one can only send it away.
  await expect(page.getByRole("button", { name: "Details" })).toHaveCount(0)
  await page.getByRole("button", { name: "Dismiss" }).click()
  await expect(refused).toBeHidden()
  const text = await page.evaluateHandle(() => {
    const data = new DataTransfer()
    data.setData("text/plain", "Am F C G")
    return data
  })
  await page.dispatchEvent("body", "dragover", { dataTransfer: text })
  await expect(page.locator(".drop-area")).toBeHidden()
  expect(errors).toEqual([])
})
