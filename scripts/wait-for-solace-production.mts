import { setTimeout as sleep } from "node:timers/promises";

const context = "zeabur/production";
const timeoutMinutes = 60;
const interval = 60_000;

type Status = { context: string; state: string; creator?: { login: string }; description?: string; target_url?: string };
type Write = { context: string; state: "pending" | "failure"; description: string; target_url: string };
type Request = (path: string, body?: Write) => Promise<unknown>;
type Options = { now?: () => number; pause?: (ms: number) => Promise<void>; retry?: boolean; signal?: AbortSignal };

export async function waitForProduction(
  sha: string, runUrl: string, request: Request, { now = Date.now, pause, retry, signal }: Options = {},
) {
  const deadline = now() + timeoutMinutes * 60_000;
  const post = (state: Write["state"], description: string) =>
    request(`/statuses/${sha}`, { context, state, description, target_url: runUrl });
  const latest = async () => {
    const statuses = await request(`/commits/${sha}/statuses?per_page=100`) as Status[];
    return statuses.find((entry) => entry.context === context);
  };
  const pendingHere = (status?: Status) => status?.state === "pending" && status.target_url === runUrl;
  const finished = (status?: Status, recheck = false) => {
    if (status?.creator?.login !== "zeabur-local[bot]") return false;
    if (!recheck && (status.state === "failure" || status.state === "error")) {
      throw new Error(status.description || "Zeabur deployment failed");
    }
    return status.state === "success";
  };

  // A newer push can arrive while this exact commit is still finishing its rollout.
  let started = false;
  while (!signal?.aborted && now() < deadline) {
    const current = await latest().catch(() => null);
    if (current !== null) {
      if (finished(current, !started && retry)) return;
      if (!started) {
        // A lost response can hide a successful write. Read the status again before retrying.
        started = pendingHere(current) || await post("pending", "Waiting for the Solace production rollout").then(() => true, () => false);
        if (!started) console.warn("Could not post pending. Retrying within the original deadline.");
      }
    } else {
      console.warn("Could not read the deployment status. Retrying within the original deadline.");
    }
    const ms = Math.min(interval, deadline - now());
    if (ms <= 0 || signal?.aborted) break;
    if (pause) await pause(ms);
    else await sleep(ms, undefined, { signal }).catch((error) => { if (!signal?.aborted) throw error; });
  }

  // Close only our pending status, leaving a concurrent terminal result intact.
  const current = await latest();
  if (finished(current)) return;
  const reason = signal?.aborted ? "Solace rollout check cancelled" : `Solace rollout timed out after ${timeoutMinutes} minutes`;
  if (!current || pendingHere(current)) await post("failure", reason);
  throw new Error(reason);
}

async function github(path: string, body?: Write) {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${process.env.GH_TOKEN}`,
        "Content-Type": "application/json",
        "X-GitHub-Api-Version": "2026-03-10",
      },
      body: body && JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    }).catch(() => undefined);
    if (response?.ok) return response.json();
    await response?.body?.cancel();
    if (body?.state === "pending" || attempt === 3 || (response && response.status < 500 && response.status !== 429)) {
      throw new Error(`GitHub deployment status request failed (${response?.status ?? "network"})`);
    }
    await sleep(2000 * 2 ** attempt);
  }
}

if ((import.meta as ImportMeta & { main: boolean }).main) {
  const { GITHUB_SHA, GITHUB_REPOSITORY, GITHUB_RUN_ID, GH_TOKEN } = process.env;
  if (!GITHUB_SHA || !GITHUB_REPOSITORY || !GITHUB_RUN_ID || !GH_TOKEN) throw new Error("Missing GitHub Actions environment");
  const stop = new AbortController();
  process.once("SIGINT", () => stop.abort());
  process.once("SIGTERM", () => stop.abort());
  await waitForProduction(GITHUB_SHA, `https://github.com/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`, github,
    { retry: Number(process.env.GITHUB_RUN_ATTEMPT) > 1, signal: stop.signal });
  console.info(`Zeabur confirmed production rollout of ${GITHUB_SHA}`);
}
