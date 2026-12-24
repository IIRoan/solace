import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "@workspace/calendar-core/zod";
import { suitesForGroup } from "../run-tests.ts";

function workflow(name: string) {
  const path = join(import.meta.dir, "../../.github/workflows", name + ".yml");
  return Bun.YAML.parse(readFileSync(path, "utf8"));
}

const groups = ["web", "native", "shared"];
const steps = z.array(z.object({ run: z.string().optional() }));

describe("PR test coverage", () => {
  it("starts independent runs that cover every workspace exactly once", () => {
    const schema = z.object({
      name: z.string(),
      "run-name": z.string(),
      on: z.object({ pull_request: z.null() }),
      concurrency: z.object({
        group: z.string(),
        "cancel-in-progress": z.literal(true),
      }),
      jobs: z.object({ coverage: z.object({ steps }) }),
    });
    const runs = groups.map((group) =>
      schema.parse(workflow("pr-tests-" + group)),
    );
    const keys = runs.map((run) => run.concurrency.group);
    expect(new Set(keys).size).toBe(groups.length);
    const paths = runs.flatMap((run, index) => {
      expect(run["run-name"]).toBe(
        "${{ github.workflow }} · PR #${{ github.event.number }} · ${{ github.sha }}",
      );
      expect(run.concurrency.group).toContain("${{ github.event.number }}");
      const commands = run.jobs.coverage.steps.flatMap(
        (step) => step.run ?? [],
      );
      expect(commands).toEqual([
        ...(groups[index] === "native"
          ? ["bun test scripts/tests/native-fingerprint.test.ts"]
          : []),
        `bun run test:coverage --group=${groups[index]} --summary="$GITHUB_STEP_SUMMARY"`,
      ]);
      return suitesForGroup(groups[index]).map((suite) => suite.cwd);
    });
    expect(paths.sort()).toEqual(
      suitesForGroup()
        .map((suite) => suite.cwd)
        .sort(),
    );
  });

  it("keeps the UI and native coverage artifacts with their producers", () => {
    const names = (group: string) =>
      suitesForGroup(group).map((suite) => suite.name);
    expect(names("web")).toEqual(expect.arrayContaining(["web", "ui"]));
    expect(names("native")).toEqual(
      expect.arrayContaining(["native-core", "native-calendar", "native-mail"]),
    );
    expect(names("shared")).toContain("calendar-core");
  });

  it("fails an empty or misspelled group instead of reporting success", () => {
    expect(() => suitesForGroup("")).toThrow();
    expect(() => suitesForGroup("nativ")).toThrow();
  });
});

describe("required Tests check", () => {
  const test = z.object({
    name: z.literal("Tests"),
    needs: z.array(z.string()),
    if: z.literal("${{ !cancelled() }}"),
    steps: z.array(z.object({ run: z.string() })),
  });
  const { jobs } = z
    .object({ jobs: z.object({ test }) })
    .parse(workflow("pr-tests"));
  const [local, coverage] = jobs.test.steps;
  const revision = "PR #42 · merge-sha";
  const runs = groups.map((group) => ({
    id: 1,
    path: `.github/workflows/pr-tests-${group}.yml`,
    name: group,
    display_title: group + " · " + revision,
    status: "completed",
    conclusion: "success",
  }));

  function checkRuns(workflow_runs: typeof runs) {
    const script = [
      'gh() { printf "%s" "$RUNS"; }',
      "sleep() { exit 75; }",
      coverage.run,
    ].join("\n");
    return Bun.spawnSync(["bash", "-eo", "pipefail", "-c", script], {
      env: { REVISION: revision, RUNS: JSON.stringify({ workflow_runs }) },
    }).exitCode;
  }

  it("requires all validation and automation jobs", () => {
    expect(jobs.test.needs.sort()).toEqual([
      "automation",
      "build-web",
      "changes",
      "lint",
      "typecheck",
    ]);
    for (const result of ["success", "failure", "cancelled", "skipped"]) {
      const RESULTS = JSON.stringify({
        lint: { result },
        changes: { result: "success" },
      });
      const { exitCode } = Bun.spawnSync(["bash", "-c", local.run], {
        env: { RESULTS },
      });
      expect(exitCode).toBe(result === "success" ? 0 : 1);
    }
  });

  it("requires the latest result for each coverage workflow", () => {
    expect(checkRuns(runs)).toBe(0);
    // GitHub can use the display title as the name before a workflow lands on the default branch.
    expect(
      checkRuns(runs.map((run) => ({ ...run, name: run.display_title }))),
    ).toBe(0);
    for (const run of runs) {
      for (const conclusion of ["failure", "cancelled", "skipped"]) {
        expect(checkRuns([{ ...run, id: 2, conclusion }, ...runs])).toBe(1);
      }
    }
  });

  it("waits for missing or pending results and ignores another merge", () => {
    const [web, ...others] = runs;
    expect(checkRuns(others)).toBe(75);
    expect(
      checkRuns([
        { ...web, display_title: "web · PR #42 · old-merge" },
        ...others,
      ]),
    ).toBe(75);
    expect(checkRuns([...runs, { ...web, id: 2, status: "queued" }])).toBe(75);
  });
});

