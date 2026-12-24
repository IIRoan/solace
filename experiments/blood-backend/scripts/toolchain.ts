// Installs the pinned Blood compiler into .local/toolchain after checking its SHA-256; nothing leaves this directory.
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { LOCAL, run } from "./lib"

const VERSION = "0.0.21"
const ARCHIVE = `blood-${VERSION}-linux-x86_64.tar.gz`
const SHA256 = "d04da5052614a835d88a8b8f8e6a49d1a0351bdb8d20b0428f71d397247ab53c"

const binary = join(LOCAL, "toolchain/blood")
if (existsSync(binary)) {
  console.log(`Blood ${VERSION} is already in .local/toolchain`)
  process.exit(0)
}
if (process.platform !== "linux" || process.arch !== "x64") throw new Error(`only linux-x86_64 is pinned; Blood ${VERSION} has other archives on its release page`)
for (const dir of ["downloads", "toolchain"]) mkdirSync(join(LOCAL, dir), { recursive: true })
const archive = join(LOCAL, "downloads", ARCHIVE)
if (!existsSync(archive)) {
  const response = await fetch(`https://github.com/anomalyco/blood/releases/download/v${VERSION}/${ARCHIVE}`)
  if (!response.ok) throw new Error(`downloading the compiler answered ${response.status}`)
  writeFileSync(archive, new Uint8Array(await response.arrayBuffer()))
}
const digest = createHash("sha256").update(readFileSync(archive)).digest("hex")
if (digest !== SHA256) throw new Error(`${ARCHIVE} has the checksum ${digest}, not the pinned one`)
run(["tar", "-xzf", archive, "-C", join(LOCAL, "toolchain")])
console.log(`Blood ${VERSION} is in .local/toolchain`)
