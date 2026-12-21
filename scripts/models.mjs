import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { mkdir, rename, stat, unlink } from "node:fs/promises"
import { execFileSync } from "node:child_process"
import { models, modelPath } from "../server/models.ts"

async function verified(file, model) {
  const size = await stat(file).then(
    (info) => info.size,
    () => 0,
  )
  if (size !== model.size) return false
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest("hex") === model.sha256
}

const names = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(models)
await mkdir(".models", { recursive: true })
for (const name of names) {
  if (!Object.hasOwn(models, name)) throw new Error("Scegli speech o composer.")
  const model = models[name]
  const target = modelPath(name)
  if (!(await verified(target, model))) {
    const url = "https://huggingface.co/" + model.repo + "/resolve/" + model.rev + "/" + model.file
    console.log("Download", model.file, Math.ceil(model.size / 1e6), "MB")
    const temp = target + ".part"
    execFileSync(
      "curl",
      [
        "--fail",
        "--location",
        "--retry",
        "3",
        "--continue-at",
        "-",
        "--proto",
        "=https",
        ...(process.stderr.isTTY ? ["--progress-bar"] : ["--silent", "--show-error"]),
        "--output",
        temp,
        url,
      ],
      { stdio: "inherit" },
    )
    if (!(await verified(temp, model))) {
      await unlink(temp)
      throw new Error("Download non valido. Riprova con pnpm models.")
    }
    await rename(temp, target)
  }
  console.log("SHA-256 verificato", model.file)
}
