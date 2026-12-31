import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Readable } from "node:stream";
import type { IncomingMessage } from "node:http";
import { affected, stalwartFiles } from "./solace-release-request.mts";
import {
  APPROVAL_INTERVAL, ARTIFACT_ROOT, BUILDS, DEPLOYMENTS, FRONTEND, GITOPS, IMAGES, JOBS, SOURCE, promote, promoteFrontend,
  readRequests, releaseApproval, releaseMigrations, type Build, type Kubernetes, type Workload,
} from "../.zeabur/solace-mail/releases/promote.mts";
import { reconcileQueue, releaseState, watchEvents, watchResource } from "../.zeabur/solace-mail/releases/watch.mts";

const revision = "a".repeat(40);
const A = "SOLACE_STALWART_A_IMAGE";
const B = "SOLACE_STALWART_B_IMAGE";
const pinsPath = `${GITOPS}solace-release-images`;
const pins = { SOLACE_API_IMAGE: "api-old", SOLACE_NOTIFICATIONS_IMAGE: "worker-old", [A]: "mail-old", [B]: "mail-old" };
const image = (component: string, char = "1") => `zot.zot.svc:5000/solace-mail/${component}@sha256:${char.repeat(64)}`;

function build(component: string) {
  return {
    metadata: { resourceVersion: "7", generation: 2 },
    spec: { suspend: false as boolean, source: { git: { ref: `refs/tags/solace-build-${revision}` } } },
    status: {
      observedGeneration: 2, latestRevision: revision, remoteRevision: revision,
      latestImage: image(component), conditions: [{ type: "Ready", status: "True" }],
    },
  } satisfies Build;
}

function workload(pin: string, healthy = true, name = "stalwart") {
  return {
    metadata: { generation: 1, resourceVersion: "17", annotations: {} as Record<string, string> },
    spec: { replicas: 1, template: { spec: { containers: [{ name, image: pin }] } } },
    status: {
      observedGeneration: 1, availableReplicas: Number(healthy), updatedReplicas: 1, replicas: 1,
      readyReplicas: Number(healthy), terminatingReplicas: 0,
      conditions: [{ type: "Available", status: healthy ? "True" : "False" }],
    },
  } satisfies Workload;
}

function fixture(resources: Record<string, unknown>) {
  const writes: [string, object][] = [];
  const api: Kubernetes = async <T,>(path: string, patch?: object) => {
    assert.ok(path in resources, path);
    if (patch) writes.push([path, patch]);
    return resources[path] as T;
  };
  return { api, writes };
}

test("verify the Flux artifact digest before extracting its release request", async () => {
  const directory = mkdtempSync(join(tmpdir(), "solace-release-test-"));
  let archive: Buffer;
  try {
    writeFileSync(join(directory, "requests.json"), JSON.stringify({ data: { notifications: revision } }));
    archive = execFileSync("tar", ["-czf", "-", "-C", directory, "requests.json"]);
  } finally {
    rmSync(directory, { recursive: true });
  }
  const artifact = {
    path: `${ARTIFACT_ROOT}${revision}.tar.gz`, size: archive.length,
    digest: `sha256:${createHash("sha256").update(archive).digest("hex")}`,
  };
  const { api } = fixture({ [SOURCE]: { status: { artifact } } });
  const download = async (url: string) => {
    assert.equal(url, `http://source-controller.solace-gitops.svc.cluster.local./${artifact.path}`);
    return archive;
  };
  assert.deepEqual(await readRequests(api, download), { notifications: revision });
  artifact.digest = `sha256:${"0".repeat(64)}`;
  await assert.rejects(readRequests(api, download), /integrity check/);
});

