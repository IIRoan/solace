import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

export const stalwartFiles = new Set([
  ".dockerignore", "Dockerfile", "scripts/install-stalwart.sh", "scripts/healthcheck.sh",
]);

export function affected(paths: Iterable<string>) {
  const result = new Set<string>();
  for (const path of paths) {
    if (path.startsWith("apps/stalwart/")) {
      if (stalwartFiles.has(path.slice("apps/stalwart/".length))) result.add("stalwart");
    }
  }
  return result;
}

function ancestor(before: string, after: string) {
  const result = spawnSync("git", ["merge-base", "--is-ancestor", before, after], { stdio: "inherit" });
  if (result.error) throw result.error;
  return result.status === 0;
}

function main(before: string, head: string, path: string) {
  const exists = existsSync(path);
  const state: { data: Record<string, string>; [key: string]: unknown } = exists ? JSON.parse(readFileSync(path, "utf8")) : {
    apiVersion: "v1", kind: "ConfigMap",
    metadata: { name: "solace-release-requests", namespace: "solace-gitops" },
    data: { sourceRevision: before },
  };
  const baseline = state.data.sourceRevision;
  if (exists && ancestor(head, baseline)) {
    console.info("The release planner has already processed this revision.");
    return;
  }
  if (!ancestor(baseline, head)) throw Error("The release baseline is outside the protected branch history.");
  const raw = execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", baseline, head], { encoding: "utf8" });
  const components = [...affected(raw.split("\0"))].sort();
  if (!components.length && exists) {
    console.info("No production image inputs changed.");
    return;
  }
  state.data.sourceRevision = head;
  for (const component of components) state.data[component] = head;
  writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`);
  console.info("Requested images:", components.join(", ") || "none");
}

if ((import.meta as ImportMeta & { main: boolean }).main) main(process.argv[2], process.argv[3], process.argv[4]);
