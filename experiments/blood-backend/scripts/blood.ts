// Runs the pinned compiler with its HOME, caches and store inside .local: `bun scripts/blood.ts check .`
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { LOCAL, ROOT } from "./lib"

export function blood(args: string[]) {
  mkdirSync(join(LOCAL, "home"), { recursive: true })
  mkdirSync(join(LOCAL, "artifacts"), { recursive: true })
  const result = Bun.spawnSync([join(LOCAL, "toolchain/blood"), ...args], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOME: join(LOCAL, "home"),
      XDG_CACHE_HOME: join(LOCAL, "cache/xdg"),
      XDG_DATA_HOME: join(LOCAL, "cache/xdg-data"),
      BLOOD_TOOLCHAIN: "local",
      BLOOD_TOOLCHAIN_AUTO: "0",
      BLOOD_PKG_CACHE: join(LOCAL, "cache/blood-pkgs"),
    },
    stdout: "inherit",
    stderr: "inherit",
  })
  return result.exitCode ?? 1
}

if (import.meta.main) process.exit(blood(process.argv.slice(2)))