test("the planner replaces the complete request atomically and leaves it untouched on retry", () => {
  const cwd = mkdtempSync(join(tmpdir(), "solace-release-planner-"));
  const path = join(cwd, "requests.json");
  const snapshot = () => {
    const file = openSync(path, "r");
    try {
      return { contents: readFileSync(file, "utf8"), inode: fstatSync(file).ino };
    } finally {
      closeSync(file);
    }
  };
  const git = (...args: string[]) => execFileSync("git", [
    "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", ...args,
  ], { cwd, encoding: "utf8" }).trim();
  const plan = (before: string, head: string) => execFileSync(process.execPath, [
    "--no-env-file", join(import.meta.dir, "solace-release-request.mts"), before, head, path,
  ], { cwd, stdio: "pipe" });
  try {
    git("init", "-q");
    git("commit", "--no-gpg-sign", "--allow-empty", "-qm", "initial");
    const before = git("rev-parse", "HEAD");
    plan(before, before);
    const initial = snapshot();
    assert.deepEqual(JSON.parse(initial.contents).data, { sourceRevision: before });
    mkdirSync(join(cwd, "apps/stalwart"), { recursive: true });
    writeFileSync(join(cwd, "apps/stalwart/Dockerfile"), "FROM scratch\n");
    git("add", "apps/stalwart/Dockerfile");
    git("commit", "--no-gpg-sign", "-qm", "mail image");
    const head = git("rev-parse", "HEAD");
    plan(before, head);
    const updated = snapshot();
    assert.notEqual(updated.inode, initial.inode);
    assert.deepEqual(JSON.parse(updated.contents).data, { sourceRevision: head, stalwart: head });
    plan(before, head);
    assert.deepEqual(snapshot(), updated);
    writeFileSync(path, "invalid");
    assert.throws(() => plan(before, head));
    assert.equal(snapshot().contents, "invalid");
  } finally {
    rmSync(cwd, { recursive: true });
  }
});

test("the Stalwart installer and test image target the same upstream release", () => {
  const read = (path: string) => readFileSync(new URL(`../apps/stalwart/${path}`, import.meta.url), "utf8");
  const reference = /^FROM (stalwartlabs\/stalwart:v(\d+\.\d+\.\d+)@sha256:[a-f0-9]{64}) AS installer$/m.exec(read("Dockerfile"));
  assert.ok(reference, "pin the official Stalwart installer by version and digest");
  assert.ok(read("test-env/Dockerfile").split("\n").includes(`FROM ghcr.io/${reference[1]}`));
  assert.ok(read("scripts/install-stalwart.sh").includes(`/stalwart-v${reference[2]}-solace.`));
});

test("only changes in production build inputs request images", () => {
  for (const path of stalwartFiles) assert.ok(existsSync(new URL(`../apps/stalwart/${path}`, import.meta.url)), path);
  for (const [paths, expected] of [
    [["apps/backend/src/main.rs"], []],
    [["apps/backend/Dockerfile"], []],
    [["apps/notifications/src/event_reminder.html"], []],
    [["apps/backend/src/integrations/stalwart/mailer.rs"], []],
    [["Cargo.lock"], []],
    [["apps/stalwart/scripts/install-stalwart.sh"], ["stalwart"]],
    [["apps/stalwart/.dockerignore"], ["stalwart"]],
    [["apps/stalwart/Dockerfile.binary", "apps/stalwart/scripts/build-stalwart.sh", "apps/stalwart/stalwart-subject-search.patch", "apps/stalwart/stalwart-local-dmarc.patch"], []],
    [["apps/stalwart/scripts/healthcheck.rs"], ["stalwart"]],
    [["apps/stalwart/test-env/Dockerfile.gateway", "apps/stalwart/tests/healthcheck.test.mts", "apps/stalwart/backend-gate.cfg", "apps/stalwart/admin-gate.lua"], []],
    [[".zeabur/solace-mail/data.yaml", "apps/stalwart/README.md", "apps/web/app/page.tsx"], []],
    [[".zeabur/solace-mail/stalwart-config/plan.ndjson", "apps/stalwart/stalwart/provisioner-role.ndjson"], []],
    [["apps/backend/Dockerfile", "apps/stalwart/scripts/healthcheck.rs"], ["stalwart"]],
  ]) {
    assert.deepEqual(affected(paths), new Set(expected), paths.join(", "));
  }
});

