// Times type checks and builds of both backends on copies of their sources: clean, and after editing one message in the categories service.
// usage: compile-times.ts [blood] [native] [rust] ; merges into generated/benchmarks/compile-times.json. A clean Rust build takes minutes.
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { LOCAL, REPO, ROOT, run } from "./lib"

const base = join(LOCAL, "cache/measure")
const out = join(ROOT, "generated/benchmarks/compile-times.json")
interface Timing { step: string; seconds: number; peakMb: number }

/** Changes one string, so that the edited function really compiles anew. */
let edits = 0
function edit(path: string, message: string) {
  const text = readFileSync(path, "utf8")
  const at = text.indexOf(message)
  if (at < 0) throw new Error(`${path} no longer holds ${message}`)
  const end = text.indexOf('"', at)
  writeFileSync(path, `${text.slice(0, at)}${message} (${++edits})${text.slice(end)}`)
}

function timed(step: string, command: string[], cwd: string, env: Record<string, string>): Timing {
  const started = performance.now()
  const result = Bun.spawnSync(command, { cwd, env: { ...process.env, ...env }, stdout: "ignore", stderr: "pipe" })
  if (result.exitCode !== 0) throw new Error(`${step} failed: ${result.stderr.toString().slice(-2000)}`)
  const timing = { step, seconds: Number(((performance.now() - started) / 1000).toFixed(1)), peakMb: Math.round((result.resourceUsage?.maxRSS ?? 0) / 1024 / 1024) }
  console.log(`${step}: ${timing.seconds} s, ${timing.peakMb} MB`)
  return timing
}

function measureBlood() {
  const dir = join(base, "blood")
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(join(dir, ".local"), { recursive: true })
  run(["rsync", "-a", "--exclude", ".local", "--exclude", ".blood", "--exclude", "generated", `${ROOT}/`, `${dir}/`])
  const env = { HOME: join(dir, ".local"), XDG_CACHE_HOME: join(dir, ".local/cache"), BLOOD_TOOLCHAIN: "local", BLOOD_TOOLCHAIN_AUTO: "0", BLOOD_PKG_CACHE: join(LOCAL, "cache/blood-pkgs") }
  symlinkSync(join(LOCAL, "toolchain"), join(dir, ".local/toolchain"))
  const blood = (step: string, args: string[]) => timed(step, [join(LOCAL, "toolchain/blood"), ...args], dir, env)
  const change = () => edit(join(dir, "src/modules/categories/service.blood"), "Category not found")
  const check = ["check", "."]
  const dev = ["build", ".", "--dev", "-o", join(dir, "dev")]
  const release = ["build", ".", "--release", "-o", join(dir, "release")]
  const timings = [blood("check, clean", check), blood("development build, clean", dev), blood("release build, clean", release)]
  change()
  timings.push(blood("check after an edit", check), blood("development build after an edit", dev), blood("release build after an edit", release))
  return timings
}

function measureRust() {
  const dir = join(base, "rust")
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  run(["bash", "-c", 'git ls-files -z -- Cargo.toml Cargo.lock "rust-toolchain*" .cargo apps/backend apps/notifications crates xtask packages/calendar-core packages/calendar-ics | rsync -a --from0 --files-from=- ./ "$0/"', dir], { cwd: REPO })
  const env = { CARGO_TARGET_DIR: join(dir, "target") }
  const cargo = (step: string, args: string[]) => timed(step, ["cargo", ...args, "--locked", "-p", "solace-server"], dir, env)
  const change = () => edit(join(dir, "apps/backend/src/categories/service.rs"), "Category not found")
  const timings = [cargo("check, clean", ["check"]), cargo("development build, clean", ["build"]), cargo("release build, clean", ["build", "--release"])]
  change()
  timings.push(cargo("check after an edit", ["check"]), cargo("development build after an edit", ["build"]), cargo("release build after an edit", ["build", "--release"]))
  return timings
}

/** The Rust library a Blood build links, built the way `scripts/build.ts` does it. */
function measureNative() {
  const target = join(base, "native")
  rmSync(target, { recursive: true, force: true })
  return [timed("Rust library behind the FFI border, clean", ["cargo", "build", "--release", "--locked"], join(ROOT, "packages/native/rust"), { CARGO_HOME: join(LOCAL, "cache/cargo-home"), CARGO_TARGET_DIR: target })]
}

const wanted = process.argv.slice(2)
const sides = { blood: measureBlood, native: measureNative, rust: measureRust }
mkdirSync(join(ROOT, "generated/benchmarks"), { recursive: true })
for (const side of ["blood", "native", "rust"] as const) {
  if (wanted.length > 0 && !wanted.includes(side)) continue
  const timings = sides[side]()
  writeFileSync(out, `${JSON.stringify({ ...(existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : {}), date: new Date().toISOString(), [side]: timings }, null, 1)}\n`)
}
