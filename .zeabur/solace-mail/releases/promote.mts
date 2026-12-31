import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { get, type IncomingMessage } from "node:http";
import { request } from "node:https";
import { json } from "node:stream/consumers";

export const GITOPS = "/api/v1/namespaces/solace-gitops/configmaps/";
export const BUILDS = "/apis/builder.zeabur.com/v1alpha1/namespaces/solace-mail/builds/";
export const DEPLOYMENTS = "/apis/apps/v1/namespaces/solace-mail/deployments/";
export const FRONTEND = "/apis/apps/v1/namespaces/solace-mail/statefulsets/solace-web";
export const JOBS = "/apis/batch/v1/namespaces/solace-mail/jobs";
/** The frontend's runtime configuration; each released image starts with it. */
export const WEB_RUNTIME = "solace-web-runtime";
export const SOURCE = "/apis/source.toolkit.fluxcd.io/v1/namespaces/solace-gitops/gitrepositories/solace-release-requests";
export const ARTIFACT_ROOT = "gitrepository/solace-gitops/solace-release-requests/";
const ARTIFACT_PATH = new RegExp(`^${ARTIFACT_ROOT}[a-f0-9]{40}\\.tar\\.gz$`);
const MAX_ARTIFACT_SIZE = 64 * 1024;
const REVISION = /^[a-f0-9]{40}$/;
const RELEASE_TAG = /^refs\/tags\/solace-build-([a-f0-9]{40})$/;
const GITHUB = "https://api.github.com/repos/IIRoan/solace";
/** Three anonymous requests per attempt stay below the 60 an hour that GitHub allows. */
export const APPROVAL_INTERVAL = 5 * 60_000;
const DIGEST = /^sha256:[a-f0-9]{64}$/;
export const IMAGES = {
  api: ["SOLACE_API_IMAGE", "solace-api", "api"],
  notifications: ["SOLACE_NOTIFICATIONS_IMAGE", "notifications", "worker"],
} as const;
const RELEASE_IMAGES = `${GITOPS}solace-release-images`;
const MIGRATION_SUBMITTED = "solace.onl/migration-submitted";
const A = "SOLACE_STALWART_A_IMAGE";
const B = "SOLACE_STALWART_B_IMAGE";

export type Kubernetes = <T>(path: string, patch?: object) => Promise<T>;
/** Creates an object and answers the HTTP status, so 409 (exists) and 403 (not yet permitted) are not errors. */
export type Create = (path: string, body: object) => Promise<number>;
type Conditions = { type: string; status: string }[];
type Metadata = { resourceVersion: string; generation?: number; annotations?: Record<string, string> };
export type Build = {
  metadata: Metadata;
  spec: { suspend?: boolean; notify?: unknown[]; source: { git: { ref: string } } };
  status?: { observedGeneration?: number; latestRevision?: string; remoteRevision?: string; latestImage?: string; conditions?: Conditions };
};
type Container = { name: string; image: string; envFrom?: { configMapRef?: { name: string }; [source: string]: unknown }[]; [field: string]: unknown };
export type Workload = {
  metadata: Metadata;
  spec: { replicas?: number; template: { spec: { containers: Container[]; tolerations?: { effect?: string; [field: string]: unknown }[]; [field: string]: unknown } } };
  status?: {
    observedGeneration?: number; availableReplicas?: number; updatedReplicas?: number; readyReplicas?: number;
    replicas?: number; terminatingReplicas?: number; conditions?: Conditions;
  };
};
type Requests = Record<string, string>;

export function kubeRequest(
  path: string, patch?: object, signal = AbortSignal.timeout(15000), method = patch ? "PATCH" : "GET",
): Promise<IncomingMessage> {
  const credentials = "/var/run/secrets/kubernetes.io/serviceaccount";
  const ca = readFileSync(`${credentials}/ca.crt`);
  // Projected service-account tokens rotate while the release watcher is running.
  const token = readFileSync(`${credentials}/token`, "utf8").trim();
  return new Promise<IncomingMessage>((resolve, reject) => {
    const call = request(new URL(path, "https://kubernetes.default.svc"), {
      ca,
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": method === "POST" ? "application/json"
          : Array.isArray(patch) ? "application/json-patch+json" : "application/merge-patch+json",
      },
      signal,
    }, resolve);
    call.on("error", reject).end(patch ? JSON.stringify(patch) : undefined);
  });
}

export function kubeClient(): Kubernetes {
  return async <T,>(path: string, patch?: object) => {
    const response = await kubeRequest(path, patch);
    if (response.statusCode !== 200) {
      response.resume();
      throw Error(`Kubernetes request failed (${response.statusCode})`);
    }
    return await json(response) as T;
  };
}

