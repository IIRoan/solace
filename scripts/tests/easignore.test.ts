import { test } from "bun:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// EAS uploads by .easignore alone, so a pattern added only to a .gitignore (say, a new secret) would be uploaded.
const root = path.join(import.meta.dir, "../..");
const patterns = (file: string) =>
  fs
    .readFileSync(path.join(root, file), "utf8")
    .split("\n")
    .map((line) => line.trim().replace(/\/$/, ""))
    .filter((line) => line && !line.startsWith("#"));

test(".easignore covers every pattern git ignores", () => {
  const easignore = new Set(patterns(".easignore"));
  for (const [file, prefix] of [
    [".gitignore", ""],
    ["apps/native-calendar/.gitignore", "/apps/native-*/"],
    ["apps/native-mail/.gitignore", "/apps/native-*/"],
    ["packages/native-core/.gitignore", "/packages/native-core/"],
  ] as const) {
    for (const pattern of patterns(file)) {
      assert.ok(
        easignore.has(pattern) || easignore.has(prefix + pattern),
        `${file} ignores "${pattern}" but .easignore does not`,
      );
    }
  }
});

// EAS asks about a folder without its slash, so an exception that ends in one leaves the whole folder out.
test(".easignore writes the folders it keeps without a trailing slash", () => {
  const kept = fs
    .readFileSync(path.join(root, ".easignore"), "utf8")
    .split("\n")
    .filter((line) => line.startsWith("!"));
  assert.ok(kept.length > 0);
  assert.deepEqual(
    kept.filter((line) => line.trim().endsWith("/")),
    [],
  );
});
