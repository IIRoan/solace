import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { get } from "node:https";
import type { Readable } from "node:stream";
import { json } from "node:stream/consumers";
import { setTimeout as delay } from "node:timers/promises";

const repository = "IIRoan/solace";
const context = "zeabur/production";
const serviceAccount = "/var/run/secrets/kubernetes.io/serviceaccount";
const appSecret = "/var/run/secrets/zeabur-github";
const workloadsPath = "/apis/apps/v1/namespaces/solace-mail";
const builderPath = "/apis/builder.zeabur.com/v1alpha1/namespaces/solace-mail";
const components = ["api", "notifications", "frontend"];

export type Workload = {
  metadata: { generation: number; deletionTimestamp?: string; annotations?: Record<string, string> };
  spec: { replicas: number; template: { spec: { containers: { name: string; image: string }[] } } };
  status?: {
    observedGeneration?: number;
    replicas?: number;
    updatedReplicas?: number;
    readyReplicas?: number;
    availableReplicas?: number;
    terminatingReplicas?: number;
    currentRevision?: string;
    updateRevision?: string;
    conditions?: Condition[];
  };
};

type Release = { revision: string; frontend: string; api: string; notifications: string };
type Status = { context: string; state: string; target_url?: string };
type Condition = { type: string; status: string; reason?: string };
type Build = {
  metadata: { uid: string; generation: number };
  spec: { source: { git?: { ref?: string } }; suspend?: boolean };
  status?: { observedGeneration?: number; remoteRevision?: string; latestRevision?: string; latestImage?: string; lastBuildRunRef?: string };
};
type BuildRun = {
  metadata: { name: string; ownerReferences?: { uid: string; controller?: boolean }[] };
  spec: { buildRef: string; ref?: string; revision: string };
  status?: { phase?: string };
};
type Migration = {
  metadata: { name: string };
  spec: Pick<Workload["spec"], "template">;
  status?: { conditions?: Condition[] };
};
type Failure = { sha: string; description: string };
type ReadBuild = (name: string) => Promise<Build>;

function currentMaster(build: Build) {
  if (!build.spec.suspend && build.spec.source.git?.ref === "refs/heads/master" &&
      build.status?.observedGeneration === build.metadata.generation) return build.status;
}

export async function buildFailure(run: BuildRun, read: ReadBuild): Promise<Failure | undefined> {
  const { buildRef, revision, ref } = run.spec;
  const phase = run.status?.phase;
  if (phase !== "Failed" && phase !== "Cancelled") return;
  if (!components.includes(buildRef) || ref !== "refs/heads/master" || !/^[a-f0-9]{40}$/.test(revision)) return;
  const build = await read(buildRef);
  const current = currentMaster(build);
  if (current?.remoteRevision !== revision || current.lastBuildRunRef !== run.metadata.name ||
      !run.metadata.ownerReferences?.some((owner) => owner.controller && owner.uid === build.metadata.uid)) return;
  return { sha: revision, description: `Solace ${buildRef} build ${phase.toLowerCase()}` };
}

// Keel may deploy the tag without the builder's digest. Never infer the commit from a tag prefix.
function imageRevision(build: Build, image?: string) {
  const { latestRevision, remoteRevision, latestImage } = currentMaster(build) ?? {};
  if (!latestRevision || !/^[a-f0-9]{40}$/.test(latestRevision) ||
      latestRevision !== remoteRevision || !latestImage || !image) return;
  const [tag, digest] = latestImage.split("@");
  if (!/^sha256:[a-f0-9]{64}$/.test(digest ?? "")) return;
  const repository = tag.replace(/:[^/]+$/, "");
  if ([latestImage, tag, `${repository}@${digest}`].includes(image)) return latestRevision;
}

export async function migrationFailure(job: Migration, read: ReadBuild): Promise<Failure | undefined> {
  if (!job.status?.conditions?.some((c) => c.type === "Failed" && c.status === "True")) return;
  const image = job.spec.template.spec.containers.find((c) => c.name === "migrate")?.image;
  const sha = imageRevision(await read("api"), image);
  if (sha && job.metadata.name === `solace-migrate-${sha.slice(0, 12)}`) {
    return { sha, description: "Solace database migration failed" };
  }
}

export async function rolloutFailure(workload: Workload, component: "api" | "notifications", read: ReadBuild): Promise<Failure | undefined> {
  if (workload.metadata.deletionTimestamp || workload.status?.observedGeneration !== workload.metadata.generation ||
      !workload.status?.conditions?.some((c) => c.type === "Progressing" && c.status === "False" && c.reason === "ProgressDeadlineExceeded")) return;
  const name = component === "api" ? "api" : "worker";
  const image = workload.spec.template.spec.containers.find((c) => c.name === name)?.image;
  const sha = imageRevision(await read(component), image);
  if (sha) return { sha, description: `Solace ${component} rollout exceeded its progress deadline` };
}

