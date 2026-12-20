/** Re-runs CI jobs that GitHub's runners broke, and refreshes PR Tests once a re-run coverage run passes. */
import * as z from "@workspace/calendar-core/zod";

/** Workflows whose failed jobs are safe to run again; release and publish workflows are left to people. */
export const HEALED_WORKFLOWS = [
  ".github/workflows/pr-tests.yml",
  ".github/workflows/pr-tests-web.yml",
  ".github/workflows/pr-tests-native.yml",
  ".github/workflows/pr-tests-shared.yml",
  ".github/workflows/native-e2e-ios.yml",
  ".github/workflows/native-e2e-android.yml",
  ".github/workflows/web-e2e.yml",
  ".github/workflows/codeql.yml",
  ".github/workflows/security.yml",
];
const COVERAGE_WORKFLOWS = HEALED_WORKFLOWS.filter((path) => /pr-tests-\w+\.yml$/.test(path));
const PR_TESTS = ".github/workflows/pr-tests.yml";
/** The first run plus four re-runs, since short macOS arm64 capacity can leave a job unacquired several times in a row. */
export const MAX_ATTEMPTS = 5;
/** A job queued this long while nothing with its runner labels runs in the repository was never picked up. */
export const STUCK_AFTER_MS = 60 * 60 * 1000;
const SWEEP_WINDOW_MS = 6 * 60 * 60 * 1000;
const RUNNER_FAILURES = [
  /was not acquired by runner/i,
  /no enabled runners online/i,
  /lost communication with the server/i,
  /runner has received a shutdown signal/i,
  /hosted runner encountered an error/i,
  /internal server error\. correlation id/i,
];

const runSchema = z.object({
  id: z.number(),
  path: z.string(),
  event: z.string(),
  head_branch: z.string().nullable(),
  head_sha: z.string(),
  head_repository: z.object({ id: z.number(), owner: z.object({ login: z.string() }) }).nullable(),
  workflow_id: z.number(),
  run_attempt: z.number(),
  status: z.string().nullable(),
  conclusion: z.string().nullable(),
  created_at: z.string(),
});
const jobSchema = z.object({
  id: z.number(),
  name: z.string(),
  status: z.string(),
  conclusion: z.string().nullable(),
  labels: z.array(z.string()),
  created_at: z.string(),
  steps: z.array(z.object({ name: z.string(), conclusion: z.string().nullable() })).optional(),
});
const openPullsSchema = z.array(z.object({
  head: z.object({ sha: z.string(), repo: z.object({ id: z.number() }).nullable() }),
}));
const runsSchema = z.object({ workflow_runs: z.array(runSchema) });
const jobsSchema = z.object({ jobs: z.array(jobSchema) });
const annotationsSchema = z.array(z.object({ message: z.string().nullable() }));

export type Run = z.infer<typeof runSchema>;
export type Job = z.infer<typeof jobSchema>;
type Api = (path: string, method?: "GET" | "POST") => Promise<unknown>;

const failed = (conclusion: string | null) => conclusion === "failure" || conclusion === "cancelled" || conclusion === "timed_out";

/** A job GitHub's infrastructure broke: a runner failure annotation, or a failed "Set up job" step. */
export function brokenByRunner(job: Job, annotations: string[]): boolean {
  if (!failed(job.conclusion)) return false;
  if (annotations.some((message) => RUNNER_FAILURES.some((pattern) => pattern.test(message)))) return true;
  return job.steps?.some((step) => step.name === "Set up job" && step.conclusion === "failure") ?? false;
}

/** A newer run of the same workflow for the same branch and event makes this one obsolete. */
export function superseded(run: Run, siblings: Run[]): boolean {
  return siblings.some((other) => other.id > run.id && other.head_branch === run.head_branch && other.event === run.event);
}

/** Queued jobs no runner picked up while nothing with their labels was busy in the repository. */
export function stuckJobs(jobs: Job[], busyLabels: Set<string>, now: number): Job[] {
  return jobs.filter(
    (job) =>
      job.status === "queued" &&
      now - Date.parse(job.created_at) > STUCK_AFTER_MS &&
      !job.labels.some((label) => busyLabels.has(label)),
  );
}

