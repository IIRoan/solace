/** Checks that the disposable probe target is isolated, ready before use and always removed. */
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { describe, it, type TestContext } from "node:test";

import { podman, withTarget } from "./probe-subject-search.mts";

const IMAGE = process.env.STALWART_SUBJECT_TEST_IMAGE;
const TEST_IMAGE = "localhost/test-subject-image";

/** Replaces Podman, records its commands and fails those that `refuse` matches. */
function fakePodman(t: TestContext, refuse: (args: string[]) => boolean = () => false, hostIp = "127.0.0.1") {
  const calls: string[][] = [];
  t.mock.method(childProcess, "spawnSync", (_command: string, args: string[]) => {
    calls.push(args);
    const bindings = { "8080/tcp": [{ HostIp: hostIp, HostPort: "12345" }] };
    const stdout = args[0] === "inspect" ? JSON.stringify([{ NetworkSettings: { Ports: bindings } }]) : "";
    return { status: refuse(args) ? 1 : 0, stdout };
  });
  return calls;
}

const isRemoval = (suffix: string) => (args: string[]) => args[0] === "rm" && args.at(-1)?.endsWith(suffix) === true;
const isNetworkRemoval = (args: string[]) => args[0] === "network" && args[1] === "rm";
const startsMail = (args: string[]) => args[0] === "run" && args.at(-1) === TEST_IMAGE;
const neverUse = async () => assert.fail("The target must not be used");

describe("SubjectProbeCleanupIntegrationTests", { skip: IMAGE ? false : "Set STALWART_SUBJECT_TEST_IMAGE to the built test mail image" }, () => {
  it("runs the mail fixture as a non-root user and removes its anonymous volumes", async () => {
    const volumes = await withTarget(IMAGE ?? "", async ({ database, server }) => {
      assert.match(podman("exec", server, "id", "-u"), /^[1-9]\d*$/);
      const containers: { Mounts: { Type: string; Name: string }[] }[] = JSON.parse(podman("inspect", database, server));
      const mounts = containers.flatMap(({ Mounts }) => Mounts);
      return mounts.filter(({ Type }) => Type === "volume").map(({ Name }) => Name);
    });
    assert.ok(volumes.length > 0, "The image fixtures must exercise anonymous volumes");
    const retained = volumes.filter((volume) => childProcess.spawnSync("podman", ["volume", "exists", volume]).status !== 1);
    for (const volume of retained) childProcess.spawnSync("podman", ["volume", "rm", volume]);
    assert.deepEqual(retained, []);
  });
});

describe("SubjectProbeTargetTests", () => {
  it("command timeout does not expose arguments", (t) => {
    t.mock.method(childProcess, "spawnSync", () => ({ error: new Error("spawnSync podman ETIMEDOUT"), status: null }));
    assert.throws(() => podman("run", "-e", "PASSWORD=must-stay-private"), {
      message: "Disposable container run command failed (spawnSync podman ETIMEDOUT)",
    });
  });

  it("transient network cleanup is retried", async (t) => {
    let removals = 0;
    fakePodman(t, (args) => isNetworkRemoval(args) && ++removals === 1);
    await withTarget(TEST_IMAGE, async () => {});
    assert.equal(removals, 2);
  });

  it("permanent container cleanup failure still removes the other resources", async (t) => {
    const calls = fakePodman(t, isRemoval("-mail"));
    await assert.rejects(withTarget(TEST_IMAGE, async () => {}), /cleanup failed.*container/);
    assert.equal(calls.filter(isRemoval("-mail")).length, 3);
    assert.ok(calls.some(isRemoval("-pg")));
    assert.ok(isNetworkRemoval(calls.at(-1) ?? []));
  });

  it("a cleanup failure does not hide the probe's own error", async (t) => {
    fakePodman(t, isRemoval("-mail"));
    await assert.rejects(withTarget(TEST_IMAGE, () => Promise.reject(new Error("probe failed"))), /probe failed/);
  });

  it("an interrupted probe removes everything before it exits", async (t) => {
    const calls = fakePodman(t);
    const exit = t.mock.method(process, "exit", () => {});
    await withTarget(TEST_IMAGE, async () => {
      const started = calls.length;
      process.emit("SIGINT");
      const [mail, database, network] = calls.slice(started);
      assert.ok(isRemoval("-mail")(mail) && isRemoval("-pg")(database) && isNetworkRemoval(network));
    });
    assert.deepEqual(exit.mock.calls.map((call) => call.arguments), [[130]]);
  });

  it("mail waits for postgres TCP instead of its temporary unix server", async (t) => {
    let checks = 0;
    const calls = fakePodman(t, (args) => args[2] === "pg_isready" && args.includes("-h") && ++checks === 1);
    await withTarget(TEST_IMAGE, async () => {});
    const lastCheck = calls.map((args) => args[2]).lastIndexOf("pg_isready");
    assert.equal(checks, 2);
    assert.ok(lastCheck < calls.findIndex(startsMail));
  });

  it("partial server creation is cleaned up", async (t) => {
    const calls = fakePodman(t, startsMail);
    await assert.rejects(withTarget(TEST_IMAGE, neverUse), /run command failed/);
    const names = calls.filter(([command]) => command === "run").map((args) => args[args.indexOf("--name") + 1]);
    const removed = calls.filter(([command]) => command === "rm").map((args) => args.at(-1));
    assert.equal(names.length, 2);
    assert.deepEqual(removed, names.reverse());
    assert.ok(isNetworkRemoval(calls.at(-1) ?? []));
  });

  it("non-loopback binding is refused and cleaned up", async (t) => {
    const calls = fakePodman(t, undefined, "0.0.0.0");
    await assert.rejects(withTarget(TEST_IMAGE, neverUse), /exclusive loopback binding/);
    assert.equal(calls.filter(([command]) => command === "rm").length, 2);
    assert.ok(!calls.some((args) => args.at(-1) === "/tmp/solace-test-ready"));
  });

  it("setup finishes before the target can be used", async (t) => {
    const calls = fakePodman(t);
    const base = await withTarget(TEST_IMAGE, async (target) => {
      assert.equal(calls.at(-1)?.at(-1), "/tmp/solace-test-ready");
      return target.base;
    });
    assert.equal(base, "http://127.0.0.1:12345");
  });
});