async function reconcile(requests: Record<string, string>, options: {
  pins?: typeof pins; build?: Build; aHealthy?: boolean; bHealthy?: boolean; approve?: ReturnType<typeof releaseApproval>;
} = {}) {
  const current = options.pins ?? pins;
  const { api, writes } = fixture({
    [pinsPath]: { metadata: { resourceVersion: "4" }, data: current },
    [`${DEPLOYMENTS}stalwart-a`]: workload(current[A], options.aHealthy),
    [`${DEPLOYMENTS}stalwart-b`]: workload(current[B], options.bHealthy),
    ...options.build && { [`${BUILDS}stalwart`]: options.build },
  });
  await promote(api, async () => requests, options.approve ?? (async () => assert.fail("asked for approval")));
  return writes;
}

test("the controller leaves native backend builds to Zeabur and refuses stale mail build status", async () => {
  assert.deepEqual(await reconcile({ api: revision, notifications: revision }), []);
  assert.deepEqual(await reconcile({}), []);
  for (const patch of [{ latestRevision: "b".repeat(40) }, { observedGeneration: 1 }]) {
    const current = build("stalwart");
    Object.assign(current.status, patch);
    assert.deepEqual(await reconcile({ stalwart: revision }, { build: current }), []);
  }
});

test("request the exact Stalwart source tag", async () => {
  const current = build("stalwart");
  current.spec.suspend = true;
  assert.deepEqual(await reconcile({ stalwart: revision }, { build: current, approve: async () => {} }), [[`${BUILDS}stalwart`, {
    metadata: { resourceVersion: "7" },
    spec: { suspend: false, source: { git: { ref: `refs/tags/solace-build-${revision}` } } },
  }]]);
});

const older = "b".repeat(40);

function github(answers: { tag?: string; tips?: string[]; status?: string } = {}) {
  const asked: string[] = [];
  const ask = async (path: string) => {
    asked.push(path);
    if (path === `/git/ref/tags/solace-build-${revision}`) return { object: { sha: answers.tag ?? revision } };
    if (path === "/activity?ref=refs/heads/master&per_page=100") {
      return (answers.tips ?? [older, revision]).map((after) => ({ ref: "refs/heads/master", after }));
    }
    if (path === `/compare/${older}...${revision}?per_page=1&page=2`) return { status: answers.status ?? "ahead" };
    throw Error("GitHub answered 404");
  };
  return { ask, asked };
}

test("release Stalwart only from a tip of master that is newer than the current one", async () => {
  const tag = (sha: string) => `refs/tags/solace-build-${sha}`;
  for (const [ref, built, answers, refusal] of [
    [tag(older), older, {}],
    [tag(older), revision, {}],
    ["master", older, {}],
    ["master", undefined, {}],
    ["master", revision, { tips: [older] }],
    [tag(revision), older, { tips: [older] }],
    [tag(older), older, { tag: older }, /tag points elsewhere/],
    ["master", revision, { tag: older }, /tag points elsewhere/],
    [tag(older), older, { tips: [older] }, /not a recent tip of master/],
    [tag(older), revision, { tips: [older] }, /not a recent tip of master/],
    ["master", undefined, { tips: [older] }, /not a recent tip of master/],
    [tag(older), revision, { status: "behind" }, /older than the current revision/],
    ["master", older, { status: "diverged" }, /older than the current revision/],
    [tag("c".repeat(40)), older, {}, /GitHub answered 404/],
  ] as const) {
    const current = build("stalwart");
    const waiting = {
      ...current, spec: { suspend: true, source: { git: { ref } } }, status: { ...current.status, latestRevision: built },
    } as Build;
    const approve = releaseApproval(github(answers as Parameters<typeof github>[0]).ask);
    const release = reconcile({ stalwart: revision }, { build: waiting, approve });
    if (refusal) await assert.rejects(release, refusal);
    else assert.deepEqual((await release).map(([path]) => path), [`${BUILDS}stalwart`]);
  }
});