export function createHealer(api: Api, repo: string, log: (line: string) => void = console.log) {
  const get = async <T>(schema: z.ZodType<T>, path: string) => schema.parse(await api(`/repos/${repo}${path}`));
  const run = (id: number) => get(runSchema, `/actions/runs/${id}`);
  const jobs = async (target: Run) =>
    (await get(jobsSchema, `/actions/runs/${target.id}/attempts/${target.run_attempt}/jobs?per_page=100`)).jobs;
  const annotations = async (job: Job) =>
    (await get(annotationsSchema, `/check-runs/${job.id}/annotations?per_page=50`)).flatMap(({ message }) => message ?? []);
  // A merged PR may have no newer workflow run and GitHub can drop its link from the run.
  const stillNeeded = async (target: Run) => {
    if (target.event !== "pull_request") return true;
    const source = target.head_repository;
    if (!source || !target.head_branch) return false;
    const head = encodeURIComponent(`${source.owner.login}:${target.head_branch}`);
    const open = await get(openPullsSchema, `/pulls?state=open&head=${head}&per_page=100`);
    return open.some((pr) => pr.head.repo?.id === source.id && pr.head.sha === target.head_sha);
  };
  const rerunFailed = async (target: Run, reason: string) => {
    if (!(await stillNeeded(target))) return false;
    log(`Re-running the failed jobs of run ${target.id} (attempt ${target.run_attempt}): ${reason}`);
    await api(`/repos/${repo}/actions/runs/${target.id}/rerun-failed-jobs`, "POST");
    return true;
  };
  const isSuperseded = async (target: Run) => {
    const branch = target.head_branch ? `&branch=${encodeURIComponent(target.head_branch)}` : "";
    const siblings = await get(runsSchema, `/actions/workflows/${target.workflow_id}/runs?event=${target.event}${branch}&per_page=10`);
    return superseded(target, siblings.workflow_runs);
  };

  /** Re-run a completed run's failed jobs when at least one of them was broken by its runner. */
  async function heal(target: Run): Promise<boolean> {
    if (target.status !== "completed" || !failed(target.conclusion) || !HEALED_WORKFLOWS.includes(target.path)) return false;
    if (target.run_attempt >= MAX_ATTEMPTS || (await isSuperseded(target))) return false;
    for (const job of (await jobs(target)).filter((candidate) => failed(candidate.conclusion))) {
      if (brokenByRunner(job, await annotations(job))) {
        return rerunFailed(target, `GitHub's runner failed "${job.name}"`);
      }
    }
    return false;
  }

  /** Once a re-run coverage run passes, re-run the PR Tests check that failed only because it waited on that coverage. */
  async function refreshPrTests(coverage: Run): Promise<boolean> {
    if (coverage.conclusion !== "success" || coverage.run_attempt < 2 || !COVERAGE_WORKFLOWS.includes(coverage.path)) return false;
    const runs = await get(runsSchema, `/actions/runs?event=pull_request&head_sha=${coverage.head_sha}&per_page=100`);
    const prTests = runs.workflow_runs.filter(({ path }) => path === PR_TESTS).sort((a, b) => b.id - a.id)[0];
    if (!prTests || prTests.status !== "completed" || prTests.conclusion !== "failure" || prTests.run_attempt >= MAX_ATTEMPTS) return false;
    const failedJobs = (await jobs(prTests)).filter((job) => failed(job.conclusion));
    if (failedJobs.length !== 1 || failedJobs[0].name !== "Tests") return false;
    return rerunFailed(prTests, "a coverage run it waits on passed on a re-run");
  }

  /** Cancel a run whose job no runner picked up, then queue its unfinished jobs again. */
  async function requeue(target: Run, job: Job, wait: (ms: number) => Promise<void>) {
    log(`"${job.name}" in run ${target.id} has waited over an hour with no runner; cancelling and re-running it`);
    await api(`/repos/${repo}/actions/runs/${target.id}/cancel`, "POST");
    for (let tries = 0; tries < 60; tries++) {
      await wait(10_000);
      const latest = await run(target.id);
      if (latest.status === "completed") return rerunFailed(latest, "it was cancelled after no runner picked it up");
    }
    log(`Run ${target.id} did not finish cancelling; the next sweep will look again`);
  }

  /** Hourly: heal recent runs whose completion event was missed, and requeue jobs that no runner picked up. */
  async function sweep(now: number, currentRunId: number, wait: (ms: number) => Promise<void>) {
    const since = new Date(now - SWEEP_WINDOW_MS).toISOString();
    const recent = (await get(runsSchema, `/actions/runs?created=>=${since}&per_page=100`)).workflow_runs;
    for (const target of recent) {
      if (target.status === "completed") {
        if (!(await heal(target))) await refreshPrTests(target);
      }
    }
    const active = recent.filter((target) => target.status !== "completed" && target.id !== currentRunId);
    const activeJobs = await Promise.all(active.map(async (target) => ({ target, jobs: await jobs(target) })));
    const busy = new Set(activeJobs.flatMap(({ jobs: list }) => list.filter((job) => job.status === "in_progress").flatMap((job) => job.labels)));
    for (const { target, jobs: list } of activeJobs) {
      if (!HEALED_WORKFLOWS.includes(target.path) || target.run_attempt >= MAX_ATTEMPTS) continue;
      const [stuck] = stuckJobs(list, busy, now);
      if (stuck && !(await isSuperseded(target)) && (await stillNeeded(target))) await requeue(target, stuck, wait);
    }
  }

  return { heal, refreshPrTests, sweep, run };
}

function githubApi(token: string): Api {
  return async (path, method = "GET") => {
    const response = await fetch(`https://api.github.com${path}`, {
      method,
      headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28" },
    });
    if (!response.ok) throw new Error(`GitHub API ${method} ${path.split("?")[0]} answered ${response.status}`);
    const body = await response.text();
    return body ? JSON.parse(body) : null;
  };
}

if (import.meta.main) {
  const token = process.env.GH_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!token || !repo) throw new Error("GH_TOKEN and GITHUB_REPOSITORY are required");
  const healer = createHealer(githubApi(token), repo);
  const runId = Number(process.env.HEAL_RUN_ID);
  if (runId) {
    const target = await healer.run(runId);
    if (!(await healer.heal(target))) await healer.refreshPrTests(target);
  } else {
    await healer.sweep(Date.now(), Number(process.env.GITHUB_RUN_ID), (ms) => Bun.sleep(ms));
  }
}