function readyImage(workload: Workload, container: string) {
  const { metadata, spec, status = {} } = workload;
  const replicas = spec.replicas;
  if (metadata.deletionTimestamp || !(replicas > 0) || status.observedGeneration !== metadata.generation ||
      status.replicas !== replicas || status.updatedReplicas !== replicas ||
      status.readyReplicas !== replicas || status.availableReplicas !== replicas ||
      (status.terminatingReplicas ?? 0) > 0) return;
  return spec.template.spec.containers.find(({ name }) => name === container)?.image;
}

export function completedRelease(frontend: Workload): Release | undefined {
  const { currentRevision, updateRevision } = frontend.status ?? {};
  const image = readyImage(frontend, "frontend");
  if (!image || !currentRevision || currentRevision !== updateRevision) return;
  try {
    const release = JSON.parse(frontend.metadata.annotations?.["solace.onl/release"] ?? "null") as Partial<Release> | null;
    if (release?.frontend === image && typeof release.revision === "string" && /^[a-f0-9]{40}$/.test(release.revision) &&
        typeof release.api === "string" && typeof release.notifications === "string") {
      return { frontend: image, revision: release.revision, api: release.api, notifications: release.notifications };
    }
  } catch {
    // Older and manually updated workloads may lack valid release metadata.
  }
}

export async function backendsReady(read: (path: string) => Promise<Workload>, release: Release) {
  const backends = [
    { key: "api", name: "solace-api", container: "api" },
    { key: "notifications", name: "notifications", container: "worker" },
  ] as const;
  const checks = await Promise.all(backends.map(async ({ key, name, container }) =>
    readyImage(await read(`${workloadsPath}/deployments/${name}`), container) === release[key]));
  return checks.every(Boolean);
}

function httpError(service: string, status: number | undefined) {
  return Object.assign(new Error(`${service} request failed`), { code: `${service}-${status}` });
}

function errorLabel(error: unknown) {
  return error instanceof Error ? ("code" in error ? error.code : error.name) : "Error";
}

function kubernetes(ca: Buffer) {
  return async (path: string, timeout = 10000) => {
    const token = (await readFile(`${serviceAccount}/token`, "utf8")).trim();
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      get(new URL(path, "https://kubernetes.default.svc"), {
        ca,
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(timeout),
      }, resolve).on("error", reject);
    });
    if (response.statusCode !== 200) {
      response.resume();
      throw httpError("kubernetes", response.statusCode);
    }
    return response;
  };
}

async function* lines(response: Readable) {
  let rest = "";
  for await (const chunk of response.setEncoding("utf8")) {
    const parts = (rest + chunk).split("\n");
    rest = parts.pop() ?? "";
    for (const line of parts) if (line) yield line;
  }
  if (rest) yield rest;
}

type Watch = (path: string, timeout: number) => Promise<Readable>;

async function watch<T>(
  request: Watch, resource: string, selector: Record<string, string>, observe: (object: T) => Promise<void>, signal?: AbortSignal,
) {
  const parameters = new URLSearchParams({
    ...selector,
    watch: "true",
    sendInitialEvents: "true",
    resourceVersionMatch: "NotOlderThan",
    allowWatchBookmarks: "true",
    timeoutSeconds: "300",
  });
  const path = `${resource}?${parameters}`;
  while (!signal?.aborted) {
    try {
      const response = await request(path, 320000);
      for await (const line of lines(response)) {
        const { type, object } = JSON.parse(line) as { type: string; object: T & { code?: number } };
        if (type === "ERROR") throw httpError("kubernetes", object.code);
        if (type === "ADDED" || type === "MODIFIED") await observe(object);
        if (signal?.aborted) return;
      }
    } catch (error) {
      console.error("Retrying Solace rollout watch", errorLabel(error));
      await delay(5000);
    }
  }
}

export function watchFrontend(request: Watch, complete: (release: Release) => Promise<boolean>, signal?: AbortSignal) {
  let reported: string | undefined;
  return watch<Workload>(request, `${workloadsPath}/statefulsets`, { fieldSelector: "metadata.name=solace-web" }, async (object) => {
    const release = completedRelease(object);
    if (release && release.revision !== reported && await complete(release)) reported = release.revision;
  }, signal);
}

