import { expect, it } from "bun:test";

import { brokenByRunner, createHealer, type Job, MAX_ATTEMPTS, type Run, STUCK_AFTER_MS, stuckJobs, superseded } from "../ci-heal.ts";

const REPO = "example/solace";
const run = (overrides: Partial<Run> = {}): Run => ({
  id: 100,
  path: ".github/workflows/native-e2e-ios.yml",
  event: "pull_request",
  head_branch: "feature",
  head_sha: "abc123",
  head_repository: { id: 8, owner: { login: "example" } },
  workflow_id: 7,
  run_attempt: 1,
  status: "completed",
  conclusion: "failure",
  created_at: "2026-12-17T00:00:00Z",
  ...overrides,
});
const job = (overrides: Partial<Job> = {}): Job => ({
  id: 1,
  name: "iOS full recurring",
  status: "completed",
  conclusion: "failure",
  labels: ["macos-26"],
  created_at: "2026-12-17T00:00:00Z",
  steps: [{ name: "Set up job", conclusion: "success" }, { name: "Exercise the journeys", conclusion: "failure" }],
  ...overrides,
});

function fakeGitHub(responses: Record<string, unknown>) {
  responses = { "/pulls?": [{ head: { sha: "abc123", repo: { id: 8 } } }], ...responses };
  const calls: string[] = [];
  const api = async (path: string, method = "GET") => {
    calls.push(`${method} ${path}`);
    if (method === "POST") return null;
    const key = Object.keys(responses)
      .sort((x, y) => y.length - x.length)
      .find((prefix) => path.startsWith(`/repos/${REPO}${prefix}`));
    if (!key) throw new Error(`Unexpected request ${path}`);
    return responses[key];
  };
  return { api, calls, posts: () => calls.filter((call) => call.startsWith("POST")) };
}

it("blames the runner only for its own failure messages or a failed job setup", () => {
  expect(brokenByRunner(job(), ["The hosted runner: GitHub Actions 1000 lost communication with the server."])).toBe(true);
  expect(brokenByRunner(job({ conclusion: "cancelled", steps: [] }), ["The job was not acquired by Runner of type hosted even after multiple attempts"])).toBe(true);
  expect(brokenByRunner(job({ steps: [{ name: "Set up job", conclusion: "failure" }] }), [])).toBe(true);
  expect(brokenByRunner(job(), ["Process completed with exit code 1."])).toBe(false);
  expect(brokenByRunner(job({ conclusion: "cancelled" }), ["The operation was canceled."])).toBe(false);
  expect(brokenByRunner(job({ conclusion: "success" }), ["The runner has received a shutdown signal."])).toBe(false);
});

it("treats a newer run for the same branch and event as superseding", () => {
  expect(superseded(run(), [run({ id: 101 })])).toBe(true);
  expect(superseded(run(), [run({ id: 99 }), run({ id: 101, head_branch: "other" }), run({ id: 102, event: "push" })])).toBe(false);
});

it("finds jobs queued past the limit only when nothing with their labels is running", () => {
  const now = Date.parse("2026-12-17T03:00:00Z");
  const old = job({ status: "queued", conclusion: null, created_at: new Date(now - STUCK_AFTER_MS - 1000).toISOString() });
  const fresh = job({ id: 2, status: "queued", conclusion: null, created_at: new Date(now - 60_000).toISOString() });
  expect(stuckJobs([old, fresh], new Set(), now)).toEqual([old]);
  expect(stuckJobs([old], new Set(["macos-26"]), now)).toEqual([]);
});

it("re-runs a run that lost its runner, but not a superseded, exhausted or genuinely failing one", async () => {
  const lost = { "/check-runs/1/annotations": [{ message: "The runner has received a shutdown signal." }] };
  const jobs = { "/actions/runs/100/attempts": { jobs: [job()] } };
  const github = fakeGitHub({ "/actions/workflows/7/runs": { workflow_runs: [run()] }, ...jobs, ...lost });
  expect(await createHealer(github.api, REPO, () => {}).heal(run())).toBe(true);
  expect(github.posts()).toEqual([`POST /repos/${REPO}/actions/runs/100/rerun-failed-jobs`]);

  const newer = fakeGitHub({ "/actions/workflows/7/runs": { workflow_runs: [run({ id: 101 }), run()] }, ...jobs, ...lost });
  expect(await createHealer(newer.api, REPO, () => {}).heal(run())).toBe(false);

  const exhausted = fakeGitHub({});
  expect(await createHealer(exhausted.api, REPO, () => {}).heal(run({ run_attempt: MAX_ATTEMPTS }))).toBe(false);
  expect(exhausted.calls).toEqual([]);

  const genuine = fakeGitHub({
    "/actions/workflows/7/runs": { workflow_runs: [run()] },
    ...jobs,
    "/check-runs/1/annotations": [{ message: "Process completed with exit code 1." }],
  });
  expect(await createHealer(genuine.api, REPO, () => {}).heal(run())).toBe(false);
  expect(genuine.posts()).toEqual([]);

  const release = fakeGitHub({});
  expect(await createHealer(release.api, REPO, () => {}).heal(run({ path: ".github/workflows/expo-update.yml" }))).toBe(false);
});

