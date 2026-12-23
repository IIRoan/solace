/** Choose smoke or full native E2E coverage from the event, the requested profile and the git diff. */
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";

import { host, REPO } from "./common.ts";
import { shardsFor } from "./run.ts";

const FULL_PATHS = [
  "{.cargo,apps/backend,apps/stalwart,crates,e2e,patches,scripts/e2e,xtask}/**",
  "packages/{api-contracts,calendar-client,e2ee,runtime}/**",
  "packages/calendar-core/src/user-settings-preferences*",
  "packages/native-core/{plugins,src/lib,src/providers}/**",
  "packages/native-core/{expo-config.ts,metro-config.mts,src/components/navigationguard.tsx}",
  "apps/native-*/src/lib/**",
  "apps/native-*/app/_layout.tsx",
  "apps/native-*/{app,babel,fingerprint,metro}.config.*",
  ".github/workflows/native-e2e*",
  "**/*.json",
  "{.bun-version,.node-version,babel.config.cts,bun.lock,cargo.*,rust-toolchain.toml}",
].map((pattern) => new Bun.Glob(pattern));
const SENSITIVE_NAMES =
  /auth|e2ee|encrypt|crypto|password|passkey|session|recovery|mail-key|mail-pgp|mail-trust|mail-vault|account-key|sealed|sign-in|sign-out/;

type Profile = "smoke" | "full";

export function chooseProfile(platform: string, event: string, requested: string, paths: string[] | null): Profile {
  if (requested !== "auto" && requested !== "smoke" && requested !== "full") throw new Error("Unknown native E2E profile");
  if (event === "schedule") return "full";
  if (requested !== "auto") {
    if (event === "workflow_dispatch") return requested;
    throw new Error("Only a manual dispatch can override native E2E coverage");
  }
  // Full iOS runs are slow and fail on simulator input, so pull requests leave them to a manual dispatch.
  if (platform === "ios" && event === "pull_request") return "smoke";
  if ((event !== "pull_request" && event !== "push") || !paths?.length) return "full";
  const names = paths.map((path) => path.toLowerCase());
  return names.some((name) => SENSITIVE_NAMES.test(name) || FULL_PATHS.some((glob) => glob.match(name))) ? "full" : "smoke";
}

/** Null when the event or an unavailable base commit leaves no diff to inspect. */
export function changedPaths(event: string, payload: { before?: unknown }, repo = REPO): string[] | null {
  const pushed = event === "push" && /^[0-9a-f]{40}$/.exec(String(payload.before))?.[0];
  const base = event === "pull_request" ? "HEAD^1" : pushed;
  if (!base || spawnSync("git", ["cat-file", "-e", `${base}^{commit}`], { cwd: repo }).status !== 0) return null;
  // Include the deleted path when sensitive code is renamed into an ordinary directory.
  const diff = host.output(["git", "diff", "--name-only", "--no-renames", "-z", base, "HEAD", "--"], { cwd: repo });
  return diff.split("\0").filter(Boolean);
}

if (import.meta.main) {
  const { GITHUB_EVENT_NAME = "", GITHUB_EVENT_PATH = "", GITHUB_OUTPUT = "", GITHUB_STEP_SUMMARY = "", E2E_PLATFORM = "" } = process.env;
  const requested = process.env.FORCE_FULL === "true" ? "full" : (process.env.REQUESTED_PROFILE ?? "auto");
  const payload = JSON.parse(readFileSync(GITHUB_EVENT_PATH, "utf8"));
  const profile = chooseProfile(E2E_PLATFORM, GITHUB_EVENT_NAME, requested, changedPaths(GITHUB_EVENT_NAME, payload));
  console.log(`Native E2E coverage: ${profile}`);
  appendFileSync(GITHUB_OUTPUT, `profile=${profile}\nshards=${JSON.stringify(Object.keys(shardsFor(E2E_PLATFORM, profile)))}\n`);
  appendFileSync(
    GITHUB_STEP_SUMMARY,
    `Native E2E profile: **${profile}**. Nightly runs, sensitive changes and unavailable diffs use full coverage; iOS pull requests always use smoke.\n`,
  );
}