test("ask GitHub about a refused revision only once per approval interval", async () => {
  let time = 0;
  const answers = { tips: [older] };
  const { ask, asked } = github(answers);
  const approve = releaseApproval(ask, () => time);
  await assert.rejects(approve(revision), /not a recent tip/);
  await assert.rejects(approve(older), /404/);
  await assert.rejects(approve(revision), /not a recent tip/);
  const count = asked.length;
  time = APPROVAL_INTERVAL - 1;
  await assert.rejects(approve(revision), /next attempt/);
  assert.equal(asked.length, count);
  time = APPROVAL_INTERVAL;
  answers.tips = [revision];
  await approve(revision);
  await approve(revision);
});

test("finish a rollout on both replicas while the next request is refused", async () => {
  const waiting = build("stalwart");
  waiting.spec.suspend = true;
  const approve = async () => { throw Error("refused"); };
  const updated = image("stalwart");
  const requests = { stalwart: revision };
  assert.deepEqual(await reconcile(requests, { build: waiting, approve, pins: { ...pins, [A]: updated } }),
    [[pinsPath, { metadata: { resourceVersion: "4" }, data: { [B]: updated } }]]);
  await assert.rejects(reconcile(requests, { build: waiting, approve }), /refused/);
});

test("advance Stalwart replica A first and wait for its readiness before B", async () => {
  const updated = image("stalwart");
  for (const [overrides, expected] of [
    [{}, { [A]: updated }],
    [{ pins: { ...pins, [A]: updated }, aHealthy: false }, undefined],
    [{ pins: { ...pins, [A]: updated } }, { [B]: updated }],
    [{ bHealthy: false }, undefined],
    [{ pins: { ...pins, [A]: image("stalwart", "2") }, aHealthy: false }, { [A]: updated }],
  ] as const) {
    const writes = await reconcile({ stalwart: revision }, { build: build("stalwart"), ...overrides });
    assert.deepEqual(writes, expected ? [[pinsPath, { metadata: { resourceVersion: "4" }, data: expected }]] : []);
  }
});

function frontendFixture(annotations: Record<string, string> = {}) {
  const builds = Object.fromEntries(["api", "notifications", "frontend"].map((component) => {
    const current = build(component);
    current.spec.source.git.ref = "refs/heads/master";
    current.status.latestImage = image(component).replace("@", ":master-123-aaaaaaa@");
    return [component, current] as const;
  }));
  const backends = Object.fromEntries(Object.entries(IMAGES).map(([component, [, deployment, container]]) =>
    [deployment, workload(builds[component].status.latestImage.split("@")[0], true, container)] as const));
  const frontend = workload(image("frontend", "0"), true, "frontend");
  frontend.metadata.annotations["kustomize.toolkit.fluxcd.io/ssa"] = "Ignore";
  return {
    builds, backends, frontend,
    ...fixture({
      ...Object.fromEntries(Object.entries(builds).map(([name, current]) => [`${BUILDS}${name}`, current])),
      ...Object.fromEntries(Object.entries(backends).map(([name, current]) => [`${DEPLOYMENTS}${name}`, current])),
      [FRONTEND]: frontend,
      [pinsPath]: { metadata: { resourceVersion: "4", annotations }, data: pins },
    }),
  };
}

const MAIL_ONLY = { effect: "NoSchedule", key: "roan.dev/mail-only", operator: "Equal", value: "true" };