export async function kubeCreate(path: string, body: object) {
  const response = await kubeRequest(path, body, undefined, "POST");
  response.resume();
  return response.statusCode ?? 0;
}

async function downloadArtifact(url: string) {
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    get(url, { signal: AbortSignal.timeout(10000) }, resolve).on("error", reject);
  });
  if (response.statusCode !== 200) {
    response.resume();
    throw Error(`Flux artifact request failed (${response.statusCode})`);
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of response) {
    bytes += chunk.length;
    if (bytes > MAX_ARTIFACT_SIZE) throw Error("Flux release artifact is too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function readRequests(api: Kubernetes, download: (url: string) => Promise<Buffer> = downloadArtifact): Promise<Requests> {
  const { status } = await api<{ status?: { artifact?: { path: string; size: number; digest: string } } }>(SOURCE);
  const artifact = status?.artifact;
  if (!artifact) return {};
  if (!ARTIFACT_PATH.test(artifact.path) || !Number.isSafeInteger(artifact.size) || artifact.size > MAX_ARTIFACT_SIZE) {
    throw Error("Flux returned an unexpected release artifact");
  }
  const archive = await download(`http://source-controller.solace-gitops.svc.cluster.local./${artifact.path}`);
  const digest = `sha256:${createHash("sha256").update(archive).digest("hex")}`;
  if (archive.length > MAX_ARTIFACT_SIZE || digest !== artifact.digest) {
    throw Error("Flux release artifact failed its integrity check");
  }
  const options = { input: archive, maxBuffer: 4096, timeout: 5000 };
  const listing = execFileSync("tar", ["-tvzf", "-", "--", "requests.json"], options).toString();
  if (!/^-[^\n]*\n$/.test(listing)) throw Error("Flux release request is not a single regular file");
  const body = execFileSync("tar", ["-xOzf", "-", "--", "requests.json"], options);
  const { data } = JSON.parse(body.toString()) as { data: Requests };
  if (!data || typeof data !== "object" || Array.isArray(data) || Object.values(data).some((value) => typeof value !== "string")) {
    throw Error("Flux release request is not a revision map");
  }
  return data;
}

function deployedImage(workload: Workload, container: string) {
  const image = workload.spec.template.spec.containers.find(({ name }) => name === container)?.image;
  if (!image) throw Error(`Release workload has no ${container} image`);
  return image;
}

function ready(workload: Workload, container: string, image: string) {
  const status = workload.status ?? {};
  const replicas = workload.spec.replicas ?? 0;
  return deployedImage(workload, container) === image &&
    status.observedGeneration === workload.metadata.generation && replicas > 0 &&
    status.availableReplicas === replicas && status.updatedReplicas === replicas &&
    status.conditions?.some(({ type, status }) => type === "Available" && status === "True");
}

function imageRepository(reference: string) {
  const colon = reference.lastIndexOf(":");
  return colon > reference.lastIndexOf("/") ? reference.slice(0, colon) : reference;
}

async function askGitHub(path: string): Promise<unknown> {
  const response = await fetch(`${GITHUB}${path}`, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "solace-release-controller" },
    redirect: "error", signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw Error(`GitHub answered ${response.status}`);
  return await response.json();
}

/** Lets a Stalwart revision through when it was the tip of `master` and is newer than the current one. */
export function releaseApproval(ask = askGitHub, now = Date.now) {
  let last: { revision: string; at: number } | undefined;
  return async (revision: string, current?: string) => {
    if (last?.revision === revision && now() - last.at < APPROVAL_INTERVAL) throw Error("Release approval waits for its next attempt");
    last = { revision, at: now() };
    try {
      const tag = await ask(`/git/ref/tags/solace-build-${revision}`) as { object: { sha: string } };
      if (tag.object.sha !== revision) throw Error("its tag points elsewhere");
      // The current revision may be older than the pushes that GitHub lists.
      if (current !== revision) {
        // A commit inside a merged branch is on `master` too, but only its tips passed the review.
        const pushes = await ask("/activity?ref=refs/heads/master&per_page=100") as { ref: string; after: string }[];
        if (!pushes.some(({ ref, after }) => ref === "refs/heads/master" && after === revision)) throw Error("not a recent tip of master");
      }
      if (current && current !== revision) {
        // The second page has the verdict without the list of changed files.
        const { status } = await ask(`/compare/${current}...${revision}?per_page=1&page=2`) as { status: string };
        if (status !== "ahead") throw Error("older than the current revision");
      }
      last = undefined;
    } catch (error) {
      console.error(`Stalwart ${revision.slice(0, 12)} is not released: ${error instanceof Error ? error.message : error}`);
      throw error;
    }
  };
}
const approveRelease = releaseApproval();

async function candidate(api: Kubernetes, approve: typeof approveRelease, revision?: string) {
  if (!revision) return;
  if (!REVISION.test(revision)) throw Error("Release request has an invalid Git revision");
  const path = `${BUILDS}stalwart`;
  const build = await api<Build>(path);
  const ref = `refs/tags/solace-build-${revision}`;
  if (build.spec.suspend || build.spec.source.git.ref !== ref) {
    await approve(revision, RELEASE_TAG.exec(build.spec.source.git.ref)?.[1] ?? build.status?.latestRevision);
    await api(path, {
      metadata: { resourceVersion: build.metadata.resourceVersion },
      spec: { suspend: false, source: { git: { ref } } },
    });
    console.info(`Requested stalwart at ${revision.slice(0, 12)}`);
    return;
  }
  const status = build.status ?? {};
  if (status.observedGeneration !== build.metadata.generation || status.latestRevision !== revision ||
      !status.conditions?.some(({ type, status }) => type === "Ready" && status === "True")) return;
  const [refWithTag, digest, extra] = (status.latestImage ?? "").split("@");
  const repository = imageRepository(refWithTag);
  if (extra !== undefined || !DIGEST.test(digest) || repository !== "zot.zot.svc:5000/solace-mail/stalwart") {
    throw Error("Builder returned an unexpected image reference");
  }
  return `${repository}@${digest}`;
}

function nativeImage(build: Build, component: string, revision: string) {
  const status = build.status ?? {};
  if (build.spec.suspend || build.spec.source.git.ref !== "refs/heads/master" ||
      status.observedGeneration !== build.metadata.generation || status.remoteRevision !== revision ||
      status.latestRevision !== revision || !status.conditions?.some(({ type, status }) => type === "Ready" && status === "True")) return;
  const image = status.latestImage ?? "";
  const repository = `zot.zot.svc:5000/solace-mail/${component}`;
  if (!image.startsWith(repository) || !/^(?::[\w.-]+)?@sha256:[a-f0-9]{64}$/.test(image.slice(repository.length))) {
    throw Error("Builder returned an unexpected native image reference");
  }
  return image;
}

function imageReferences(image: string) {
  const [tag, digest] = image.split("@");
  return [image, tag, `${imageRepository(tag)}@${digest}`];
}

export async function promoteFrontend(api: Kubernetes) {
  const build = await api<Build>(`${BUILDS}frontend`);
  const revision = build.status?.remoteRevision ?? "";
  if (!REVISION.test(revision)) return;
  const image = nativeImage(build, "frontend", revision);
  if (!image) return;
  const frontend = await api<Workload>(FRONTEND);
  const index = frontend.spec.template.spec.containers.findIndex(({ name }) => name === "frontend");
  const envFrom = frontend.spec.template.spec.containers[index]?.envFrom ?? [];
  // A frontend an older controller released without its runtime config is released again.
  if (envFrom.some(({ configMapRef }) => configMapRef?.name === WEB_RUNTIME) &&
      imageReferences(image).includes(deployedImage(frontend, "frontend"))) return;
  const annotations = frontend.metadata.annotations ?? {};
  if (build.spec.notify?.length || annotations["keel.sh/policy"]) {
    throw Error("Frontend deployment must be delegated to the release controller");
  }
  const release: Record<string, string> = { revision, frontend: image };
  for (const [component, [, deployment, container]] of Object.entries(IMAGES)) {
    const backendImage = nativeImage(await api<Build>(`${BUILDS}${component}`), component, revision);
    const backend = await api<Workload>(`${DEPLOYMENTS}${deployment}`);
    const status = backend.status ?? {};
    const deployed = deployedImage(backend, container);
    if (!backendImage || !imageReferences(backendImage).includes(deployed) || !ready(backend, container, deployed) ||
        status.replicas !== backend.spec.replicas || status.readyReplicas !== backend.spec.replicas ||
        (status.terminatingReplicas ?? 0) > 0) {
      console.info(`Frontend ${revision.slice(0, 12)} waits for ${component} rollout`);
      return;
    }
    release[component] = deployed;
  }
  const others = envFrom.filter(({ configMapRef }) => configMapRef?.name !== WEB_RUNTIME);
  await api(FRONTEND, [
    { op: "test", path: "/metadata/resourceVersion", value: frontend.metadata.resourceVersion },
    { op: "replace", path: `/spec/template/spec/containers/${index}/image`, value: image },
    { op: "add", path: `/spec/template/spec/containers/${index}/envFrom`, value: [...others, { configMapRef: { name: WEB_RUNTIME } }] },
    { op: "add", path: "/metadata/annotations", value: { ...annotations, "solace.onl/release": JSON.stringify(release) } },
  ]);
  console.info(`Released frontend ${revision.slice(0, 12)} after both backend rollouts`);
}

/** The release step: one Job per API revision runs `solace-server migrate` in the API's own environment; `serve` replicas wait for it. */
export async function releaseMigrations(api: Kubernetes, create: Create = kubeCreate) {
  const build = await api<Build>(`${BUILDS}api`);
  const revision = build.status?.remoteRevision ?? "";
  if (!REVISION.test(revision)) return;
  const image = nativeImage(build, "api", revision);
  if (!image) return;
  // A finished Job expires before the next build, so its name alone cannot deduplicate later watch events.
  const { metadata } = await api<{ metadata: Metadata }>(RELEASE_IMAGES);
  if (metadata.annotations?.[MIGRATION_SUBMITTED] === revision) return;
  const { spec: { template } } = await api<Workload>(`${DEPLOYMENTS}solace-api`);
  const server = template.spec.containers.find(({ name }) => name === "api");
  if (!server) throw Error("Release workload has no api container");
  // The API stays on a node that loses contact; a Job must be replaced on another one.
  const tolerations = template.spec.tolerations?.filter(({ effect }) => effect !== "NoExecute");
  const { env, envFrom, volumeMounts, resources, securityContext } = server;
  const labels = { "app.kubernetes.io/name": "solace-migrate", "app.kubernetes.io/part-of": "solace" };
  const status = await create(JOBS, {
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: { name: `solace-migrate-${revision.slice(0, 12)}`, namespace: "solace-mail", labels },
    spec: {
      // Kubernetes' doubling retry delays spread ten attempts over about 35 minutes, enough to outlast a database failover.
      backoffLimit: 10,
      // Past those attempts, so a Job that can neither finish nor fail is given up and the release can be tried again.
      activeDeadlineSeconds: 3600,
      ttlSecondsAfterFinished: 300,
      template: {
        metadata: { labels },
        spec: {
          // The API's replica anti-affinity would keep the Job off every node already serving.
          ...template.spec, tolerations, affinity: undefined, initContainers: undefined, restartPolicy: "Never",
          containers: [{ name: "migrate", image, args: ["migrate"], env, envFrom, volumeMounts, resources, securityContext }],
        },
      },
    },
  });
  if (status !== 201 && status !== 409) throw Error(`Migration Job request failed (${status})`);
  await api(RELEASE_IMAGES, {
    metadata: { resourceVersion: metadata.resourceVersion, annotations: { [MIGRATION_SUBMITTED]: revision } },
  });
  if (status === 201) console.info(`Started migrations for ${revision.slice(0, 12)}`);
}

export async function promote(api: Kubernetes, getRequests = readRequests, approve = approveRelease) {
  const requests = await getRequests(api);
  const current = await api<{ metadata: Metadata; data?: Record<string, string> }>(RELEASE_IMAGES);
  const pins = current.data ?? {};
  const write = (data: Record<string, string>) => api(RELEASE_IMAGES, {
    metadata: { resourceVersion: current.metadata.resourceVersion }, data,
  });
  if (!Object.keys(pins).length) {
    const images: Record<string, string> = {};
    for (const [key, deployment, container] of [...Object.values(IMAGES), [A, "stalwart-a", "stalwart"], [B, "stalwart-b", "stalwart"]]) {
      images[key] = deployedImage(await api<Workload>(`${DEPLOYMENTS}${deployment}`), container);
      if (!DIGEST.test(images[key].split("@")[1])) throw Error("Cannot seed releases from an unpinned workload");
    }
    await write(images);
    console.info("Recorded the currently deployed immutable images.");
    return;
  }
  const a = pins[A];
  const b = pins[B];
  const update = async (data: Record<string, string>) => {
    await write(data);
    console.info("Updated release inputs:", Object.keys(data).join(", "));
  };
  const aReady = ready(await api<Workload>(`${DEPLOYMENTS}stalwart-a`), "stalwart", a);
  const bReady = ready(await api<Workload>(`${DEPLOYMENTS}stalwart-b`), "stalwart", b);
  // B catches up before the next request, which may be refused.
  if (a !== b && aReady && bReady) return await update({ [B]: a });
  const image = await candidate(api, approve, requests.stalwart);
  if (image && image !== a && bReady && (aReady || a !== b)) await update({ [A]: image });
}

if ((import.meta as ImportMeta & { main: boolean }).main) {
  const api = kubeClient();
  await releaseMigrations(api);
  await promoteFrontend(api);
  await promote(api);
}