export async function watchFailures(
  request: Watch, read: ReadBuild, report: (failure: Failure) => Promise<void>, signal?: AbortSignal,
) {
  const notify = async (result: Promise<Failure | undefined>) => {
    const failure = await result;
    if (failure) await report(failure);
  };
  await Promise.all([
    watch<BuildRun>(request, `${builderPath}/buildruns`, { labelSelector: `builder.zeabur.com/build in (${components.join(",")})` },
      (run) => notify(buildFailure(run, read)), signal),
    watch<Migration>(request, "/apis/batch/v1/namespaces/solace-mail/jobs", { labelSelector: "app.kubernetes.io/name=solace-migrate" },
      (job) => notify(migrationFailure(job, read)), signal),
    watch<Workload>(request, `${workloadsPath}/deployments`, { fieldSelector: "metadata.name=solace-api" },
      (workload) => notify(rolloutFailure(workload, "api", read)), signal),
    watch<Workload>(request, `${workloadsPath}/deployments`, { fieldSelector: "metadata.name=notifications" },
      (workload) => notify(rolloutFailure(workload, "notifications", read)), signal),
  ]);
}

const jwtPart = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

function appJwt(issuer: string, key: KeyObject) {
  const now = Math.floor(Date.now() / 1000);
  const claims = `${jwtPart({ alg: "RS256", typ: "JWT" })}.${jwtPart({ iss: issuer, iat: now - 60, exp: now + 540 })}`;
  return `${claims}.${sign("RSA-SHA256", Buffer.from(claims), key).toString("base64url")}`;
}

async function github<T>(path: string, token: string, body?: object): Promise<T> {
  const response = await fetch(`https://api.github.com${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "solace-production-status",
      "X-GitHub-Api-Version": "2026-03-10",
    },
    body: body && JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw httpError("github", response.status);
  }
  return response.json() as Promise<T>;
}

async function installationToken() {
  const issuer = (await readFile(`${appSecret}/app-id`, "utf8")).trim();
  const key = createPrivateKey(await readFile(`${appSecret}/private-key`, "utf8"));
  const jwt = appJwt(issuer, key);
  const installation = await github<{ id: number }>(`/repos/${repository}/installation`, jwt);
  const { token } = await github<{ token: string }>(`/app/installations/${installation.id}/access_tokens`, jwt, {
    repositories: ["solace"],
    permissions: { statuses: "write" },
  });
  return token;
}

export async function postResult(
  request: (path: string, body?: Status & Record<string, string>) => Promise<unknown>, sha: string, failure?: string,
) {
  const prior = await request(`/repos/${repository}/commits/${sha}/status?per_page=100`) as { statuses: Status[] };
  const current = prior.statuses.find((status) => status.context === context);
  // Only an open workflow attempt accepts events, including snapshots replayed after a reconnect.
  if (current?.state !== "pending") return current?.state;
  const actions = `https://github.com/${repository}/actions`;
  const details = current.target_url?.startsWith(`${actions}/runs/`) ? current.target_url : `${actions}/workflows/solace-production.yml`;
  await request(`/repos/${repository}/statuses/${sha}`, {
    state: failure ? "failure" : "success",
    context,
    description: failure ?? "Solace rollout ready",
    target_url: failure ? details : "https://solace.onl",
  });
  return "posted";
}

async function report(sha: string, failure?: string) {
  const event = failure ? "deploy-failed" : "deploy-succeeded";
  if (process.env.DRY_RUN === "true") {
    console.info(`dry-run ${event} ${sha}`);
    return true;
  }
  for (let attempt = 0; ; attempt += 1) {
    try {
      const token = await installationToken();
      const result = await postResult((path, body) => github(path, token, body), sha, failure);
      if (result === "posted") console.info(`${event} ${sha}`);
      return result === "posted" || result === "success";
    } catch (error) {
      if (attempt === 5) throw error;
      await delay(2000 * 2 ** attempt);
    }
  }
}

async function main() {
  const request = kubernetes(await readFile(`${serviceAccount}/ca.crt`));
  console.info("Watching Solace production rollouts");
  await Promise.all([
    watchFrontend(request, async (release) => {
      if (!await backendsReady(async (path) => await json(await request(path)) as Workload, release)) return false;
      return report(release.revision);
    }),
    watchFailures(request, async (name) => await json(await request(`${builderPath}/builds/${name}`)) as Build,
      async ({ sha, description }) => { await report(sha, description); }),
  ]);
}

if ((import.meta as ImportMeta & { main: boolean }).main) {
  main().catch((error) => {
    console.error("Could not start rollout reporter", errorLabel(error));
    process.exitCode = 1;
  });
}
