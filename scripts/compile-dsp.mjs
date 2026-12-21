import { execFileSync } from "node:child_process"
import { copyFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const target = "wasm32-unknown-unknown"
const run = (...args) =>
  execFileSync("cargo", [...args, "--manifest-path", "dsp/Cargo.toml", "--locked"], {
    cwd: root,
    stdio: "inherit",
  })
run("test", "--release")
run("build", "--release", "--target", target)
copyFileSync(root + "dsp/target/" + target + "/release/composer_synth.wasm", root + "public/instruments.wasm")