describe("closed PR cleanup", () => {
  const { jobs } = z.object({
    on: z.object({ pull_request: z.object({ types: z.tuple([z.literal("closed")]) }) }),
    jobs: z.object({ cancel: z.object({ steps: z.tuple([z.object({ run: z.string() })]) }) }),
  }).parse(workflow("cancel-closed-pr"));

  const candidate = {
    id: 1, event: "pull_request", status: "queued", created_at: "2026-12-01T10:00:00Z",
    head_repository: { id: 42 }, head_branch: "feature/one", pull_requests: [],
  };

  function cancel(open: string) {
    const script = [
      'gh() {',
      '  case "$*" in',
      '    *"/pulls "*) printf "%s" "$OPEN" ;;',
      '    *"/actions/runs "*) printf "%s" "$RUNS" ;;',
      '    *"/cancel "*) echo "$4" ;;',
      '    *) exit 2 ;;',
      '  esac',
      '}',
      jobs.cancel.steps[0].run,
    ].join("\n");
    const result = Bun.spawnSync(["bash", "-c", script], {
      env: {
        GITHUB_REPOSITORY: "example/solace", GITHUB_RUN_ID: "10", HEAD_OWNER: "example", PR: "7", OPEN: open,
        HEAD_REF: candidate.head_branch, HEAD_REPO: "42", CLOSED_AT: "2026-12-01T11:00:00Z",
        RUNS: JSON.stringify({ workflow_runs: [
          candidate,
          { ...candidate, id: 2, pull_requests: [{ number: 7 }], status: "in_progress" },
          { ...candidate, id: 3, event: "push" },
          { ...candidate, id: 4, event: "workflow_dispatch" },
          { ...candidate, id: 5, head_repository: { id: 43 } },
          { ...candidate, id: 6, head_branch: "other" },
          { ...candidate, id: 7, pull_requests: [{ number: 8 }] },
          { ...candidate, id: 8, status: "completed" },
          { ...candidate, id: 9, created_at: "2026-12-01T11:03:00Z" },
          { ...candidate, id: 10, created_at: "2026-12-01T11:00:00Z" },
        ] }),
      },
    });
    expect(result.exitCode).toBe(0);
    return result.stdout.toString().split("\n").filter((line) => line.endsWith("/cancel"));
  }

  it("stops only unfinished checks for the closed source, even after GitHub drops the PR link", () => {
    expect(cancel("")).toEqual(["repos/example/solace/actions/runs/1/cancel", "repos/example/solace/actions/runs/2/cancel"]);
  });

  it("leaves a reopened or reused branch alone", () => {
    expect(cancel("7")).toEqual([]);
    expect(cancel("8")).toEqual([]);
  });
});