function migrationFixture(status = 201) {
  const annotations: Record<string, string> = {};
  const { api, builds, backends, writes } = frontendFixture(annotations);
  const server: Workload = backends["solace-api"];
  const env = [{ name: "DATABASE_URL", valueFrom: { secretKeyRef: { name: "app-postgres-url", key: "DATABASE_URL" } } }];
  const envFrom = [{ secretRef: { name: "api-runtime" } }];
  server.spec.template.spec = {
    containers: [{ name: "edge", image: "haproxy" }, { ...server.spec.template.spec.containers[0], env, envFrom, readinessProbe: {} }],
    affinity: { podAntiAffinity: {} }, nodeSelector: { "roan.dev/solace": "true" }, restartPolicy: "Always",
    tolerations: [MAIL_ONLY, { effect: "NoExecute", key: "node.kubernetes.io/unreachable", operator: "Exists" }],
  };
  const created: [string, { metadata: { name: string }; spec: { ttlSecondsAfterFinished: number; activeDeadlineSeconds: number; backoffLimit: number; template: { spec: Record<string, unknown> } } }][] = [];
  const create = async (path: string, body: object) => {
    created.push([path, body as (typeof created)[number][1]]);
    return status;
  };
  return { api, builds, created, create, env, envFrom, writes, annotations };
}

test("run each API revision's migrations as a Job in the API's environment", async () => {
  const { api, builds, created, create, env, envFrom } = migrationFixture();
  await releaseMigrations(api, create);
  assert.equal(created.length, 1);
  const [path, job] = created[0];
  assert.equal(path, JOBS);
  assert.equal(job.metadata.name, `solace-migrate-${revision.slice(0, 12)}`);
  assert.equal(job.spec.ttlSecondsAfterFinished, 300);
  assert.equal(job.spec.backoffLimit, 10);
  assert.equal(job.spec.activeDeadlineSeconds, 3600);
  const pod = JSON.parse(JSON.stringify(job.spec.template.spec));
  assert.deepEqual(pod, {
    nodeSelector: { "roan.dev/solace": "true" }, restartPolicy: "Never", tolerations: [MAIL_ONLY],
    containers: [{ name: "migrate", image: builds.api.status.latestImage, args: ["migrate"], env, envFrom }],
  });
});

test("remember a submitted migration after Job cleanup and still submit the next release", async () => {
  for (const status of [201, 409]) {
    const { api, builds, created, create, writes, annotations } = migrationFixture(status);
    await releaseMigrations(api, create);
    const marker = { "solace.onl/migration-submitted": revision };
    assert.deepEqual(writes, [[pinsPath, { metadata: { resourceVersion: "4", annotations: marker } }]]);
    Object.assign(annotations, marker);
    await releaseMigrations(api, create);
    assert.equal(created.length, 1);
    const next = "b".repeat(40);
    Object.assign(builds.api.status, { latestRevision: next, remoteRevision: next, latestImage: image("api", "2") });
    await releaseMigrations(api, create);
    assert.equal(created[1][1].metadata.name, "solace-migrate-bbbbbbbbbbbb");
  }
});

test("start no migrations for an unfinished build and report a refused Job", async () => {
  for (const patch of [{ latestRevision: "b".repeat(40) }, { conditions: [] }]) {
    const { api, builds, created, create } = migrationFixture();
    Object.assign(builds.api.status, patch);
    await releaseMigrations(api, create);
    assert.deepEqual(created, []);
  }
  for (const status of [403, 500]) {
    const { api, create, writes } = migrationFixture(status);
    await assert.rejects(releaseMigrations(api, create), /Migration Job request failed/);
    assert.deepEqual(writes, []);
  }
});

test("promote the frontend and record the approved images together", async () => {
  const { api, writes, builds, backends } = frontendFixture();
  const frontend = builds.frontend.status.latestImage;
  const approved = {
    revision, frontend,
    api: backends["solace-api"].spec.template.spec.containers[0].image,
    notifications: backends.notifications.spec.template.spec.containers[0].image,
  };
  await promoteFrontend(api);
  assert.deepEqual(writes, [[FRONTEND, [
    { op: "test", path: "/metadata/resourceVersion", value: "17" },
    { op: "replace", path: "/spec/template/spec/containers/0/image", value: frontend },
    { op: "add", path: "/spec/template/spec/containers/0/envFrom", value: [{ configMapRef: { name: "solace-web-runtime" } }] },
    { op: "add", path: "/metadata/annotations", value: {
      "kustomize.toolkit.fluxcd.io/ssa": "Ignore", "solace.onl/release": JSON.stringify(approved),
    } },
  ]]]);
});

