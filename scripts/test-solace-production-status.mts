import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { test } from "node:test";
import {
  backendsReady, buildFailure, completedRelease, migrationFailure, postResult, watchFailures, watchFrontend, type Workload,
} from "../.zeabur/prerequisites/production-status/report.mts";
import { waitForProduction } from "./wait-for-solace-production.mts";

const sha = "a".repeat(40);
const image = `zot.zot.svc:5000/solace-mail/frontend:master-1234-aaaaaaa@sha256:${"1".repeat(64)}`;
const release = {
  revision: sha, frontend: image, api: "example.test/api:test", notifications: "example.test/notifications:test",
};

function workload(override: Workload["status"] = {}, container = { name: "frontend", image }) {
  return {
    metadata: {
      generation: 7,
      annotations: { "solace.onl/release": JSON.stringify(release) },
    },
    spec: {
      replicas: 2,
      template: { spec: { containers: [container] } },
    },
    status: {
      observedGeneration: 7,
      replicas: 2,
      updatedReplicas: 2,
      readyReplicas: 2,
      availableReplicas: 2,
      currentRevision: "new",
      updateRevision: "new",
      ...override,
    },
  };
}

test("verify the controller's approved images and completed rollouts", async () => {
  assert.deepEqual(completedRelease(workload()), release);
  for (const status of [{ observedGeneration: 6 }, { currentRevision: "old" }, { availableReplicas: 1 }]) {
    assert.equal(completedRelease(workload(status)), undefined);
  }
  const manual = workload();
  manual.spec.template.spec.containers[0].image += "-manual";
  assert.equal(completedRelease(manual), undefined);
  const legacy: Workload = workload();
  delete legacy.metadata.annotations;
  assert.equal(completedRelease(legacy), undefined);

  const api = workload({}, { name: "api", image: release.api });
  const notifications = workload({}, { name: "worker", image: release.notifications });
  const read = async (path: string) => path.endsWith("/solace-api") ? api : notifications;
  assert.equal(await backendsReady(read, release), true);
  notifications.status.terminatingReplicas = 1;
  assert.equal(await backendsReady(read, release), false);
  notifications.status.terminatingReplicas = 0;
  api.spec.template.spec.containers[0].image += "-manual";
  assert.equal(await backendsReady(read, release), false);
});

test("the reporter can confirm success without Actions, but cannot replay a failure without a pending run", async () => {
  const statuses: Record<string, string>[] = [];
  const request = async (_path: string, body?: Record<string, string>) => {
    if (body) statuses.unshift(body);
    return { statuses };
  };
  await postResult(request, sha, "stale failure");
  assert.equal(statuses.length, 0);
  assert.equal(await postResult(request, sha), "standalone");
  assert.equal(await postResult(request, sha), "success");
  assert.deepEqual(statuses.map((entry) => entry.state), ["success"]);
  statuses.unshift({ context, state: "pending", target_url: runUrl });
  assert.equal(await postResult(request, sha), "posted");
  assert.equal(statuses[0].state, "success");
  const queued = workflow();
  queued.publish("success");
  await queued.wait();
  assert.deepEqual(queued.writes, []);
});

test("the reporter closes pending attempts and never overwrites a terminal result", async () => {
  const writes: { path: string; body: Record<string, string> }[] = [];
  let statuses: Record<string, string>[] = [];
  const request = async (path: string, body?: Record<string, string>) => {
    if (body) {
      writes.push({ path, body });
      statuses = [body];
    }
    return { statuses };
  };
  const pending = { context: "zeabur/production", state: "pending", target_url: runUrl };
  statuses = [pending];
  assert.equal(await postResult(request, sha), "posted");
  await postResult(request, sha);
  await postResult(request, sha, "late failure");
  assert.equal(writes.length, 1);
  assert.equal(writes[0].path, `/repos/IIRoan/solace/statuses/${sha}`);
  assert.equal(writes[0].body.context, "zeabur/production");
  assert.equal(writes[0].body.state, "success");
  statuses = [pending];
  await postResult(request, sha, "Solace frontend build failed");
  await postResult(request, sha);
  assert.equal(writes.length, 2);
  assert.equal(writes[1].body.state, "failure");
  assert.equal(writes[1].body.description, "Solace frontend build failed");
  assert.equal(writes[1].body.target_url, runUrl);
});

test("one watch checks completion across reconnects and ignores later downtime", async () => {
  const requests: URLSearchParams[] = [];
  const seen: string[] = [];
  const abort = new AbortController();
  const event = (type: string, object: object) => `${JSON.stringify({ type, object })}\n`;
  const frames = [
    event("ADDED", workload({ readyReplicas: 1 })),
    [event("ADDED", workload()), event("MODIFIED", workload({ readyReplicas: 0 })),
      event("MODIFIED", workload()), event("DELETED", {})].join(""),
  ];
  const request = async (path: string) => {
    requests.push(new URL(path, "https://example.test").searchParams);
    const body = frames.shift();
    if (!body) abort.abort();
    const response = Readable.from(body ? [body.slice(0, 8), body.slice(8)] : []);
    return Object.assign(response, { statusCode: 200 });
  };
  await watchFrontend(request, async ({ revision }) => {
    seen.push(revision);
    return true;
  }, abort.signal);
  assert.deepEqual(seen, [sha]);
  assert.equal(requests.length, 3);
  for (const parameters of requests) {
    assert.equal(parameters.get("fieldSelector"), "metadata.name=solace-web");
    assert.equal(parameters.get("watch"), "true");
    assert.equal(parameters.get("sendInitialEvents"), "true");
  }
});