it("refreshes PR Tests only when its single failure waited on a coverage run that passed on a re-run", async () => {
  const coverage = run({ id: 200, path: ".github/workflows/pr-tests-web.yml", conclusion: "success", run_attempt: 2 });
  const prTests = run({ id: 150, path: ".github/workflows/pr-tests.yml" });
  const responses = (failed: Job[]) => ({
    "/actions/runs?": { workflow_runs: [coverage, prTests] },
    "/actions/runs/150/attempts": { jobs: [job({ name: "Lint", conclusion: "success" }), ...failed] },
  });
  const waited = fakeGitHub(responses([job({ name: "Tests" })]));
  expect(await createHealer(waited.api, REPO, () => {}).refreshPrTests(coverage)).toBe(true);
  expect(waited.posts()).toEqual([`POST /repos/${REPO}/actions/runs/150/rerun-failed-jobs`]);

  const broken = fakeGitHub(responses([job({ name: "Tests" }), job({ id: 2, name: "Typecheck" })]));
  expect(await createHealer(broken.api, REPO, () => {}).refreshPrTests(coverage)).toBe(false);
  expect(await createHealer(fakeGitHub({}).api, REPO, () => {}).refreshPrTests({ ...coverage, run_attempt: 1 })).toBe(false);
});

it("cancels and re-runs a run whose job no runner picked up", async () => {
  const now = Date.parse("2026-12-17T03:00:00Z");
  const waiting = run({ id: 300, status: "in_progress", conclusion: null });
  let polled = 0;
  const github = fakeGitHub({
    "/actions/runs?": { workflow_runs: [waiting, run({ id: 301, status: "in_progress", conclusion: null, path: ".github/workflows/ci-heal.yml" })] },
    "/actions/runs/300/attempts": {
      jobs: [job({ status: "queued", conclusion: null, created_at: new Date(now - STUCK_AFTER_MS - 1).toISOString() })],
    },
    "/actions/runs/301/attempts": { jobs: [job({ id: 9, status: "in_progress", conclusion: null, labels: ["ubuntu-latest"] })] },
    "/actions/workflows/7/runs": { workflow_runs: [waiting] },
    "/actions/runs/300": run({ id: 300, conclusion: "cancelled" }),
  });
  await createHealer(github.api, REPO, () => {}).sweep(now, 301, async () => {
    polled++;
  });
  expect(polled).toBe(1);
  expect(github.posts()).toEqual([`POST /repos/${REPO}/actions/runs/300/cancel`, `POST /repos/${REPO}/actions/runs/300/rerun-failed-jobs`]);
});

it("never restores a closed PR, a superseded head or a same-named branch in another fork", async () => {
  for (const pulls of [[], [{ head: { sha: "new", repo: { id: 8 } } }], [{ head: { sha: "abc123", repo: { id: 9 } } }]]) {
    const github = fakeGitHub({
      "/pulls?": pulls,
      "/actions/workflows/7/runs": { workflow_runs: [run()] },
      "/actions/runs/100/attempts": { jobs: [job({ name: "Tests" })] },
      "/check-runs/1/annotations": [{ message: "The runner has received a shutdown signal." }],
      "/actions/runs?": { workflow_runs: [run({ path: ".github/workflows/pr-tests.yml" })] },
    });
    const healer = createHealer(github.api, REPO, () => {});
    expect(await healer.heal(run())).toBe(false);
    expect(await healer.refreshPrTests(run({
      path: ".github/workflows/pr-tests-web.yml", conclusion: "success", run_attempt: 2,
    }))).toBe(false);
    expect(github.posts()).toEqual([]);
  }
});

it("does not requeue a stalled run after its PR closes", async () => {
  const waiting = run({ status: "queued", conclusion: null });
  const github = fakeGitHub({
    "/pulls?": [],
    "/actions/runs?": { workflow_runs: [waiting] },
    "/actions/runs/100/attempts": { jobs: [job({ status: "queued", conclusion: null })] },
    "/actions/workflows/7/runs": { workflow_runs: [waiting] },
  });
  await createHealer(github.api, REPO, () => {}).sweep(Date.parse("2026-12-17T03:00:00Z"), 301, async () => {});
  expect(github.posts()).toEqual([]);
});