test("do not release the frontend for old, failed, suspended or retargeted builds", async () => {
  for (const component of ["api", "notifications", "frontend"]) {
    for (const patch of [
      { latestRevision: "b".repeat(40) }, { remoteRevision: "b".repeat(40) }, { observedGeneration: 1 }, { conditions: [] },
    ]) {
      const { api, builds, writes } = frontendFixture();
      Object.assign(builds[component].status, patch);
      await promoteFrontend(api);
      assert.deepEqual(writes, []);
    }
    const { api, builds, writes } = frontendFixture();
    builds[component].spec.suspend = true;
    await promoteFrontend(api);
    assert.deepEqual(writes, []);
    builds[component].spec.suspend = false;
    builds[component].spec.source.git.ref = "refs/heads/other";
    await promoteFrontend(api);
    assert.deepEqual(writes, []);
  }
});

test("wait for the ready API and notification replicas on the same revision", async () => {
  for (const deployment of ["solace-api", "notifications"]) {
    for (const patch of [
      { observedGeneration: 0 }, { availableReplicas: 0 }, { updatedReplicas: 0 }, { readyReplicas: 0 },
      { replicas: 2 }, { terminatingReplicas: 1 }, { conditions: [] },
    ]) {
      const { api, backends, writes } = frontendFixture();
      Object.assign(backends[deployment].status, patch);
      await promoteFrontend(api);
      assert.deepEqual(writes, []);
    }
    const { api, backends, writes } = frontendFixture();
    backends[deployment].spec.template.spec.containers[0].image = image("api", "0");
    await promoteFrontend(api);
    assert.deepEqual(writes, []);
  }
});

test("preserve the current frontend and reject other sources and deployers", async () => {
  const { api, builds, frontend, writes } = frontendFixture();
  const released: Workload = frontend;
  released.spec.template.spec.containers[0].image = image("frontend");
  released.spec.template.spec.containers[0].envFrom = [{ configMapRef: { name: "solace-web-runtime" } }];
  await promoteFrontend(api);
  assert.deepEqual(writes, []);
  // An older controller released this image without its runtime config.
  delete released.spec.template.spec.containers[0].envFrom;
  await promoteFrontend(api);
  assert.equal(writes.length, 1);
  writes.length = 0;
  builds.frontend.status.latestImage = image("api");
  await assert.rejects(promoteFrontend(api), /unexpected native image/);
  builds.frontend.status.latestImage = image("frontend", "2");
  frontend.metadata.annotations["keel.sh/policy"] = "force";
  await assert.rejects(promoteFrontend(api), /delegated/);
  assert.deepEqual(writes, []);
});

test("serialize release checks and keep changes received during an active check", async () => {
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  let calls = 0;
  let active = 0;
  let maximum = 0;
  const reconcile = reconcileQueue(async () => {
    calls++;
    maximum = Math.max(maximum, ++active);
    if (calls === 1) await held;
    active--;
  });
  const first = reconcile();
  const second = reconcile();
  const third = reconcile();
  release();
  await Promise.all([first, second, third]);
  assert.equal(calls, 2);
  assert.equal(maximum, 1);
  await reconcile();
  assert.equal(calls, 3);
});

test("ignore polling bookkeeping while observing image and readiness changes", () => {
  const current = build("frontend");
  const initial = releaseState(current);
  current.metadata.resourceVersion = "999";
  Object.assign(current.status, { lastResolvedAt: "2026-01-02T00:00:00Z" });
  Object.assign(current.status.conditions[0], { lastTransitionTime: "2026-01-02T00:00:00Z" });
  assert.equal(releaseState(current), initial);
  current.status.latestImage = image("frontend", "2");
  assert.notEqual(releaseState(current), initial);
  const deployment = workload(image("api"));
  const before = releaseState(deployment);
  deployment.status.availableReplicas = 0;
  assert.notEqual(releaseState(deployment), before);
});

