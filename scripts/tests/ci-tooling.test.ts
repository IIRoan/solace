import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "@workspace/calendar-core/zod";
import { publishOptions } from "../internal-release/install-artifacts";

const root = join(import.meta.dir, "../..");

test("internal releases validate the profile and default the output directory", () => {
  expect(publishOptions(["--profile", "testing"])).toEqual({
    profile: "testing",
    outDir: process.env.RUNNER_TEMP ?? "/tmp",
  });
  expect(
    publishOptions(["--profile", "preview", "--out-dir", " build "]),
  ).toEqual({
    profile: "preview",
    outDir: "build",
  });
  expect(() => publishOptions(["--profile", "production"])).toThrow(
    "--profile must be one of:",
  );
  expect(() => publishOptions([])).toThrow("--profile must be one of:");
});

test("web installs from every workspace manifest before copying sources", () => {
  const dockerfile = readFileSync(join(root, "apps/web/Dockerfile"), "utf8");
  const [inputs, sources] = dockerfile.split(
    "RUN bun install --frozen-lockfile",
  );
  expect(sources).toContain("COPY . .");
  for (const path of new Bun.Glob("{apps,packages}/*/package.json").scanSync(
    root,
  )) {
    expect(inputs).toContain(`COPY ${path} `);
  }
});

const job = z.object({
  "runs-on": z.string(),
  env: z.record(z.string(), z.string()),
  steps: z.array(
    z.object({
      uses: z.string().optional(),
      with: z.record(z.string(), z.unknown()).optional(),
    }),
  ),
});

function cache(workflow: string, name: string) {
  const file = join(root, ".github/workflows", workflow + ".yml");
  const data = Bun.YAML.parse(readFileSync(file, "utf8"));
  const jobs = z
    .object({ jobs: z.record(z.string(), z.unknown()) })
    .parse(data).jobs;
  const config = job.parse(jobs[name]);
  const step = config.steps.find((s) =>
    s.uses?.includes("Swatinem-rust-cache@"),
  );
  expect(step?.with?.["save-if"]).toContain("refs/heads/master");
  return {
    runner: config["runs-on"],
    cargo: Object.entries(config.env).filter(([key]) =>
      key.startsWith("CARGO_"),
    ),
    step,
  };
}

test("master warms the same Rust caches that PRs restore", () => {
  expect(cache("rust-cache", "rust")).toEqual(cache("pr-tests", "rust"));
  expect(cache("web-e2e", "warm-cache")).toEqual(cache("web-e2e", "journeys"));
});
