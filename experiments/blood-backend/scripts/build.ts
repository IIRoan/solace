// `build.ts [dev | release]`: the native library, then the API into .local/artifacts.
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { blood } from "./blood"
import { ARTIFACTS, LOCAL, ROOT, run } from "./lib"

export function buildNative() {
  const target = process.env.SOLACE_NATIVE_TARGET ?? join(LOCAL, "cache/cargo-target")
  const env = { CARGO_HOME: process.env.SOLACE_CARGO_HOME ?? join(LOCAL, "cache/cargo-home"), CARGO_TARGET_DIR: target }
  mkdirSync(join(ROOT, "packages/native/lib"), { recursive: true })
  mkdirSync(target, { recursive: true })
  // Copies that share a Cargo target take turns, so each one takes its own library out.
  const build = 'cargo build --release --quiet --manifest-path "$0" && cp "$1" "$2"'
  run(["flock", join(target, "solace-native.lock"), "bash", "-c", build, join(ROOT, "packages/native/rust/Cargo.toml"), join(target, "release/libsolace_native.a"), join(ROOT, "packages/native/lib/libsolace_native.a")], { env })
}

if (import.meta.main) {
  const release = process.argv[2] === "release"
  buildNative()
  const code = blood(["build", ".", ...(release ? ["--release", "-o", join(ARTIFACTS, "solace")] : ["--dev", "-o", join(ARTIFACTS, "solace-dev")])])
  process.exit(code)
}