function watchResponse(chunks: Iterable<string> | AsyncIterable<string>, statusCode = 200) {
  return Object.assign(Readable.from(chunks), { statusCode }) as IncomingMessage;
}

test("read split watch events and reject incomplete or oversized messages", async () => {
  const event = { type: "BOOKMARK", object: { metadata: { resourceVersion: "23" } } };
  const line = JSON.stringify(event);
  const found = [];
  for await (const parsed of watchEvents(watchResponse([line.slice(0, 7), line.slice(7), "\n"]))) found.push(parsed);
  assert.deepEqual(found, [event]);
  for (const text of [line, "x".repeat(1024 * 1024 + 1)]) {
    await assert.rejects(async () => { for await (const _event of watchEvents(watchResponse([text]))) { /* consume */ } });
  }
});

function watchLine(type: string, object: object) {
  return JSON.stringify({ type, object }) + "\n";
}

function snapshotEnd(resourceVersion = "23") {
  return watchLine("BOOKMARK", { metadata: { resourceVersion, annotations: { "k8s.io/initial-events-end": "true" } } });
}

test("reconnect with current snapshots and ignore unchanged resources", { timeout: 5000 }, async (t) => {
  const stop = new AbortController();
  const current = build("frontend");
  const queries: URLSearchParams[] = [];
  let changes = 0;
  await watchResource(`${BUILDS}frontend`, async (path) => {
    queries.push(new URL(path, "https://kubernetes.invalid").searchParams);
    return watchResponse((async function* () {
      yield watchLine("ADDED", current);
      yield snapshotEnd(queries.length === 1 ? "23" : "42");
      if (queries.length > 1) stop.abort();
    })());
  }, () => { changes++; }, () => {}, AbortSignal.any([stop.signal, t.signal]));
  assert.deepEqual(queries.map((query) => query.get("resourceVersion")), [null, null]);
  for (const query of queries) {
    assert.equal(query.get("fieldSelector"), "metadata.name=frontend");
    assert.equal(query.get("allowWatchBookmarks"), "true");
    assert.equal(query.get("sendInitialEvents"), "true");
    assert.equal(query.get("resourceVersionMatch"), "NotOlderThan");
  }
  assert.equal(changes, 1);
});

test("start a watch when an unchanged object's version has expired from history", async () => {
  const stop = new AbortController();
  const current = build("frontend");
  let changes = 0;
  let initialStateDelivered = false;
  let synced = false;
  let readyBeforeSnapshotEnd = true;
  let readyAfterSnapshotEnd = false;
  await watchResource(`${BUILDS}frontend`, async (path) => {
    const query = new URL(path, "https://kubernetes.invalid").searchParams;
    if (query.get("sendInitialEvents") !== "true" || query.get("resourceVersionMatch") !== "NotOlderThan") {
      return watchResponse([watchLine("ERROR", { code: 410 })]);
    }
    return watchResponse((async function* () {
      yield watchLine("ADDED", current);
      await new Promise((resolve) => setImmediate(resolve));
      readyBeforeSnapshotEnd = synced;
      initialStateDelivered = true;
      yield snapshotEnd("100");
      await new Promise((resolve) => setImmediate(resolve));
      readyAfterSnapshotEnd = synced;
      stop.abort();
    })());
  }, () => { changes++; }, (ready) => { synced = ready; }, AbortSignal.any([stop.signal, AbortSignal.timeout(1500)]));
  assert.equal(initialStateDelivered, true);
  assert.equal(readyBeforeSnapshotEnd, false);
  assert.equal(readyAfterSnapshotEnd, true);
  assert.equal(changes, 1);
});