const ref = "refs/heads/master";
const tag = "zot.zot.svc:5000/solace-mail/api:master-1234-aaaaaaa";
const apiImage = `${tag}@sha256:${"2".repeat(64)}`;
const build = {
  metadata: { uid: "builder", generation: 1 },
  spec: { source: { git: { ref } } },
  status: { observedGeneration: 1, remoteRevision: sha, latestRevision: sha, latestImage: apiImage, lastBuildRunRef: "api-build" },
};
const run = {
  metadata: { name: "api-build", ownerReferences: [{ controller: true, uid: "builder" }] },
  spec: { buildRef: "api", ref, revision: sha },
  status: { phase: "Failed" },
};

test("report only terminal failures of the latest owned master BuildRun for each component", async () => {
  for (const buildRef of ["api", "frontend", "notifications"]) {
    for (const phase of ["Failed", "Cancelled"]) {
      const result = await buildFailure({ ...run, spec: { ...run.spec, buildRef }, status: { phase } }, async (name) => {
        assert.equal(name, buildRef);
        return build;
      });
      assert.deepEqual(result, { sha, description: `Solace ${buildRef} build ${phase.toLowerCase()}` });
    }
  }
  for (const phase of ["Pending", "Planning", "Building", "Unknown", "Succeeded"]) {
    assert.equal(await buildFailure({ ...run, status: { phase } }, async () => build), undefined);
  }
  for (const other of [
    { ...run, spec: { ...run.spec, ref: "refs/heads/testing" } },
    { ...run, spec: { ...run.spec, revision: "b".repeat(40) } },
    { ...run, spec: { ...run.spec, buildRef: "unrelated" } },
    { ...run, metadata: { ...run.metadata, name: "older-run" } },
    { ...run, metadata: { name: "api-build" } },
  ]) assert.equal(await buildFailure(other, async () => build), undefined);
  assert.equal(await buildFailure(run, async () => ({ ...build, status: { ...build.status, observedGeneration: 0 } })), undefined);
});

test("migration retries and old jobs never fail a new rollout", async () => {
  const job = {
    metadata: { name: `solace-migrate-${sha.slice(0, 12)}` },
    spec: { template: { spec: { containers: [{ name: "migrate", image: apiImage }] } } },
    status: { conditions: [{ type: "Failed", status: "True" }] },
  };
  assert.deepEqual(await migrationFailure(job, async () => build), { sha, description: "Solace database migration failed" });
  for (const type of ["FailureTarget", "Complete"]) {
    const status = { failed: 1, conditions: [{ type, status: "True" }] };
    assert.equal(await migrationFailure({ ...job, status }, async () => build), undefined);
  }
  assert.equal(await migrationFailure({ ...job, metadata: { name: "solace-migrate-old" } }, async () => build), undefined);
  job.spec.template.spec.containers[0].image += "-other";
  assert.equal(await migrationFailure(job, async () => build), undefined);
});

const runUrl = "https://github.com/IIRoan/solace/actions/runs/42";
const context = "zeabur/production";

function workflow() {
  let time = 0;
  let unavailable = false;
  const statuses: { state: string; context: string; creator: { login: string }; description?: string }[] = [];
  const writes: string[] = [];
  const request: Parameters<typeof waitForProduction>[2] = async (path, body) => {
    if (body) {
      assert.equal(path, `/statuses/${sha}`);
      assert.equal(body.target_url, runUrl);
      assert.equal(body.context, context);
      statuses.unshift({ ...body, creator: { login: "github-actions[bot]" } });
      writes.push(body.state);
    } else {
      if (unavailable) throw new Error("status service unavailable");
      assert.equal(path, `/commits/${sha}/statuses?per_page=100`);
    }
    return statuses;
  };
  const publish = (state: string, description?: string) =>
    statuses.unshift({ context, state, description, creator: { login: "zeabur-local[bot]" } });
  const wait = (tick?: () => void | Promise<void>, retry = false) => waitForProduction(sha, runUrl, request, {
    retry, now: () => time,
    pause: async (ms) => {
      time += ms;
      assert.ok(time <= 60 * 60_000);
      await tick?.();
    },
  });
  return { statuses, writes, publish, wait, request, outage: (active: boolean) => { unavailable = active; } };
}

test("Actions waits for the Zeabur app on this SHA and preserves a completed release on rerun", async () => {
  const job = workflow();
  let ticks = 0;
  await job.wait(() => {
    if (++ticks === 1) {
      job.statuses.unshift({ context, state: "success", creator: { login: "other-bot" } });
      job.statuses.unshift({ context: "other", state: "success", creator: { login: "zeabur-local[bot]" } });
    } else job.publish("success");
  });
  assert.equal(ticks, 2);
  await job.wait();
  assert.deepEqual(job.writes, ["pending"]);
});

