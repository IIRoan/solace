// Builds the unchanged Rust reference (release) and the existing API suite (debug) into .local/cache/rust-target.
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { REPO, RUST_TARGET, run } from "./lib"

const limited = join(homedir(), ".local/bin/zeron-check")
const prefix = existsSync(limited) ? [limited, "--memory", "10G", "--timeout", "1h", "--"] : []
const cargo = (args: string[]) => run([...prefix, "cargo", ...args], { cwd: REPO, env: { CARGO_TARGET_DIR: RUST_TARGET } })
cargo(["build", "--locked", "--release", "-p", "solace-server"])
cargo(["test", "--locked", "-p", "solace-api-tests", "--test", "api", "--no-run"])