test("recover an in-stream 410 without trusting the failed snapshot", { timeout: 10000 }, async (t) => {
  const stop = new AbortController();
  const current = build("frontend");
  const queries: URLSearchParams[] = [];
  const connections: boolean[] = [];
  let changes = 0;
  await watchResource(`${BUILDS}frontend`, async (path) => {
    queries.push(new URL(path, "https://kubernetes.invalid").searchParams);
    if (queries.length === 1) return watchResponse([watchLine("ERROR", { code: 410 })]);
    return watchResponse((async function* () {
      yield watchLine("ADDED", current);
      yield snapshotEnd("100");
      stop.abort();
    })());
  }, () => { changes++; }, (ready) => { connections.push(ready); }, AbortSignal.any([stop.signal, t.signal]));
  assert.deepEqual(queries.map((query) => query.get("resourceVersion")), [null, null]);
  assert.deepEqual(connections, [false, true, false]);
  assert.equal(changes, 1);
});

test("back off rejected HTTP watches instead of looping on 410", async () => {
  for (const status of [401, 410, 500]) {
    let opens = 0;
    const connections: boolean[] = [];
    await watchResource(`${BUILDS}frontend`, async () => {
      opens++;
      await new Promise((resolve) => setImmediate(resolve));
      return watchResponse([], status);
    }, () => {}, (ready) => { connections.push(ready); }, AbortSignal.timeout(100));
    assert.equal(opens, 1);
    assert.deepEqual(connections, [false]);
  }
});

test("keep an unsynchronized or unsupported watch unready", async () => {
  for (const chunks of [[], [watchLine("ADDED", build("frontend"))]]) {
    const stop = new AbortController();
    const connections: boolean[] = [];
    await watchResource(`${BUILDS}frontend`, async () => watchResponse(chunks), () => {}, (ready) => {
      connections.push(ready);
      if (!ready) stop.abort();
    }, stop.signal);
    assert.deepEqual(connections, [false]);
  }
});

test("observe deletions, recreation and a deletion missed while disconnected", { timeout: 5000 }, async (t) => {
  const stop = new AbortController();
  const current = build("frontend");
  let opens = 0;
  let changes = 0;
  await watchResource(`${BUILDS}frontend`, async () => watchResponse((async function* () {
    if (opens++ === 0) {
      yield watchLine("ADDED", current);
      yield snapshotEnd();
      yield watchLine("DELETED", current);
      yield watchLine("ADDED", current);
    } else {
      yield snapshotEnd("100");
      stop.abort();
    }
  })()), () => { changes++; }, () => {}, AbortSignal.any([stop.signal, t.signal]));
  assert.equal(changes, 4);
});

test("a backend readiness event releases the waiting frontend without a polling tick", { timeout: 5000 }, async (t) => {
  const { api, backends, frontend, writes } = frontendFixture();
  const backend = backends.notifications;
  backend.status.availableReplicas = 0;
  const stop = new AbortController();
  const updatingApi: Kubernetes = async <T,>(path: string, patch?: object) => {
    const result = await api<T>(path, patch);
    if (path === FRONTEND && Array.isArray(patch)) {
      frontend.spec.template.spec.containers[0].image = patch.find(({ path }) => path.endsWith("/image")).value;
    }
    return result;
  };
  const reconcile = reconcileQueue(() => promoteFrontend(updatingApi));
  let pending = Promise.resolve();
  let writesWhileUnready = -1;
  await watchResource(`${DEPLOYMENTS}notifications`, async () => watchResponse((async function* () {
    yield watchLine("ADDED", backend);
    yield snapshotEnd();
    await pending;
    writesWhileUnready = writes.length;
    backend.status.availableReplicas = 1;
    backend.metadata.resourceVersion = "18";
    yield watchLine("MODIFIED", backend);
    await new Promise((resolve) => setImmediate(resolve));
    await pending;
    stop.abort();
  })()), () => { pending = reconcile(); }, () => {}, AbortSignal.any([stop.signal, t.signal]));
  await pending;
  assert.equal(writesWhileUnready, 0);
  assert.equal(writes.length, 1);
  assert.equal(writes[0][0], FRONTEND);
});
