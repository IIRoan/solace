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
  const finished = (status?: Status, recheck = false) => {
    if (status?.creator?.login !== "zeabur-local[bot]") return false;
    if (!recheck && (status.state === "failure" || status.state === "error")) {
      throw new Error(status.description || "Zeabur deployment failed");
    }
    return status.state === "success";
  };

  // A queued workflow may start after the cluster has already reported this revision.
  if (finished(await latest(), retry)) return;
  await post("pending", "Waiting for the Solace production rollout");
  let failure = "Could not verify the Solace production rollout";
  try {
    while (!signal?.aborted) {
      const ref = await request("/git/ref/heads/master") as { object: { sha: string } };
      if (finished(await latest())) return;
      const remaining = deadline - now();
      if (remaining <= 0 || ref.object.sha !== sha) {
        failure = remaining <= 0 ? `Solace rollout timed out after ${timeoutMinutes} minutes`
          : "Solace rollout superseded by a newer master commit";
        break;
      }
      const ms = Math.min(interval, remaining);
      if (pause) await pause(ms);
      else await sleep(ms, undefined, { signal });
    }
    throw new Error(failure);
  } catch (error) {
    // Close only our pending status, leaving a concurrent terminal result intact.
    const current = await latest();
    if (finished(current)) return;
    if (current?.state === "pending" && current.target_url === runUrl) {
      await post("failure", signal?.aborted ? "Solace rollout check cancelled" : failure);
    }
    throw error;
  }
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
    if (attempt === 3 || (response && response.status < 500 && response.status !== 429)) {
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
