import { execFileSync } from "node:child_process"
import { copyFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const target = "wasm32-unknown-unknown"
const run = (args, env) =>
  execFileSync("cargo", [...args, "--manifest-path", "dsp/Cargo.toml", "--locked"], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, ...env },
  })
run(["test", "--release"])
// Fixed-width SIMD is available in every browser with AudioWorklet support
// that the studio targets. The flag replaces any RUSTFLAGS of the shell.
run(["build", "--release", "--target", target], { RUSTFLAGS: "-C target-feature=+simd128" })
copyFileSync(root + "dsp/target/" + target + "/release/composer_synth.wasm", root + "public/instruments.wasm")
