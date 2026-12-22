import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Bind the inventory to its inputs so frontend CI can check it without Cargo.
export function serverNotices(root: string, check: boolean) {
  const read = (path: string) => readFileSync(join(root, path), "utf8");
  const installer = read("apps/stalwart/scripts/install-stalwart.sh");
  const release = installer.match(
    /releases\/download\/(stalwart-[^/]+)\//,
  )?.[1];
  if (!release)
    throw new Error("Could not identify the Stalwart source release");
  const inputs = [
    "Cargo.lock",
    "Cargo.toml",
    "apps/backend/Cargo.toml",
    "apps/notifications/Cargo.toml",
    "crates/solace-api-types/Cargo.toml",
    "scripts/licenses/server.ts",
  ];
  const hash = createHash("sha256");
  for (const path of inputs) hash.update(read(path)).update("\0");
  hash.update(release);
  const output = "apps/web/app/licenses/server-notices.json";
  if (check) {
    const saved = JSON.parse(read(output));
    if (
      saved.release !== release ||
      saved.digest !== hash.update(JSON.stringify(saved.crates)).digest("hex")
    ) {
      throw new Error(
        "Server notices are stale. Run bun run notices with Cargo installed.",
      );
    }
    return;
  }
  const tree = Bun.spawnSync(
    [
      "cargo",
      "tree",
      "--locked",
      "--target",
      "x86_64-unknown-linux-gnu",
      "-p",
      "solace-server",
      "-p",
      "solace-notifications",
      "--edges",
      "normal",
      "--prefix",
      "none",
      "--format",
      "{p}|{l}",
    ],
    { cwd: root, stderr: "inherit" },
  );
  if (!tree.success)
    throw new Error("Could not read the server dependency tree");
  const crates = new Map<string, string>();
  for (const line of tree.stdout.toString().trim().split(/\r?\n/)) {
    if (!line) continue;
    const [pkg, license] = line.replace(/ \(\*\)$/, "").split("|");
    if (pkg?.includes(`(${root}/`)) continue;
    const match = pkg?.match(/^([\w-]+) v(\S+)(?: \(proc-macro\))?$/);
    if (!match || !license)
      throw new Error(`Review server dependency: ${line}`);
    crates.set(`${match[1]}@${match[2]}`, license);
  }
  if (!crates.size) throw new Error("Empty server dependency tree");
  const entries = Object.fromEntries(
    [...crates].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  const digest = hash.update(JSON.stringify(entries)).digest("hex");
  return {
    path: join(root, output),
    text: JSON.stringify({ release, digest, crates: entries }, null, 2) + "\n",
  };
}
