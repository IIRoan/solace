import { rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import {
  BUILDS, DEPLOYMENTS, FRONTEND, GITOPS, SOURCE, kubeClient, kubeRequest, promote, promoteFrontend, releaseMigrations,
} from "./promote.mts";

type Resource = {
  metadata: { generation?: number; annotations?: Record<string, string> };
  spec?: unknown;
  data?: unknown;
  status?: {
    observedGeneration?: number; latestRevision?: string; remoteRevision?: string; latestImage?: string;
    availableReplicas?: number; updatedReplicas?: number; readyReplicas?: number; replicas?: number; terminatingReplicas?: number;
    conditions?: { type: string; status: string }[];
    artifact?: { path: string; digest: string; size: number };
  };
};
type OpenWatch = (path: string, signal: AbortSignal) => Promise<IncomingMessage>;

export const WATCHED = [
  ...["api", "notifications", "frontend", "stalwart"].map((name) => `${BUILDS}${name}`),
  ...["solace-api", "notifications", "stalwart-a", "stalwart-b"].map((name) => `${DEPLOYMENTS}${name}`),
  FRONTEND, SOURCE, `${GITOPS}solace-release-images`,
];

// Ignore resource versions, polling timestamps and managedFields: they do not make a release eligible.
export function releaseState(resource: Resource): string {
  const status = resource.status ?? {};
  return JSON.stringify({
    generation: resource.metadata.generation,
    keel: resource.metadata.annotations?.["keel.sh/policy"],
    spec: resource.spec,
    data: resource.data,
    status: {
      observedGeneration: status.observedGeneration,
      latestRevision: status.latestRevision, remoteRevision: status.remoteRevision, latestImage: status.latestImage,
      availableReplicas: status.availableReplicas, updatedReplicas: status.updatedReplicas, readyReplicas: status.readyReplicas,
      replicas: status.replicas, terminatingReplicas: status.terminatingReplicas,
      conditions: status.conditions?.filter(({ type }) => ["Ready", "Available"].includes(type)).map(({ type, status }) => ({ type, status })),
      artifact: status.artifact && { path: status.artifact.path, digest: status.artifact.digest, size: status.artifact.size },
    },
  });
}

export function reconcileQueue(run: () => Promise<void>) {
  let pending = false;
  let running: Promise<void> | undefined;
  return () => {
    pending = true;
    running ??= (async () => {
      try {
        while (pending) {
          pending = false;
          await run();
        }
      } finally {
        running = undefined;
      }
    })();
    return running;
  };
}

export async function* watchEvents(response: IncomingMessage) {
  response.setEncoding("utf8");
  let buffered = "";
  for await (const chunk of response) {
    buffered += chunk;
    let newline: number;
    while ((newline = buffered.indexOf("\n")) !== -1) {
      const line = buffered.slice(0, newline);
      if (line.length > 1024 * 1024) throw Error("Release watch event is too large");
      buffered = buffered.slice(newline + 1);
      if (line.trim()) yield JSON.parse(line) as { type: string; object: Resource };
    }
    if (buffered.length > 1024 * 1024) throw Error("Release watch event is too large");
  }
  if (buffered.trim()) throw Error("Incomplete release watch event");
}

export async function watchResource(
  path: string, open: OpenWatch, changed: () => void,
  connected: (ready: boolean) => void, signal: AbortSignal,
) {
  let previous: string | undefined;
  const observe = (resource?: Resource, deleted = false) => {
    const current = !resource || deleted ? "deleted" : releaseState(resource);
    if (current !== previous) {
      previous = current;
      changed();
    }
  };
  while (!signal.aborted) {
    let response: IncomingMessage | undefined;
    let reconnectDelay = 1000;
    let hasInitialObject = false;
    try {
      const slash = path.lastIndexOf("/");
      // Initial snapshots recover idle objects whose last-modified version has expired.
      const query = new URLSearchParams({
        watch: "true", allowWatchBookmarks: "true", timeoutSeconds: "300",
        sendInitialEvents: "true", resourceVersionMatch: "NotOlderThan",
        fieldSelector: `metadata.name=${path.slice(slash + 1)}`,
      });
      response = await open(`${path.slice(0, slash)}?${query}`, AbortSignal.any([signal, AbortSignal.timeout(330000)]));
      if (response.statusCode !== 200) throw Error(`Release watch failed (${response.statusCode})`);
      for await (const event of watchEvents(response)) {
        if (event.type === "ERROR") throw Error("Release watch reported an error");
        if (event.type === "BOOKMARK") {
          if (event.object.metadata.annotations?.["k8s.io/initial-events-end"] === "true") {
            if (!hasInitialObject) observe();
            connected(true);
          }
        } else if (["ADDED", "MODIFIED", "DELETED"].includes(event.type)) {
          hasInitialObject = true;
          observe(event.object, event.type === "DELETED");
        }
      }
    } catch {
      if (!signal.aborted) {
        console.error("Release watch disconnected; reconnecting.");
        reconnectDelay = 5000;
      }
    } finally {
      connected(false);
      response?.destroy();
    }
    if (!signal.aborted) await sleep(reconnectDelay, undefined, { signal }).catch(() => {});
  }
}

async function main() {
  rmSync("/tmp/ready", { force: true });
  const stop = new AbortController();
  process.once("SIGTERM", () => stop.abort());
  process.once("SIGINT", () => stop.abort());
  const api = kubeClient();
  const active = new Set<string>();
  let reconciled = false;
  let healthy = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const health = () => {
    const next = !stop.signal.aborted && reconciled && active.size === WATCHED.length;
    if (next === healthy) return;
    healthy = next;
    if (healthy) writeFileSync("/tmp/ready", "ready\n");
    else rmSync("/tmp/ready", { force: true });
  };
  const reconcile = reconcileQueue(async () => {
    if (stop.signal.aborted) return;
    let failed = false;
    // A failing step never holds back the others; the whole pass is retried.
    for (const step of [releaseMigrations, promoteFrontend, promote]) {
      failed = !(await step(api).then(() => true, () => false)) || failed;
    }
    if (!failed) {
      reconciled = true;
      clearTimeout(retry);
      retry = undefined;
    } else {
      reconciled = false;
      if (!stop.signal.aborted) {
        console.error("Release reconciliation failed; retrying after a delay.");
        retry ??= setTimeout(() => { retry = undefined; requestReconcile(); }, 10000);
      }
    }
    health();
  });
  const requestReconcile = () => {
    reconcile().catch(() => {
      console.error("Release controller stopped unexpectedly.");
      process.exitCode = 1;
      stop.abort();
    });
  };
  await Promise.all(WATCHED.map((path) => watchResource(path, (path, signal) => kubeRequest(path, undefined, signal),
    requestReconcile, (ready) => { if (ready) active.add(path); else active.delete(path); health(); }, stop.signal)));
  clearTimeout(retry);
  await reconcile();
}

if ((import.meta as ImportMeta & { main: boolean }).main) await main();