test("a failed build reaches the waiting Actions job through the Kubernetes watch", async () => {
  const job = workflow();
  const controller = new AbortController();
  const paths: string[] = [];
  const frame = JSON.stringify({ type: "ADDED", object: run }) + "\n";
  const request = async (path: string) => {
    paths.push(decodeURIComponent(path));
    return Readable.from(path.includes("/buildruns?") ? [frame.slice(0, 10), frame.slice(10)] : []);
  };
  const tick = () => watchFailures(request, async () => build, async (failure) => {
    assert.equal(failure.sha, sha);
    await postResult(async (_path, body) => {
      if (body) job.publish(body.state, body.description);
      return { statuses: job.statuses };
    }, failure.sha, failure.description);
    controller.abort();
  }, controller.signal);
  await assert.rejects(job.wait(tick), /Solace api build failed/);
  assert.equal(paths.length, 2);
  assert.ok(paths.some((path) => path.includes("labelSelector=builder.zeabur.com/build")));
  assert.ok(paths.some((path) => path.includes("labelSelector=app.kubernetes.io/name=solace-migrate")));
  await assert.rejects(job.wait(), /Solace api build failed/);
  assert.deepEqual(job.writes, ["pending"]);
  await job.wait(() => { job.publish("success"); }, true);
  assert.deepEqual(job.writes, ["pending", "pending"]);
});

test("a backend progress deadline during migration retries leaves time for recovery", async () => {
  const job = workflow();
  let minutes = 0;
  await job.wait(async () => {
    minutes++;
    if (minutes === 10) {
      const stop = new AbortController();
      const stalled = workload({ readyReplicas: 0 }, { name: "api", image: tag });
      const status = { ...stalled.status, conditions: [{ type: "Progressing", status: "False", reason: "ProgressDeadlineExceeded" }] };
      const request = async (path: string) => {
        if (path.includes("/deployments?")) return Readable.from([JSON.stringify({ type: "MODIFIED", object: { ...stalled, status } })]);
        await new Promise<void>((resolve) => setImmediate(resolve));
        stop.abort();
        return Readable.from([]);
      };
      await watchFailures(request, async () => build, async () => {
        job.publish("failure");
        stop.abort();
      }, stop.signal);
      assert.equal(job.statuses[0].state, "pending");
    }
    if (minutes === 35) job.publish("success");
  });
  assert.equal(minutes, 35);
  assert.deepEqual(job.writes, ["pending"]);
});

test("a newer push cannot terminate the previous commit's in-flight rollout", async () => {
  const job = workflow();
  await waitForProduction(sha, runUrl, async (path, body) => {
    if (path === "/git/ref/heads/master") return { object: { sha: "b".repeat(40) } };
    return job.request(path, body);
  }, { pause: async () => { job.publish("success"); } });
  assert.deepEqual(job.writes, ["pending"]);
});

test("timeouts publish failure and a terminal migration failure fails the workflow", async () => {
  const timedOut = workflow();
  await assert.rejects(timedOut.wait(), /timed out after 60 minutes/);
  assert.deepEqual(timedOut.writes, ["pending", "failure"]);
  assert.match(timedOut.statuses[0].description ?? "", /timed out/);
  const failed = workflow();
  await assert.rejects(failed.wait(() => { failed.publish("failure", "Solace database migration failed"); }), /migration failed/);
  assert.deepEqual(failed.writes, ["pending"]);
});

test("temporary GitHub read failures keep the same attempt pending and preserve the original deadline", async () => {
  const job = workflow();
  let minute = 0;
  await job.wait(() => {
    minute++;
    job.outage(minute < 3);
    if (minute === 3) job.publish("success");
  });
  assert.equal(minute, 3);
  assert.deepEqual(job.writes, ["pending"]);
  const timedOut = workflow();
  minute = 0;
  await assert.rejects(timedOut.wait(() => timedOut.outage(++minute < 60)), /timed out/);
  assert.equal(minute, 60);
  assert.deepEqual(timedOut.writes, ["pending", "failure"]);
});

test("a lost response to a pending write cannot replace a reporter result on retry", async () => {
  const job = workflow();
  let minute = 0;
  await waitForProduction(sha, runUrl, async (path, body) => {
    const result = await job.request(path, body);
    if (body?.state === "pending") throw new Error("response lost");
    return result;
  }, {
    pause: async () => {
      if (++minute === 2) job.publish("success");
    },
  });
  assert.deepEqual(job.writes, ["pending"]);
});

test("a cancelled workflow does not strand a pending status", async () => {
  const job = workflow();
  const controller = new AbortController();
  await assert.rejects(waitForProduction(sha, runUrl, job.request, {
    signal: controller.signal, pause: async () => controller.abort(),
  }));
  assert.deepEqual(job.writes, ["pending", "failure"]);
  assert.match(job.statuses[0].description ?? "", /cancelled/);
});
