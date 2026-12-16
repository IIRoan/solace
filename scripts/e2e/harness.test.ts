import { afterEach, beforeEach, expect, it, mock, spyOn } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";

import { keepNativeLayer, refreshJavascript, restoreBinaries } from "./build.ts";
import { type AppName, directory, extract, glob, host, REPO } from "./common.ts";
import { startIos as bootIos } from "./device.ts";
import {
  agendaAnchorDate,
  awaitBuilds,
  agendaAnchorLabel,
  CALENDAR_START,
  captureFailureHierarchy,
  captureMailHttpFailures,
  collectReaderTimings,
  exportFailedStepHierarchy,
  failureDetails,
  failureKind,
  JourneyAbortError,
  type JourneyResult,
  MaestroInterruptedError,
  MaestroTimeoutError,
  mailHttpFailures,
  main,
  nativeTimings,
  publish,
  runCalendarStart,
  runDeps,
  runJourney,
  runMaestro,
  runSmoke,
  sanitizedHierarchy,
  SMOKE,
} from "./run.ts";

const FIXTURE = { email: "journey@solace.test", password: "fixture-password-sentinel" };
const NO_DETAILS = {
  reason: null,
  exceptionType: null,
  command: null,
  step: null,
  assertionTarget: null,
  exitCode: null,
  commandDurationMs: null,
  msSincePreviousTap: null,
  commandTimeoutMs: null,
  driverTimeoutKind: null,
  driverTimeoutCall: null,
};
const ANDROID_READY = {
  backendAlive: true,
  hostHealthy: true,
  deviceState: "device",
  reverse: { "4001": true, "59000": true },
};

// A Maestro stand-in: its host child signals readiness, then acts only once the test opens the gate after the parent's deadline.
const GATED_PARENT = `
cd "$1"
(touch child-ready; for _ in $(seq 3000); do [ -e gate ] && break; sleep 0.02; done; touch acted) &
until [ -e child-ready ]; do sleep 0.02; done
echo leader-ready
touch leader-ready
[ "$2" = exit ] || sleep 600
`;

const realHost = { ...host };
const realRunDeps = { ...runDeps };
const realEnv = { ...process.env };
const realKill = process.kill.bind(process);
let temps: string[] = [];
let printed: string[] = [];

beforeEach(() => {
  temps = [];
  printed = [];
  spyOn(console, "log").mockImplementation((line: string) => void printed.push(line));
  host.processArguments = () => "xtask e2e serve";
  host.waitUrl = async () => {};
  stubDevice();
});

afterEach(() => {
  mock.restore();
  Object.assign(host, realHost);
  Object.assign(runDeps, realRunDeps);
  clearEnvironment();
  Object.assign(process.env, realEnv);
  for (const path of temps) rmSync(path, { recursive: true, force: true });
});

function temp(): string {
  const path = mkdtempSync(join(tmpdir(), "solace-e2e-test-"));
  temps.push(path);
  return path;
}

function write(path: string, content: string | Buffer | object): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof content === "string" || Buffer.isBuffer(content) ? content : JSON.stringify(content));
}

function read(path: string) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function link(target: string, path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(target, path);
}

function clearEnvironment(): void {
  for (const key of Object.keys(process.env)) delete process.env[key];
}

/** Points the harness at a fresh runtime folder with only these variables set. */
function isolate(values: Record<string, string> = {}): string {
  clearEnvironment();
  Object.assign(process.env, { PATH: realEnv.PATH, SOLACE_E2E: "1", SOLACE_E2E_DIR: join(temp(), "solace-e2e"), ...values });
  return directory();
}

/** A runtime folder with what every journey reads. */
function journeyRoot(fixture: object = FIXTURE, values: Record<string, string> = {}): string {
  const root = isolate(values);
  write(join(root, "private/device.json"), { id: "synthetic-device" });
  write(join(root, "private/fixture.json"), fixture);
  write(join(root, "private/maestro-path"), "synthetic-maestro");
  write(join(root, "private/backend.pid"), "4242");
  return root;
}

/** Everything a run printed or published, including the published names. */
function evidence(root: string): string {
  const files = glob("**/*", join(root, "artifacts"));
  const names = readdirSync(join(root, "artifacts"), { recursive: true });
  return [...printed, ...names, ...files.map((path) => readFileSync(path, "latin1"))].join("\n");
}

/** Answers connectivity checks, fails every other device command, and records them all. */
function stubDevice({ mapped = [4001, 59000], mappable = true, state = "device" } = {}) {
  const commands: string[][] = [];
  const ports = new Set(mapped);
  host.attempt = (command) => {
    commands.push([...command]);
    const [, , , action, argument] = command;
    if (action === "get-state") return { status: 0, stdout: `${state}\n` };
    if (action === "reverse" && argument === "--list") {
      const listed = [...ports].map((port) => `synthetic-device tcp:${port} tcp:${port}\n`).join("");
      return { status: 0, stdout: `${listed}synthetic-device tcp:7001 tcp:private-adb-sentinel\n` };
    }
    const restored = action === "reverse" && mappable;
    if (restored) ports.add(Number(argument.replace("tcp:", "")));
    return { status: restored ? 0 : 1, stdout: "private-adb-sentinel" };
  };
  return { commands, ports };
}

/** Points the runner at a folder holding only these journeys. */
function useScenarios(journeys: Partial<Record<AppName, string[]>>): void {
  runDeps.scenarios = temp();
  for (const [app, names] of Object.entries(journeys)) {
    for (const name of names) write(join(runDeps.scenarios, app, `${name}.yaml`), "synthetic");
  }
}

/** Replaces the journeys with a recorder of their app and path below that app's folder. */
function recordJourneys(fails: (name: string, index: number) => boolean = () => false): string[][] {
  const calls: string[][] = [];
  runDeps.runJourney = async (_platform, app, flow, results) => {
    const name = relative(join(runDeps.scenarios, app), flow).replace(/\.yaml$/, "");
    const passed = !fails(name, calls.length);
    calls.push([app, name]);
    results.push({ app, name: basename(name), passed, seconds: 1 });
    publish(results);
    return passed;
  };
  return calls;
}

/** Whether a run aborted; any other failure surfaces. */
async function aborts(run: Promise<void>): Promise<boolean> {
  try {
    await run;
    return false;
  } catch (error) {
    if (error instanceof JourneyAbortError) return true;
    throw error;
  }
}

function entry(status: string, command: object, metadata: object = {}) {
  return { command, metadata: { status, ...metadata } };
}

it("invalid-sign-in timings use Enter, preserve the tap gap, and label the later capture", () => {
  const root = isolate();
  const traces = join(root, "private/maestro/auth");
  const flow = join(traces, "run/auth");
  const log = join(root, "private/log");
  write(log, "Assertion is false");
  write(join(flow, "commands.json"), [
    entry("COMPLETED", { tapOnElement: {} }, { timestamp: 100000, duration: 100 }),
    entry("COMPLETED", { inputTextCommand: { text: "private-input-sentinel" } }, { timestamp: 110000, duration: 1000 }),
    entry("COMPLETED", { pressKeyCommand: { code: "ENTER" } }, { timestamp: 120000, duration: 200 }),
    entry(
      "FAILED",
      {
        assertConditionCommand: {
          condition: {
            visible: { textRegex: ".*(Invalid|invalid|incorrect).*" },
          },
          timeout: "30000",
        },
      },
      { timestamp: 120300, duration: 58949 },
    ),
  ]);
  write(join(flow, "screen-hierarchy/step-004.json"), {
    attributes: { text: "Invalid email or password" },
  });
  expect(failureDetails(log, null, traces, "assertion").msSincePreviousTap).toBe(20200);
  expect(nativeTimings(traces, null)).toEqual({
    commandSource: "available",
    submit: {
      operation: "invalid-sign-in-enter",
      durationMs: 200,
      conditionStartAfterEndMs: 100,
    },
    condition: {
      operation: "invalid-credentials-wait",
      durationMs: 58949,
      budgetMs: 30000,
      outcome: "failed",
    },
    capture: {
      operation: "invalid-credentials-error",
      source: "failure-capture",
      present: true,
    },
    lifecycle: null,
    apiRequestTiming: "unavailable",
    errorAppearanceTiming: "unavailable",
    selectorPollTiming: "unavailable",
    mailFailureTiming: "unavailable",
  });
  expect(JSON.stringify(nativeTimings(traces, null))).not.toContain("private-input-sentinel");
});

function timingTrace(status = "FAILED") {
  const root = isolate();
  const traces = join(root, "private/maestro/auth");
  const source = join(traces, "run/auth/commands.json");
  const condition = {
    assertConditionCommand: {
      condition: { visible: { textRegex: ".*(Invalid|invalid|incorrect).*" } },
      timeout: "30000",
    },
  };
  const entries = [
    entry("COMPLETED", { pressKeyCommand: { code: "ENTER" } }, { timestamp: 100000, duration: 200 }),
    entry(status, condition, { timestamp: 100300, duration: 400 }),
  ];
  write(source, entries);
  return {
    root,
    traces,
    source,
    entries,
    hierarchy: join(dirname(source), "screen-hierarchy/step-002.json"),
  };
}

it("timings leave missing, failed, intervening or overlapping submits unavailable", () => {
  const { traces, source, entries } = timingTrace("COMPLETED");
  const [submit, condition] = entries;
  expect(nativeTimings(traces, null)).toMatchObject({
    condition: { outcome: "completed" },
    capture: null,
  });
  for (const before of [
    [],
    [entry("FAILED", submit.command, { ...submit.metadata, status: "FAILED" })],
    [submit, entry("COMPLETED", { inputTextCommand: { text: "private-value" } })],
    [entry("COMPLETED", submit.command, { timestamp: 100400, duration: 200 })],
  ]) {
    write(source, [...before, condition]);
    expect(nativeTimings(traces, null)).toMatchObject({
      submit: null,
      condition: { operation: "invalid-credentials-wait" },
    });
  }
});

it("timings reject duplicate sources, stale failures and invalid metadata", () => {
  const { traces, source, entries } = timingTrace();
  const [submit, condition] = entries;
  for (const invalid of [
    [...entries, condition],
    [...entries, entry("FAILED", { backCommand: {} })],
    entries.map((item) =>
      entry(item.metadata.status, item.command, {
        ...item.metadata,
        sequenceNumber: 1,
      }),
    ),
    [submit, entry("FAILED", condition.command, { timestamp: -1, duration: 400 })],
    [
      submit,
      entry("FAILED", condition.command, {
        timestamp: 100300,
        duration: 1_200_001,
      }),
    ],
    [
      submit,
      entry("FAILED", condition.command, {
        timestamp: Number.MAX_SAFE_INTEGER + 1,
        duration: 400,
      }),
    ],
  ]) {
    write(source, invalid);
    expect(nativeTimings(traces, null).commandSource).toBe("unavailable");
  }
  write(source, entries);
  const other = join(traces, "other/commands.json");
  write(other, "invalid JSON");
  expect(nativeTimings(traces, null).commandSource).toBe("unavailable");
  rmSync(other);
  for (const invalid of ["{", "{}", Buffer.alloc(8 * 1024 * 1024 + 1, 32)]) {
    write(source, invalid);
    expect(nativeTimings(traces, null).commandSource).toBe("unavailable");
  }
  rmSync(source);
  link(join(temp(), "missing-secret"), source);
  expect(nativeTimings(traces, null).commandSource).toBe("unavailable");
  rmSync(source);
  write(source, entries);
  const alias = join(dirname(traces), "alias");
  link(traces, alias);
  expect(nativeTimings(alias, null).commandSource).toBe("unavailable");
});

it("capture observations reject ambiguity, links and malformed trees and ignore secure fields", () => {
  const { traces, hierarchy } = timingTrace();
  expect(nativeTimings(traces, null).capture).toBeNull();
  write(hierarchy, {
    attributes: {
      "resource-id": "sign-in-password",
      text: "Invalid private-password",
    },
  });
  expect(nativeTimings(traces, null).capture?.present).toBe(false);
  for (const invalid of [{}, { attributes: {}, children: "private-child" }]) {
    write(hierarchy, invalid);
    expect(nativeTimings(traces, null).capture).toBeNull();
  }
  write(hierarchy, { attributes: { text: "Invalid email or password" } });
  write(hierarchy.replace(".json", "-private-selector.json"), {
    attributes: {},
  });
  expect(nativeTimings(traces, null).capture).toBeNull();
  rmSync(hierarchy.replace(".json", "-private-selector.json"));
  rmSync(hierarchy);
  const outside = join(temp(), "private-tree");
  write(outside, { attributes: { text: "Invalid email or password" } });
  link(outside, hierarchy);
  expect(nativeTimings(traces, null).capture).toBeNull();
});

it("coarse lifecycle is source-local and rejects incomplete, ambiguous or reversed clocks", () => {
  const { root, traces } = timingTrace();
  const state = join(root, "private/state");
  const log = join(state, "maestro/tests/session/maestro.log");
  const lines = [
    "10:00:00.000 [INFO] maestro.cli.runner.TestSuiteInteractor.run: Running flow private-path",
    "10:00:00.100 [INFO] maestro.cli.runner.CliConsoleListener.onCommandStart: Input private-secret RUNNING",
    "10:00:03.200 [INFO] maestro.cli.runner.CliConsoleListener.onCommandFinished: Input private-secret FAILED",
  ];
  write(log, lines.join("\n") + "\n");
  expect(nativeTimings(traces, state).lifecycle).toEqual({
    operation: "maestro-command-span",
    durationMs: 3100,
  });
  for (const invalid of [
    lines.join("\n"),
    [...lines, lines[0]].join("\n") + "\n",
    lines.join("\n").replace("10:00:03", "09:00:03") + "\n",
    lines.join("\n").replace("10:00:03", "24:00:03") + "\n",
    lines.join("\n").replace("10:00:03", "00:00:03") + "\n",
  ]) {
    write(log, invalid);
    expect(nativeTimings(traces, state).lifecycle).toBeNull();
  }
  write(log, lines.join("\n") + "\n");
  write(join(state, "maestro/tests/second/maestro.log"), "private-session");
  expect(nativeTimings(traces, state).lifecycle).toBeNull();
  expect(JSON.stringify(nativeTimings(traces, state))).not.toMatch(/private-|10:00/);
});

it("optional timing extraction and destination failures preserve success and failure outcomes", async () => {
  for (const code of [0, 1]) {
    const root = journeyRoot(FIXTURE, { SOLACE_E2E_DIAGNOSTIC_TIMINGS: "1" });
    runDeps.runMaestro = async (_command, _env, log) => {
      write(log, "Assertion is false");
      return code;
    };
    runDeps.nativeTimings = () => {
      throw new Error("private-extractor-secret");
    };
    const results: JourneyResult[] = [];
    expect(await runJourney("ios", "calendar", "synthetic.yaml", results)).toBe(code === 0);
    expect(results[0].passed).toBe(code === 0);
    expect(read(join(root, "artifacts/timings/calendar-synthetic.json"))).toMatchObject({
      commandSource: "unavailable",
      apiRequestTiming: "unavailable",
    });
    expect(evidence(root)).not.toContain("private-extractor-secret");
    rmSync(join(root, "artifacts/timings"), { recursive: true });
    write(join(root, "artifacts/timings"), "not-a-folder");
    expect(await runJourney("ios", "calendar", "synthetic.yaml", [])).toBe(code === 0);
  }
});

it("iOS failures and diagnostic successes export timings without exporting trace values", async () => {
  for (const [code, diagnostic] of [
    [1, ""],
    [0, "1"],
    [0, ""],
  ] as const) {
    const root = journeyRoot(FIXTURE, { SOLACE_E2E_DIAGNOSTIC_TIMINGS: diagnostic });
    runDeps.runMaestro = async (command, _env, log) => {
      const traces = command[command.indexOf("--test-output-dir") + 1];
      write(log, "Assertion is false private-cookie-sentinel");
      write(join(traces, "run/auth/commands.json"), [
        entry(
          "COMPLETED",
          { pressKeyCommand: { code: "ENTER", label: "private-token-sentinel" } },
          { timestamp: 100000, duration: 200 },
        ),
        entry(
          code ? "FAILED" : "COMPLETED",
          {
            assertConditionCommand: {
              condition: { visible: { textRegex: ".*(Invalid|invalid|incorrect).*" } },
              timeout: "30000",
              label: "https://private-url.invalid/?secret=private-body-sentinel",
            },
          },
          { timestamp: 100300, duration: 400 },
        ),
      ]);
      return code;
    };
    expect(await runJourney("ios", "calendar", "synthetic.yaml", [])).toBe(code === 0);
    const target = join(root, "artifacts/timings/calendar-synthetic.json");
    expect(existsSync(target)).toBe(code !== 0 || diagnostic === "1");
    if (existsSync(target)) expect(read(target)).toMatchObject({ submit: { conditionStartAfterEndMs: 100 } });
    expect(evidence(root)).not.toMatch(/private-(cookie|token|url|body)-sentinel|100000|100300/);
  }
});

async function runGatedMaestro(mode: "exit" | "sleep", timeoutSeconds: number, whenReady = () => {}) {
  const work = temp();
  const log = join(work, "maestro.log");
  const reserved: boolean[] = [];
  spyOn(process, "kill").mockImplementation((pid, signal) => {
    // Signal 0 reaches an unreaped leader; once reaped, its id is free for reuse and must never be signaled as a group.
    if (pid < 0) reserved.push(realKill(-pid, 0));
    return realKill(pid, signal);
  });
  const poll = setInterval(() => {
    if (!existsSync(join(work, "leader-ready"))) return;
    clearInterval(poll);
    whenReady();
  }, 20);
  const command = ["sh", "-c", GATED_PARENT, "sh", work, mode];
  const outcome = await runMaestro(command, process.env, log, timeoutSeconds).catch((error: Error) => error);
  clearInterval(poll);
  expect(reserved).toEqual(mode === "exit" ? [] : [true]);
  // The child was alive and ready before the parent's deadline, so a missing action below is never a startup race.
  expect(readFileSync(log, "utf8")).toContain("leader-ready");
  write(join(work, "gate"), "");
  await Bun.sleep(400);
  return { outcome, acted: existsSync(join(work, "acted")) };
}

it("native API cache tracks shared timezone data", () => {
  const workflow = readFileSync(join(REPO, ".github/workflows/native-e2e-harness.yml"), "utf8");
  const key = /key: native-e2e-xtask-[^\n]+hashFiles\(([^)]*)\)/.exec(workflow)?.[1] ?? "";
  const patterns = Array.from(key.matchAll(/'([^']+)'/g), ([, pattern]) => new Bun.Glob(pattern));
  const source = join(REPO, "apps/backend/src/integrations/ics/zones.rs");
  const includes = [...readFileSync(source, "utf8").matchAll(/include_str!\(\s*"([^"]+)"/g)];
  expect(includes.length).toBeGreaterThan(0);
  for (const [, include] of includes) {
    const asset = relative(REPO, join(dirname(source), include));
    expect(patterns.some((pattern) => pattern.match(asset))).toBe(true);
  }
});

it("persistence scope is a literal argument and empty scope checks both apps", () => {
  const workflow = readFileSync(join(REPO, ".github/workflows/native-e2e-journeys.yml"), "utf8");
  const step = workflow.split("- name: Check persisted encryption and account state\n")[1].split("- name:")[0];
  const script = step.split("        run: ")[1].replace(/^\|\n/, "").replace(/^ {10}/gm, "");
  const root = temp();
  const executable = join(root, "target/debug/xtask");
  write(
    executable,
    `#!${process.execPath}\nrequire("node:fs").writeFileSync(process.env.CAPTURE, JSON.stringify(process.argv.slice(2)));\n`,
  );
  chmodSync(executable, 0o755);
  const captured = join(root, "arguments.json");
  const sentinel = join(root, "must-not-execute");
  for (const app of ["", "calendar", "mail", `calendar; touch ${sentinel}`]) {
    const env = { ...process.env, E2E_APP: app, CAPTURE: captured };
    const { status } = spawnSync("bash", ["-e", "-c", script.replace("${{ inputs.app }}", app)], { cwd: root, env });
    expect(status).toBe(0);
    expect(read(captured)).toEqual(app ? ["e2e", "verify", app] : ["e2e", "verify"]);
    expect(existsSync(sentinel)).toBe(false);
  }
});

it("mail HTTP diagnostics keep only fixed operations and statuses", () => {
  const content = `private-token-sentinel recipient@example.com
Mail API request failed { operation: 'bootstrap', statusCode: 503, body: 'private-response-sentinel' }
Mail API request failed {"operation":"token","statusCode":403,"cookie":"private-cookie-sentinel"}
Mail API request failed {"operation":"recipient@example.com","statusCode":500}
Mail API request failed {"operation":"directory","statusCode":999}
`;
  expect(mailHttpFailures(content)).toEqual([
    { operation: "bootstrap", statusCode: 503 },
    { operation: "token", statusCode: 403 },
  ]);
  expect(mailHttpFailures(content.repeat(100)).length).toBe(26);
});

it("mail HTTP diagnostics read iOS events without exporting raw logs", () => {
  const target = join(temp(), "http.json");
  const eventMessage = 'Mail API request failed {"operation":"account-status","statusCode":409,"secret":"private-sentinel"}';
  const attempt = spyOn(host, "attempt").mockReturnValue({ status: 0, stdout: JSON.stringify([{ eventMessage }]) });
  captureMailHttpFailures("ios", "synthetic-device", target);
  expect(read(target)).toEqual({ available: true, failures: [{ operation: "account-status", statusCode: 409 }] });
  expect(readFileSync(target, "utf8")).not.toContain("private-sentinel");
  const [command, options] = attempt.mock.calls[0];
  expect(command).toContain("--info");
  expect(options?.timeout).toBe(20_000);

  for (const [status, stdout] of [
    [null, ""],
    [1, JSON.stringify([{ eventMessage }])],
    [0, "private-error-sentinel"],
    [0, JSON.stringify({ eventMessage })],
  ] as const) {
    attempt.mockReturnValue({ status, stdout });
    captureMailHttpFailures("ios", "synthetic-device", target);
    expect(read(target)).toEqual({ available: false, failures: [] });
  }
});

it("iOS uses a phone supported by the selected runtime", () => {
  const phone = (name: string) => ({ name, identifier: name.replaceAll(" ", "-") });
  const [previous, standard, duo, tablet] = ["iPhone 17 Pro Max", "iPhone 18 Pro Max", "iPhone Duo", "iPad Air"].map(phone);
  const runtime = (version: string, supportedDeviceTypes: object[]) => {
    const identifier = `com.apple.CoreSimulator.SimRuntime.iOS-${version.replace(".", "-")}`;
    return { version, identifier, isAvailable: true, supportedDeviceTypes };
  };
  const runtimes = [runtime("27.0", [tablet, standard]), runtime("27.1", [duo])];
  const simulators = JSON.stringify({ devicetypes: [previous, standard, duo, tablet], runtimes });
  host.run = () => "";
  const output = spyOn(host, "output");
  for (const [index, model] of [standard, duo].entries()) {
    isolate({ SOLACE_E2E_IOS_RUNTIME: runtimes[index].version });
    output.mockReturnValueOnce(simulators).mockReturnValueOnce("test-device");
    bootIos();
    const { identifier } = runtimes[index];
    expect(output).toHaveBeenLastCalledWith(["xcrun", "simctl", "create", "Solace E2E", model.identifier, identifier]);
  }
});

it("Maestro keeps normal exit codes and output and never kills a reaped group", async () => {
  const kill = spyOn(process, "kill");
  for (const expected of [0, 3]) {
    const log = join(temp(), "maestro.log");
    const command = ["sh", "-c", `echo normal-output; echo normal-error >&2; exit ${expected}`];
    expect(await runMaestro(command, process.env, log, 30)).toBe(expected);
    expect(readFileSync(log, "utf8").trim().split(/\s+/).sort()).toEqual(["normal-error", "normal-output"]);
  }
  expect(await runMaestro(["sh", "-c", "kill -TERM $$"], process.env, join(temp(), "maestro.log"), 30)).toBe(143);
  await expect(runMaestro(["./missing-maestro"], process.env, join(temp(), "maestro.log"), 30)).rejects.toThrow(/ENOENT/);
  expect(kill).not.toHaveBeenCalled();
  // The leader was reaped by a normal wait, so its group id may already name an unrelated process group.
  expect(await runGatedMaestro("exit", 30)).toEqual({ outcome: 0, acted: true });
});

it("Maestro timeout stops its host children before reaping the leader", async () => {
  const { outcome, acted } = await runGatedMaestro("sleep", 1.5);
  expect(outcome).toBeInstanceOf(MaestroTimeoutError);
  expect(acted).toBe(false);
});

it("an interrupted Maestro run does not orphan its new session", async () => {
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    const { outcome, acted } = await runGatedMaestro("sleep", 60, () => process.emit(signal));
    expect(outcome).toBeInstanceOf(MaestroInterruptedError);
    expect(acted).toBe(false);
  }
});

it("macOS and container mail fixtures use the same Stalwart release", () => {
  const dockerfile = readFileSync(join(REPO, "apps/stalwart/test-env/Dockerfile"), "utf8");
  const release = /FROM stalwartlabs\/stalwart:v([^@\s]+)@sha256:/.exec(dockerfile)?.[1];
  expect(release).toBeDefined();
  const tools = read(join(REPO, "scripts/e2e/tools.json"));
  for (const architecture of ["arm64", "x86_64"]) {
    const { url, sha256 } = tools[`stalwart-${architecture}`];
    expect(url).toContain(`/releases/download/v${release}/`);
    expect(sha256).toMatch(/^[0-9a-f]{64}$/);
  }
});

it("macOS and container databases use the same PostgreSQL major version", () => {
  const image = /POSTGRES_IMAGE: &str = "[^"]*:(\d+)"/.exec(readFileSync(join(REPO, "xtask/src/test_env.rs"), "utf8"))?.[1];
  expect(image).toBeDefined();
  const { url, sha256 } = read(join(REPO, "scripts/e2e/tools.json"))["postgres-macos"];
  expect(url).toContain(`/embedded-postgres-binaries-darwin-amd64/${image}.`);
  expect(sha256).toMatch(/^[0-9a-f]{64}$/);
});

it("focused iOS diagnostic runs authentication and calendar in order and stops on failure", async () => {
  isolate();
  let calls = recordJourneys();
  await main("ios", { diagnostic: true });
  expect(calls).toEqual(CALENDAR_START.map((name) => ["calendar", name]));

  calls = recordJourneys(() => true);
  await expect(main("ios", { diagnostic: true })).rejects.toThrow(/failed/);
  expect(calls).toEqual([["calendar", CALENDAR_START[0]]]);

  calls = recordJourneys();
  await expect(main("android", { diagnostic: true })).rejects.toThrow(/iOS only/);
  expect(calls).toEqual([]);
});

it("smoke profiles keep content and account prerequisites and stop at the first failure", async () => {
  for (const [app, name] of Object.values(SMOKE).flat()) {
    expect(existsSync(join(REPO, `e2e/native/${app}/${name}.yaml`))).toBe(true);
  }
  const signIn = ["calendar", "smoke/01-authentication"];
  const mail = [
    ["mail", "01-unlock-and-draft"],
    ["mail", "smoke/02-delivery-and-reader"],
    ["mail", "07-conversation-first-message"],
    ["mail", "sign-out"],
  ];
  const profiles: Record<string, string[][]> = {
    mail: [signIn, ...mail],
    "": [signIn, ["calendar", "smoke/03-events"], ...mail],
  };
  for (const [app, expected] of Object.entries(profiles)) {
    isolate({ E2E_APP: app });
    const calls = recordJourneys();
    await runSmoke("ios");
    expect(calls).toEqual(expected);
  }
  isolate({ E2E_APP: "unknown" });
  await expect(runSmoke("ios")).rejects.toThrow(/calendar or mail/);
});

it("smoke never continues after a failed content or account prerequisite", async () => {
  for (const [app, steps] of Object.entries(SMOKE)) {
    for (const failing of steps.keys()) {
      isolate({ E2E_APP: app });
      const calls = recordJourneys((_name, index) => index === failing);
      await expect(runSmoke("android")).rejects.toThrow(/smoke journeys failed/);
      expect(calls).toEqual(steps.slice(0, failing + 1));
    }
  }
});

it("JavaScript refresh reuses the cached native app and its own hermesc", () => {
  const root = isolate();
  const layer = join(root, "native/mail");
  write(join(layer, "mail.app/Solace"), "native");
  link("Solace", join(layer, "mail.app/Alias"));
  write(join(layer, "hermesc"), "");
  write(join(root, "binaries/mail.app/Stale"), "");
  spyOn(host, "output").mockReturnValueOnce("warning\n/repo/apps/native-mail/index.ts");
  const run = spyOn(host, "run").mockReturnValue("");
  refreshJavascript("ios", "mail");
  const target = join(root, "binaries/mail.app");
  expect(readdirSync(target).sort()).toEqual(["Alias", "Solace"]);
  expect(readFileSync(join(target, "Solace"), "utf8")).toBe("native");
  expect(readlinkSync(join(target, "Alias"))).toBe("Solace");
  const [embed, compile, sign] = run.mock.calls.map(([command]) => command);
  expect(embed.slice(0, 5)).toEqual(["bun", "x", "--no-install", "expo", "export:embed"]);
  const option = (flag: string) => embed[embed.indexOf(flag) + 1];
  expect(option("--entry-file")).toBe("/repo/apps/native-mail/index.ts");
  expect(["--dev", "--minify", "--assets-dest"].map(option)).toEqual(["false", "false", target]);
  expect(compile.slice(0, 5)).toEqual([join(layer, "hermesc"), "-emit-binary", "-O", "-out", join(target, "main.jsbundle")]);
  expect(sign.slice(0, 3)).toEqual(["codesign", "--force", "--sign"]);
  expect(sign.at(-1)).toBe(target);
});

/** A cached Android layer whose Metro images hashed to `resources`, and an SDK with two build-tools versions. */
function androidLayer(resources: Record<string, string>): string {
  const sdk = temp();
  mkdirSync(join(sdk, "build-tools/36.1.0"), { recursive: true });
  mkdirSync(join(sdk, "build-tools/37.0.0"), { recursive: true });
  const root = isolate({ ANDROID_HOME: sdk });
  for (const file of ["mail.apk", "hermesc", "debug.keystore"]) write(join(root, "native/mail", file), "");
  write(join(root, "native/mail/resources.json"), resources);
  spyOn(host, "output").mockReturnValueOnce("/repo/apps/native-mail/index.ts");
  return sdk;
}

it("Android JavaScript refresh swaps the bundle into the cached APK and signs it again", () => {
  const sdk = androidLayer({});
  const run = spyOn(host, "run").mockReturnValue("");
  refreshJavascript("android", "mail");
  const root = directory();
  const staging = join(root, "private/bundle-mail");
  const [embed, compile, remove, add, align, sign] = run.mock.calls.map(([command]) => command);
  expect(embed.slice(embed.indexOf("--platform"), embed.indexOf("--platform") + 2)).toEqual(["--platform", "android"]);
  expect(compile.slice(0, 5)).toEqual([join(root, "native/mail/hermesc"), "-w", "-emit-binary", "-max-diagnostic-width=80", "-O"]);
  expect(remove).toEqual(["zip", "-q", "-d", join(staging, "unsigned.apk"), "assets/index.android.bundle"]);
  expect(add).toEqual(["zip", "-q", "-0", join(staging, "unsigned.apk"), "assets/index.android.bundle"]);
  expect(run.mock.calls[3][1]).toEqual({ cwd: join(staging, "apk") });
  expect(align[0]).toBe(join(sdk, "build-tools/37.0.0/zipalign"));
  expect(sign.slice(0, 4)).toEqual([join(sdk, "build-tools/37.0.0/apksigner"), "sign", "--ks", join(root, "native/mail/debug.keystore")]);
  expect(sign.slice(-3)).toEqual(["--out", join(root, "binaries/mail.apk"), join(staging, "aligned.apk")]);
});

it("Android JavaScript refresh rebuilds the APK when its images changed", () => {
  androidLayer({ "drawable-mdpi/icon.png": "0".repeat(64) });
  const run = spyOn(host, "run").mockReturnValue("");
  expect(() => refreshJavascript("android", "mail")).toThrow(/release APK/);
  const commands = run.mock.calls.map(([command]) => command.join(" "));
  expect(commands.some((command) => command.includes("expo prebuild --platform android"))).toBe(true);
  expect(commands.some((command) => command.includes("gradlew assembleRelease"))).toBe(true);
  expect(commands.some((command) => command.includes("apksigner"))).toBe(false);
});

it("journey jobs wait for every build job and stop when one fails", async () => {
  const job = (name: string, status: string, conclusion: string | null = null) => ({ name, status, conclusion });
  const done = (name: string) => job(name, "completed", "success");
  const jobs = (...list: object[]) => JSON.stringify({ jobs: [job("Android mail smoke / Native E2E", "in_progress"), ...list] });
  const output = spyOn(host, "output")
    .mockReturnValueOnce(jobs(done("Build calendar (android) / Release app")))
    .mockReturnValueOnce(jobs(done("Build calendar (android) / Release app"), job("Build mail (android) / Release app", "in_progress"), done("build-harness / Test API")))
    .mockReturnValueOnce(jobs(done("Build calendar (android) / Release app"), done("Build mail (android) / Release app"), done("build-harness / Test API")));
  await awaitBuilds("apps", 0);
  expect(output).toHaveBeenCalledTimes(3);
  output.mockReturnValueOnce(jobs(done("build-harness / Test API"), job("Build calendar (android) / Release app", "queued")));
  await awaitBuilds("api", 0);
  output.mockReturnValueOnce(jobs(job("Build mail (android) / Release app", "completed", "failure")));
  await expect(awaitBuilds("apps", 0)).rejects.toThrow("Build mail (android) / Release app did not succeed");
});

it("a native layer without its hermesc is not cached", () => {
  const project = join(isolate(), "project");
  mkdirSync(join(project, "ios/Pods/hermes-engine"), { recursive: true });
  expect(() => keepNativeLayer(project, join(project, "built.app"), "mail")).toThrow(/no hermesc/);
});

it("staged calendar failures stay visible and continue the remaining suite", async () => {
  const calendar = ["01-authentication", "02-calendar-management", "03-content", "04-dependent"];
  useScenarios({ calendar, mail: ["01-unlock", "offline", "sign-out"] });
  const mail = ["01-unlock", "offline", "../common/online-recovery", "sign-out"];
  const all = [...calendar.map((name) => ["calendar", name]), ...mail.map((name) => ["mail", name])];
  for (const [failing, stages, total] of [
    [null, 2, all.length],
    [0, 1, 1],
    [1, 2, all.length],
    [2, 2, 3],
    [3, 2, all.length],
  ] as const) {
    const output = join(temp(), "output");
    const root = journeyRoot(FIXTURE, { GITHUB_OUTPUT: output });
    const kill = spyOn(process, "kill").mockReturnValue(true);
    kill.mockClear();
    const calls = recordJourneys((_name, index) => index === failing);
    expect(await aborts(runCalendarStart("ios"))).toBe(failing === 0 || failing === 1);
    expect(calls).toEqual(all.slice(0, stages));
    if (failing === 0) expect(existsSync(output)).toBe(false);
    else expect(readFileSync(output, "utf8")).toBe("ready=true\n");
    expect(await aborts(main("ios", { resume: true }))).toBe(failing !== null);
    expect(calls).toEqual(all.slice(0, total));
    expect(kill).toHaveBeenCalledTimes(total === all.length ? 2 : 0);
    const rows: JourneyResult[] = read(join(root, "artifacts/results.json")).results;
    expect(rows.length).toBe(calls.length);
    expect(rows.filter(({ passed }) => !passed).map(({ name }) => name)).toEqual(failing === null ? [] : [calendar[failing]]);
  }
});

it("split iOS jobs run only their app and mail signs in through calendar first", async () => {
  const calendar = ["01-authentication", "02-calendar-management", "03-content"];
  useScenarios({ calendar, mail: ["01-unlock", "offline", "sign-out"] });
  const calendarRun = calendar.map((name) => ["calendar", name]);
  const mailSteps = ["01-unlock", "offline", "../common/online-recovery", "sign-out"];
  const mailRun = [calendarRun[0], ...mailSteps.map((name) => ["mail", name])];
  const cases: [app: string, fails: boolean, resume: boolean, expected: string[][]][] = [
    ["calendar", false, true, calendarRun],
    ["mail", false, false, mailRun],
    ["mail", true, false, mailRun.slice(0, 1)],
    ["contacts", false, false, []],
  ];
  for (const [app, fails, resume, expected] of cases) {
    journeyRoot(FIXTURE, { E2E_APP: app });
    const kill = spyOn(process, "kill").mockReturnValue(true);
    kill.mockClear();
    const calls = recordJourneys(() => fails);
    if (resume) await runCalendarStart("ios");
    expect(await aborts(main("ios", { resume }))).toBe(fails || app === "contacts");
    expect(calls).toEqual(expected);
    expect(kill).toHaveBeenCalledTimes(expected === mailRun ? 2 : 0);
  }
});

it("calendar continuation rejects missing, reordered, duplicate, and invalid results", async () => {
  const target = join(isolate(), "artifacts/results.json");
  const [first, second] = CALENDAR_START.map((name) => ({ app: "calendar", name, passed: true, seconds: 1 }));
  const calls = recordJourneys();
  for (const results of [
    null,
    {},
    [],
    [first],
    [second, first],
    [first, first],
    [{ ...first, passed: false }, second],
    [first, { ...second, passed: "true" }],
  ]) {
    write(target, { results });
    expect(await aborts(main("ios", { resume: true }))).toBe(true);
  }
  rmSync(target);
  expect(await aborts(main("ios", { resume: true }))).toBe(true);
  expect(calls).toEqual([]);
});

it("failure assertion target exports only known labels without credentials", () => {
  const log = join(temp(), "log.txt");
  const traces = temp();
  write(log, "Flow failed");
  const detailsOf = (...entries: object[]) => {
    write(join(traces, "commands.json"), entries);
    const details = failureDetails(log, null, traces, "maestro-failure");
    expect(JSON.stringify(details)).not.toMatch(/secret-sentinel|private-unknown/);
    return details;
  };
  const text = "password-secret-sentinel";
  const assertion = (selector: string) => entry("FAILED", { assertConditionCommand: { selector, text } });
  for (const [selector, assertionTarget] of [
    ["(q|Q)", "software-keyboard"],
    ["sign-in-email", "sign-in-email"],
    ["Welcome back", "sign-in-screen"],
    ["private-unknown", null],
  ] as const) {
    expect(detailsOf(assertion(selector))).toMatchObject({ assertionTarget, step: 1 });
  }
  const recovered = assertion("(q|Q)");
  expect(detailsOf(recovered, assertion("private-unknown"))).toMatchObject({ assertionTarget: null, step: 2 });
  const typed = entry("FAILED", { inputTextCommand: { text } });
  expect(detailsOf(recovered, typed)).toMatchObject({ command: "inputText", step: 2, assertionTarget: null });
});

it("failed journey uses its original hierarchy and exports only bounded timings", async () => {
  const fixture = { email: "email-secret-sentinel", password: "password-secret-sentinel" };
  const root = journeyRoot(fixture);
  const flow = join(root, "private/maestro/calendar-synthetic/flow");
  const hierarchy = join(flow, "screen-hierarchy/step-007-private-selector-sentinel.json");
  const target = join(root, "artifacts/hierarchy/calendar-synthetic.json");
  const original = {
    attributes: { text: "Original failed screen email-secret-sentinel", private: "never-export" },
    children: [{ attributes: { "resource-id": "sign-in-password", text: "password-secret-sentinel" } }],
  };
  const text = "private-selector-sentinel";
  write(join(flow, "commands.json"), [
    entry("COMPLETED", { tapOnElement: {} }, { timestamp: 99000, duration: 100 }),
    entry(
      "FAILED",
      { assertConditionCommand: { text } },
      {
        timestamp: 100000,
        duration: 45000,
        sequenceNumber: 6,
        evaluatedCommand: { assertConditionCommand: { timeout: "30000", text } },
      },
    ),
  ]);
  write(hierarchy, original);
  let captures = 0;
  host.attempt = (command, options) => {
    if (!command.includes("hierarchy")) return { status: 1, stdout: "" };
    captures++;
    write(options?.stdoutFile ?? "", { attributes: { text: "Later restarted driver screen" } });
    return { status: 0, stdout: "" };
  };
  let runs = 0;
  runDeps.runMaestro = async (_command, _env, log) => {
    runs++;
    write(log, "Assertion is false");
    return 1;
  };

  expect(await runJourney("ios", "calendar", "synthetic.yaml", [])).toBe(false);
  expect([runs, captures]).toEqual([1, 0]);
  expect(read(target)).toEqual(sanitizedHierarchy(original, fixture));
  expect(read(join(root, "artifacts/failures/calendar-synthetic.json"))).toMatchObject({
    commandDurationMs: 45000,
    msSincePreviousTap: 900,
    commandTimeoutMs: 30000,
    step: 7,
    hierarchySource: "failed-step",
  });
  expect(existsSync(join(root, "artifacts/failures/calendar-synthetic-http.json"))).toBe(false);
  expect(evidence(root)).not.toMatch(/secret-sentinel|private-selector-sentinel|never-export/);

  rmSync(hierarchy);
  expect(await runJourney("ios", "calendar", "synthetic.yaml", [])).toBe(false);
  expect([runs, captures]).toEqual([2, 1]);
  expect(read(join(root, "artifacts/failures/calendar-synthetic.json")).hierarchySource).toBe("post-failure");
  expect(read(target).attributes.text).toBe("Later restarted driver screen");
});

it("recovered assertion does not replace a later unknown failure", () => {
  const root = isolate();
  const traces = join(root, "private/traces");
  write(join(traces, "commands.json"), [
    entry("FAILED", { runFlowCommand: {} }, { sequenceNumber: 0 }),
    entry("FAILED", { assertConditionCommand: {} }, { sequenceNumber: 2 }),
    entry("COMPLETED", { assertConditionCommand: {} }, { sequenceNumber: 3 }),
    entry("FAILED", { backCommand: {} }, { sequenceNumber: 8 }),
    entry("FAILED", { retryCommand: {} }, { sequenceNumber: 9 }),
  ]);
  const current = { children: [{ attributes: { text: "Current failure" }, children: [] }] };
  write(join(traces, "screen-hierarchy/step-003-stale.json"), { attributes: { text: "Recovered failure" } });
  write(join(traces, "screen-hierarchy/step-009.json"), current);
  const log = join(root, "private/journey.log");
  write(log, "Failure");
  const details = failureDetails(log, null, traces, "maestro-failure");
  expect(details).toMatchObject({ command: "other", step: 9 });
  expect(exportFailedStepHierarchy(traces, {}, "calendar-synthetic")).toBe(true);
  expect(read(join(root, "artifacts/hierarchy/calendar-synthetic.json"))).toEqual(sanitizedHierarchy(current, {}));
});

it("failure timings reject unbounded or non-numeric metadata", () => {
  const log = join(temp(), "log.txt");
  const traces = temp();
  write(log, "Assertion is false");
  const detailsOf = (tapDuration: unknown, timeout: unknown, timestamp: unknown, duration: unknown) => {
    write(join(traces, "commands.json"), [
      entry("COMPLETED", { tapOnElement: {} }, { timestamp: 99000, duration: tapDuration }),
      entry("FAILED", { assertConditionCommand: { timeout } }, { timestamp, duration }),
    ]);
    const details = failureDetails(log, null, traces, "assertion");
    expect(JSON.stringify(details)).not.toContain("private-timing-sentinel");
    return details;
  };
  const rejected = { commandDurationMs: null, msSincePreviousTap: null, commandTimeoutMs: null };
  for (const invalid of [null, true, -1, 1_200_001, "private-timing-sentinel", {}]) {
    expect(detailsOf(invalid, invalid, 100000, invalid)).toMatchObject(rejected);
  }
  for (const timestamp of [null, true, -1, 98000, 1_500_000, "private-timing-sentinel"]) {
    expect(detailsOf(100, null, timestamp, 0)).toMatchObject({ ...rejected, commandDurationMs: 0 });
  }
});

it("original hierarchy rejects other steps, invalid JSON, and path escapes", () => {
  const tree = JSON.stringify({ attributes: { text: "private-outside-sentinel" } });
  for (const kind of [
    "accepted",
    "other-step",
    "invalid",
    "array",
    "oversized",
    "file-link",
    "directory-link",
    "trace-link",
    "root-link",
  ]) {
    const root = isolate();
    let traces = join(root, "private/traces");
    const commands = join(traces, "flow/commands.json");
    const hierarchy = join(traces, "flow/screen-hierarchy");
    const external = join(root, "private/outside/step-007-private-filename-sentinel.json");
    const target = join(hierarchy, basename(external));
    write(commands, [entry("FAILED", { assertConditionCommand: {} }, { sequenceNumber: 6 })]);
    write(external, tree);
    if (kind === "other-step") write(join(hierarchy, "step-008-private-filename-sentinel.json"), tree);
    else if (kind === "invalid") write(target, "private-invalid-sentinel");
    else if (kind === "array") write(target, "[]");
    else if (kind === "oversized") write(target, tree + " ".repeat(8 * 1024 * 1024));
    else if (kind === "file-link") link(external, target);
    else if (kind === "directory-link") link(dirname(external), hierarchy);
    else write(target, tree);
    if (kind === "trace-link") {
      const moved = join(dirname(external), "commands.json");
      renameSync(commands, moved);
      link(moved, commands);
    } else if (kind === "root-link") {
      link(traces, join(root, "private/linked"));
      traces = join(root, "private/linked");
    }
    expect(exportFailedStepHierarchy(traces, {}, "calendar-synthetic")).toBe(kind === "accepted");
    expect(existsSync(join(root, "artifacts/hierarchy/calendar-synthetic.json"))).toBe(kind === "accepted");
  }
});

it("hierarchy failures report only fixed categories", () => {
  const failure = (code: string) => Object.assign(new Error(`private-${code}`), { code });
  for (const [reason, outcome, content] of [
    ["exit-status=7", { status: 7 }, ""],
    ["invalid-json", { status: 0 }, "private-invalid-json"],
    ["invalid-shape", { status: 0 }, "[]"],
    ["timeout", { status: null, error: failure("ETIMEDOUT") }, ""],
    ["os-error", { status: null, error: failure("ENOENT") }, ""],
  ] as const) {
    isolate();
    host.attempt = (_command, options) => {
      write(options?.stdoutFile ?? "", content);
      return { stdout: "", ...outcome };
    };
    expect(captureFailureHierarchy("test-maestro", "test-device", {}, "test-flow", {})).toBe(false);
    expect(printed.at(-1)).toBe(`Failure hierarchy unavailable (${reason}): test-flow`);
  }
});

it("a failed mailbox setup keeps the independent picker check but blocks message moves", async () => {
  const setup = "04-mailboxes-and-labels";
  const picker = "05-attachments-and-filters";
  const moves = "06-message-actions";
  useScenarios({ mail: ["01-unlock-and-draft", setup, picker, moves, "offline", "sign-out"] });
  const root = journeyRoot(FIXTURE, { E2E_APP: "mail" });
  const calls = recordJourneys((name) => name === setup);
  expect(await aborts(main("ios"))).toBe(true);
  expect(calls).toEqual([
    ["calendar", "01-authentication"],
    ["mail", "01-unlock-and-draft"],
    ["mail", setup],
    ["mail", picker],
  ]);
  const results: JourneyResult[] = read(join(root, "artifacts/results.json")).results;
  expect(results.filter(({ passed }) => !passed).map(({ name }) => name)).toEqual([setup]);
});

it("mail recovery order and prerequisite failures", async () => {
  const conversation = ["07-conversation-first-message", "08-conversation-replies", "09-conversation-reader"];
  const content = ["01-unlock-and-draft", "04-mailboxes-and-labels", "06-message-actions"];
  useScenarios({ calendar: ["01-authentication"], mail: [...content, ...conversation, "offline", "sign-out"] });
  const expected = [
    ["calendar", "01-authentication"],
    ...content.map((name) => ["mail", name]),
    ["4242", "SIGSTOP"],
    ["mail", "offline"],
    ["4242", "SIGCONT"],
    ["mail", "../common/online-recovery"],
    ...conversation.map((name) => ["mail", name]),
    ["mail", "sign-out"],
  ];
  for (const failing of [null, content[1], "offline", "../common/online-recovery", ...conversation]) {
    journeyRoot();
    const calls = recordJourneys((name) => name === failing);
    const suspended: string[] = [];
    const journey = runDeps.runJourney;
    runDeps.runJourney = (platform, app, flow, results, backendExpected = true) => {
      if (!backendExpected) suspended.push(basename(flow));
      return journey(platform, app, flow, results, backendExpected);
    };
    spyOn(process, "kill").mockImplementation((pid, signal) => {
      calls.push([String(pid), String(signal)]);
      return true;
    });
    expect(await aborts(main("android"))).toBe(failing !== null);
    const last = expected.findIndex(([, name]) => name === failing);
    const steps = failing === null ? expected : expected.slice(0, failing === "offline" ? last + 2 : last + 1);
    expect(calls).toEqual(steps);
    // Only the journey that runs against the suspended backend may skip the API health check.
    expect(suspended).toEqual(failing === content[1] ? [] : ["offline.yaml"]);
  }
});

it("a process outside the disposable backend is never suspended", async () => {
  useScenarios({ calendar: ["01-authentication"], mail: ["01-unlock", "offline"] });
  journeyRoot();
  host.processArguments = () => "another process";
  const kill = spyOn(process, "kill").mockReturnValue(true);
  const calls = recordJourneys();
  await expect(main("android")).rejects.toThrow(/outside the disposable backend/);
  expect(calls).toEqual([["calendar", "01-authentication"], ["mail", "01-unlock"]]);
  expect(kill).not.toHaveBeenCalled();
});

it("a missing required journey fails an otherwise passing run", async () => {
  useScenarios({ calendar: ["01-authentication"], mail: ["01-unlock", "offline"] });
  journeyRoot();
  spyOn(process, "kill").mockReturnValue(true);
  recordJourneys();
  expect(await aborts(main("android"))).toBe(true);
});

it("reader timings export only numeric observations from the expanded body", () => {
  const traces = temp();
  const observed = (timestamp: number, duration: number, evaluatedCommand: object) => ({
    metadata: { status: "COMPLETED", timestamp, duration, evaluatedCommand },
  });
  const assertion = (timeout: string, textRegex: string, label?: string) => ({
    assertConditionCommand: { label, condition: { visible: { textRegex, below: { textRegex: "Signature verified" } } }, timeout },
  });
  write(join(traces, "commands.json"), [
    observed(1000, 300, { tapOnElement: { selector: "private-sender-sentinel" } }),
    observed(1400, 200, assertion("5000", "private-body-sentinel", "Wait for the expanded message body")),
    observed(1700, 100, assertion("10000", "private-password-sentinel")),
  ]);
  const readings = collectReaderTimings(traces);
  expect(readings).toEqual([{ opening: 1, tapToBodyMs: 600, bodyAssertionMs: 200, bodyWaitBudgetMs: 5000 }]);
});

function assertConversationBodyFlow(parsed: unknown) {
  if (!Array.isArray(parsed) || !Array.isArray(parsed[1])) throw new Error("Missing body flow");
  const commands = parsed[1];
  expect(commands[0]).toEqual({ extendedWaitUntil: {
    label: "Wait for the current HTML document",
    visible: { id: "mail-html-body-ready" },
    timeout: 10000,
  } });
  expect(commands[1]).toEqual({ extendedWaitUntil: {
    label: "Wait for the expanded message body",
    visible: { id: "mail-html-body", containsDescendants: [{ text: "${BODY_TEXT}" }] },
    timeout: "${OPEN_TIMEOUT_MS}",
  } });
  expect(commands[2].assertVisible).toContain("SIGNATURE_LABEL");
  expect(commands[3]).toEqual({ assertNotVisible: "This message has no content." });
  expect(commands[4].runFlow.when).toEqual({ true: '${typeof CHECK_QUOTE !== "undefined"}' });
  const quoteCommands = commands[4].runFlow.commands;
  const assertions = quoteCommands.filter((command: { assertVisible?: { text?: string } }) => command.assertVisible?.text === "${BODY_TEXT}");
  expect(assertions).toHaveLength(1);
  expect(assertions[0]).toEqual({ assertVisible: {
    text: "${BODY_TEXT}",
    below: { text: commands[2].assertVisible },
    above: { text: ".*wrote:.*" },
  } });
  const reveals = quoteCommands.filter((command: { tapOn?: string }) => command.tapOn === "Show quoted text");
  if (reveals.length > 0) {
    expect(reveals).toHaveLength(1);
    const reveal = quoteCommands.indexOf(reveals[0]);
    expect(quoteCommands[reveal - 1]).toEqual({ assertNotVisible: ".*wrote:.*" });
    expect(quoteCommands[reveal + 1]).toEqual({ extendedWaitUntil: { label: "Wait for the quoted message", visible: { text: ".*wrote:.*" }, timeout: "${OPEN_TIMEOUT_MS}" } });
    expect(quoteCommands.indexOf(assertions[0])).toBeGreaterThan(reveal + 1);
  }
  expect(commands[5].runFlow.commands[0]).toEqual({ assertNotVisible: { id: "mail-html-body", containsDescendants: [{ text: "${EXCLUDED_TEXT}" }] } });
}

it("a fresh selected HTML document must finish loading before content checks", () => {
  assertConversationBodyFlow(Bun.YAML.parse(readFileSync(join(REPO, "e2e/native/common/conversation-body.yaml"), "utf8")));
});

it("quote checks accept reveal prerequisites but reject missing, ambiguous or weakened assertions", () => {
  const parsed = Bun.YAML.parse(readFileSync(join(REPO, "e2e/native/common/conversation-body.yaml"), "utf8"));
  if (!Array.isArray(parsed) || !Array.isArray(parsed[1])) throw new Error("Missing body flow");
  const quoteCommands = parsed[1][4].runFlow.commands;
  quoteCommands.splice(0, quoteCommands.length,
    { assertNotVisible: ".*wrote:.*" },
    { tapOn: "Show quoted text" },
    { extendedWaitUntil: { label: "Wait for the quoted message", visible: { text: ".*wrote:.*" }, timeout: "${OPEN_TIMEOUT_MS}" } },
    { assertVisible: { text: "${BODY_TEXT}", below: { text: parsed[1][2].assertVisible }, above: { text: ".*wrote:.*" } } },
  );
  assertConversationBodyFlow(parsed);
  for (const defect of ["removed", "duplicate", "body", "signature", "quote", "order"]) {
    const invalid = structuredClone(parsed);
    const commands = invalid[1][4].runFlow.commands;
    if (defect === "removed") commands.pop();
    if (defect === "duplicate") commands.push(structuredClone(commands[3]));
    if (defect === "body") commands[3].assertVisible.text = "Unrelated text";
    if (defect === "signature") delete commands[3].assertVisible.below;
    if (defect === "quote") delete commands[3].assertVisible.above;
    if (defect === "order") commands.unshift(commands.pop());
    expect(() => assertConversationBodyFlow(invalid)).toThrow();
  }
});

it("mailbox row opens distinguish parent labels and use the main region in either expansion state", () => {
  const parsed = Bun.YAML.parse(readFileSync(join(REPO, "e2e/native/common/open-mail-row.yaml"), "utf8"));
  if (!Array.isArray(parsed) || !Array.isArray(parsed[1])) throw new Error("Missing row-open flow");
  const tap = parsed[1][0].tapOn;
  expect(tap.retryTapIfNoChange).toBe(false);
  const label = new RegExp(tap.text.replace("${MAIL_SUBJECT_PATTERN}", ".*Maestro round trip.*"));
  for (const text of ["Maestro Journey: Maestro round trip", "Unread, Maestro Journey: Maestro round trip", "Maestro Correspondent: Re: Maestro round trip, labels Fixture", "journey@solace.test: Maestro round trip", "correspondent@solace.test: Re: Maestro round trip", "Maestro Journey, Maestro Correspondent: Maestro round trip"])
    expect(label.test(text)).toBe(true);
  for (const text of ["Maestro round trip", "Re: Maestro round trip", "Show 2 messages", "Maestro Journey", "Select conversation", "Maestro Journey: Maestro retained draft", "unrelated@solace.test: Maestro round trip", "journey@solaceXtest: Maestro round trip", "Maestro Stranger: Maestro round trip"])
    expect(label.test(text)).toBe(false);

  const inside = (point: number[], rect: number[]) => point[0] > rect[0] && point[0] < rect[2] && point[1] > rect[1] && point[1] < rect[3];
  const percentages = tap.point.split(",").map((part: string) => Number(part.replace("%", "")) / 100);
  for (const fixture of [
    { state: "collapsed", row: [8, 156, 432, 270], earlier: null },
    { state: "expanded", row: [8, 156, 432, 270], earlier: [76, 218, 432, 270] },
    { state: "expanded-three-messages", row: [8, 156, 432, 310], earlier: [76, 218, 432, 310] },
  ]) {
    const [left, top, right, bottom] = fixture.row;
    const point = [left + percentages[0] * (right - left), top + percentages[1] * (bottom - top)];
    expect(inside(point, [360, 156, 432, 200])).toBe(true);
    expect(inside(point, [18, 156, 76, 218])).toBe(false);
    expect(inside(point, [180, 155, 260, 220])).toBe(false);
    if (fixture.earlier) {
      expect(inside(point, fixture.earlier)).toBe(false);
      expect(inside([left + 0.5 * (right - left), top + 0.85 * (bottom - top)], fixture.earlier)).toBe(true);
    }
  }
  expect(tap).toEqual({ text: "^(Unread, )?(Maestro (Journey|Correspondent)|(journey|correspondent)@solace[.]test)(, (Maestro (Journey|Correspondent)|(journey|correspondent)@solace[.]test))?( [+][0-9]+)?: ${MAIL_SUBJECT_PATTERN}$", point: "95%,15%", retryTapIfNoChange: false });
});

it("mailbox-open helpers do not replace drafts, search results or conversation-drawer actions", () => {
  let opens = 0;
  for (const name of ["common/online-recovery", "common/received-roundtrip", "mail/02-delivery-and-reader", "mail/06-message-actions", "mail/07-conversation-first-message", "mail/08-conversation-replies", "mail/09-conversation-reader", "mail/offline", "mail/sign-out"]) {
    const parsed = Bun.YAML.parse(readFileSync(join(REPO, `e2e/native/${name}.yaml`), "utf8"));
    if (!Array.isArray(parsed) || !Array.isArray(parsed[1])) throw new Error("Missing mailbox flow");
    for (const command of parsed[1]) {
      if (!command.runFlow?.file?.endsWith("open-mail-row.yaml")) continue;
      expect([".*Maestro round trip.*", ".*Maestro conversation.*"]).toContain(command.runFlow.env.MAIL_SUBJECT_PATTERN);
      opens += 1;
    }
  }
  expect(opens).toBe(16);
  for (const name of ["mail/01-unlock-and-draft", "mail/03-mailboxes-and-settings", "common/conversation-cycle", "common/conversation-reply", "common/open-conversation-message"])
    expect(readFileSync(join(REPO, `e2e/native/${name}.yaml`), "utf8")).not.toContain("open-mail-row.yaml");
});

function assertConversationSelectionFlow(parsed: unknown) {
  if (!Array.isArray(parsed) || !Array.isArray(parsed[1])) throw new Error("Missing conversation selection flow");
  expect(parsed[1]).toEqual([
    { scrollUntilVisible: { element: { id: "mail-conversation-open" }, direction: "UP" } },
    { tapOn: { id: "mail-conversation-open" } },
    { waitForAnimationToEnd: { timeout: 3000 } },
    { tapOn: { id: "mail-thread-message-${INDEX}", retryTapIfNoChange: false } },
    { waitForAnimationToEnd: { timeout: 3000 } },
  ]);
}

it("conversation selection opens the drawer before selecting its indexed message without a replay", () => {
  const parsed = Bun.YAML.parse(readFileSync(join(REPO, "e2e/native/common/open-conversation-message.yaml"), "utf8"));
  assertConversationSelectionFlow(parsed);
  if (!Array.isArray(parsed) || !Array.isArray(parsed[1])) throw new Error("Missing conversation selection flow");
  for (const defect of ["order", "target", "retry", "missing-open"]) {
    const invalid = structuredClone(parsed);
    const commands = invalid[1];
    if (defect === "order") [commands[1], commands[3]] = [commands[3], commands[1]];
    if (defect === "target") commands[3].tapOn.id = "mail-conversation-open";
    if (defect === "retry") commands[3].tapOn.retryTapIfNoChange = true;
    if (defect === "missing-open") commands.splice(1, 1);
    expect(() => assertConversationSelectionFlow(invalid)).toThrow();
  }
});

it("drawer reader timings begin at message selection and retain animation and readiness overhead", async () => {
  const root = journeyRoot();
  runDeps.runMaestro = async (command, _env, log) => {
    write(log, "");
    const traces = command[command.indexOf("--test-output-dir") + 1];
    write(join(traces, "commands.json"), [
      entry("COMPLETED", { tapOnElement: { selector: { idRegex: "mail-conversation-open", textRegex: "private-drawer-sentinel" } } }, { timestamp: 1000, duration: 100 }),
      entry("COMPLETED", { waitForAnimationToEnd: { timeout: "3000" } }, { timestamp: 1100, duration: 400 }),
      entry("COMPLETED", { tapOnElement: { selector: { idRegex: "mail-thread-message-1", textRegex: "private-message-sentinel" } } }, { timestamp: 3000, duration: 100 }),
      entry("COMPLETED", { waitForAnimationToEnd: { timeout: "3000" } }, { timestamp: 3100, duration: 500 }),
      entry("COMPLETED", { assertConditionCommand: { label: "Wait for the current HTML document", condition: { visible: { idRegex: "mail-html-body-ready" } }, timeout: "10000" } }, { timestamp: 3600, duration: 200 }),
      entry("COMPLETED", { assertConditionCommand: { label: "Wait for the expanded message body", condition: { visible: { idRegex: "mail-html-body", containsDescendants: [{ textRegex: "private-body-sentinel" }] } }, timeout: "5000" } }, { timestamp: 3900, duration: 100 }),
    ]);
    return 0;
  };
  const results: JourneyResult[] = [];
  expect(await runJourney("ios", "mail", "09-conversation-reader.yaml", results)).toBe(true);
  const evidence = read(join(root, "artifacts/reader-timings/09-conversation-reader.json"));
  expect(evidence.openings).toEqual([{ opening: 1, tapToBodyMs: 1000, bodyAssertionMs: 100, bodyWaitBudgetMs: 5000 }]);
  expect(evidence.documents).toEqual([{ document: 1, status: "completed", tapToReadyMs: 800, readyAssertionMs: 200, readyWaitBudgetMs: 10000 }]);
  expect(JSON.stringify(evidence)).not.toContain("sentinel");
});

it("conversation evidence separates document readiness without rebasing tap-to-body", async () => {
  const root = journeyRoot();
  const ready = (status: string, timestamp: number) => entry(status, { assertConditionCommand: {
    label: "Wait for the current HTML document",
    condition: { visible: { idRegex: "mail-html-body-ready" } },
    timeout: "10000",
  } }, { timestamp, duration: 6000 });
  runDeps.runMaestro = async (command, _env, log) => {
    write(log, "");
    const traces = command[command.indexOf("--test-output-dir") + 1];
    write(join(traces, "commands.json"), [
      entry("COMPLETED", { tapOnElement: { selector: "private-tap-sentinel" } }, { timestamp: 1000, duration: 50 }),
      ready("COMPLETED", 1100),
      entry("COMPLETED", { assertConditionCommand: { label: "Wait for the expanded message body", condition: { visible: { idRegex: "mail-html-body", containsDescendants: [{ textRegex: "private-body-sentinel" }] } }, timeout: "5000" } }, { timestamp: 7200, duration: 400 }),
      entry("COMPLETED", { tapOnElement: {} }, { timestamp: 8000, duration: 10 }),
      ready("FAILED", 8100),
      ready("RUNNING", 15000),
      { ...ready("COMPLETED", 16000), metadata: { ...ready("COMPLETED", 16000).metadata, duration: 1_200_001 } },
      entry("COMPLETED", { assertConditionCommand: { label: "private-label-sentinel", condition: { visible: { idRegex: "private-id-sentinel" } }, timeout: "10000" } }, { timestamp: 17000, duration: 1 }),
    ]);
    return 1;
  };
  const results: JourneyResult[] = [];
  expect(await runJourney("ios", "mail", "09-conversation-reader.yaml", results)).toBe(false);
  const evidence = read(join(root, "artifacts/reader-timings/09-conversation-reader.json"));
  expect(evidence.openings).toEqual([{ opening: 1, tapToBodyMs: 6600, bodyAssertionMs: 400, bodyWaitBudgetMs: 5000 }]);
  expect(evidence.documents).toEqual([
    { document: 1, status: "completed", tapToReadyMs: 6100, readyAssertionMs: 6000, readyWaitBudgetMs: 10000 },
    { document: 2, status: "failed", tapToReadyMs: null, readyAssertionMs: 6000, readyWaitBudgetMs: 10000 },
  ]);
  expect(JSON.stringify(evidence)).not.toContain("sentinel");
});

it("reader timings reject failed, unbounded, and external trace records", () => {
  const root = temp();
  const traces = join(root, "traces");
  const commands = join(traces, "commands.json");
  const visible = { idRegex: "mail-message-text" };
  const tap = entry("COMPLETED", { tapOnElement: {} }, { timestamp: 1000, duration: 20 });
  const read = { assertConditionCommand: { condition: { visible }, timeout: "5000" } };
  const assertion = entry("COMPLETED", read, { timestamp: 1100, duration: 20 });
  write(commands, [tap, assertion]);
  expect(collectReaderTimings(traces).length).toBe(1);
  for (const update of [{ status: "FAILED" }, { timestamp: true }, { duration: -1 }, { duration: "private-sentinel" }]) {
    write(commands, [tap, { ...assertion, metadata: { ...assertion.metadata, ...update } }]);
    expect(collectReaderTimings(traces)).toEqual([]);
  }
  write(commands, [assertion]);
  expect(collectReaderTimings(traces)).toEqual([]);
  write(commands, [tap, assertion]);
  link(traces, join(root, "linked-traces"));
  expect(collectReaderTimings(join(root, "linked-traces"))).toEqual([]);
  renameSync(commands, join(root, "outside.json"));
  link(join(root, "outside.json"), commands);
  expect(collectReaderTimings(traces)).toEqual([]);
});

it("a successful conversation cannot skip its reader timing evidence", async () => {
  journeyRoot();
  runDeps.runMaestro = async (_command, _env, log) => {
    write(log, "");
    return 0;
  };
  const results: JourneyResult[] = [];
  expect(await runJourney("ios", "mail", "09-conversation-reader.yaml", results)).toBe(false);
  expect(results[0].reason).toBe("missing-reader-timings");
});

it("agenda anchor stays bound to fixture time across day and year rollovers", () => {
  const fixture = join(temp(), "fixture.json");
  write(fixture, "{}");
  for (const [iso, label, key] of [
    ["2026-11-05T23:59:00Z", "October 29, 2026", "2026-10-29"],
    ["2027-01-03T00:01:00Z", "December 27, 2026", "2026-12-27"],
  ]) {
    utimesSync(fixture, new Date(iso), new Date(iso));
    expect([agendaAnchorLabel(fixture), agendaAnchorDate(fixture)]).toEqual([label, key]);
  }
});

const DRIVER_FAILURES = [
  ["Maestro driver timed out during viewHierarchy", "driver-timeout"],
  ["Maestro driver timed out during viewHierarchy: process main thread busy", "app-main-thread-busy"],
  ["Maestro driver timed out during viewHierarchy. Your app is doing heavy work on the main/UI thread.", "app-main-thread-busy"],
  ["Maestro driver timed out during viewHierarchy: Timed out while evaluating UI query", "ax-query-timeout"],
  ["Maestro driver timed out during viewHierarchy. Your app screen might be too complex.", "ax-query-timeout"],
  ["Error getting main window kAXErrorCannotComplete", "driver-ax-error"],
  ["Request for viewHierarchy failed, because of unknown reason", "driver-ax-error"],
  ["Request failed, the app is not running", "app-not-running"],
  ["The app is not running. It may have crashed or been closed.", "app-not-running"],
  ["App not running during viewHierarchy command", "app-not-running"],
];

it("iOS driver failure categories preserve the specific cause", () => {
  const log = join(temp(), "maestro.log");
  for (const [message, expected] of [
    ...DRIVER_FAILURES,
    ["Assertion is false: Welcome back is visible", "assertion"],
    ["Unexpected private response", "maestro-failure"],
  ]) {
    write(log, message);
    expect(failureKind(log)).toBe(expected);
  }
});

it("driver timeouts export only a fixed kind, known call, and exact class", () => {
  const secrets = "UDID-sentinel-1B2C https://url-sentinel.test/api body-sentinel cookie-token-sentinel";
  const startup = "xcuitest.installer.LocalXCTestInstaller$IOSDriverTimeoutException";
  const call = "maestro.MaestroException$DriverTimeout";
  const notReady = "iOS driver not ready in time, consider increasing timeout by configuring MAESTRO_DRIVER_STARTUP_TIMEOUT env variable";
  const during = (name: string) => `Maestro driver timed out during ${name} call with: {"errorMessage": "${secrets}"}`;
  type Expected = [reason: string, exception: string | null, kind: string | null, call: string | null];
  const cases: [console: string, expected: Expected, failure?: string][] = [
    [`${startup}: ${notReady} (${secrets})`, ["driver-timeout", startup, "startup", null]],
    [`Error: iOS driver not ready in time ${secrets}`, ["maestro-failure", null, null, null]],
    [`java.io.TimeoutException: ${notReady} (${secrets})`, ["driver-timeout", "java.io.TimeoutException", "startup", null]],
    [`${call}: ${during("tap")}`, ["driver-timeout", call, "call", "tap"]],
    ["1/1 Flow Failed", ["driver-timeout", null, "call", "snapshot"], during("snapshot")],
    [during("launchRocketUDID-sentinel-1B2C"), ["driver-timeout", null, "call", "other"]],
    [`${call} ${secrets}`, ["maestro-failure", call, null, null]],
    [`${call} TimeoutException ${secrets}`, ["driver-timeout", call, "call", "other"]],
    [`${startup}Extra TimeoutException ${secrets}`, ["driver-timeout", null, "other", null]],
    [`not.${startup} TimeoutException ${secrets}`, ["driver-timeout", null, "other", null]],
    [`${call}Handler TimeoutException ${secrets}`, ["driver-timeout", "maestro.MaestroException", "other", null]],
    [`${call}.Inner TimeoutException ${secrets}`, ["driver-timeout", "maestro.MaestroException", "other", null]],
    [`Maestro driver timed out during tap callback with: ${secrets}`, ["driver-timeout", null, "other", null]],
    [`java.net.SocketTimeoutException: timeout ${secrets}`, ["driver-timeout", "java.net.SocketTimeoutException", "other", null]],
    [`Assertion is false: Welcome back is visible ${secrets}`, ["assertion", null, null, null]],
    [`maestro.DeviceUnreachableException: ${secrets}`, ["driver-connection", "maestro.DeviceUnreachableException", null, null]],
  ];
  for (const [consoleText, [reason, exceptionType, driverTimeoutKind, driverTimeoutCall], failure] of cases) {
    const work = temp();
    const log = join(work, "journey.log");
    const report = join(work, "journey.xml");
    write(log, consoleText);
    if (failure) write(report, `<testsuite><testcase><failure>${failure}</failure></testcase></testsuite>`);
    expect(failureKind(log, report)).toBe(reason);
    const details = failureDetails(log, report, join(work, "no-traces"), reason, 1);
    expect(details).toEqual({ ...NO_DETAILS, reason, exitCode: 1, exceptionType, driverTimeoutKind, driverTimeoutCall });
  }
});

it("iOS failures export fixed Maestro progress from their own private logs", async () => {
  const email = "journey@solace.test";
  const password = "progress-password-sentinel";
  const device = "UDID-progress-sentinel";
  const installer = "xcuitest.installer.LocalXCTestInstaller";
  const consoleLogger = "maestro.cli.runner.CliConsoleListener";
  const record = (logger: string, message: string) => `03:35:41.123 [ INFO] ${logger}.method: ${message}`;
  const step = (message: string) => record(consoleLogger, message);
  const runner = `Install XCUITest runner on ${device}`;
  const xcodebuild = "Running XcUITest with `xcodebuild test-without-building`";
  const check = `Perform XCUITest driver status check on ${device}`;
  const install = [
    record(installer, "start()"),
    record(installer, `[Start] ${runner}`),
    record(installer, "Installing driver with xcodebuild"),
    record("maestro.cli.report.TestDebugReporter", `[Done] ${runner}`),
    record(installer, `[Start] ${xcodebuild} with 22087 and config: ${device}`),
  ];
  const built = [
    ...install,
    record(installer, `[Done] ${xcodebuild}`),
    record(installer, `[Done] ${runner}`),
    record(installer, `[Failed] ${check}, exception: java.net.ConnectException`),
  ];
  const ready = [
    ...built,
    record(installer, `[Done] ${check}`),
    record("maestro.cli.runner.TestSuiteInteractor", " Running flow 01-authentication"),
    step(`Assert that "[Done] ${runner}" is visible COMPLETED`),
  ];
  const launch = (status: string) => step(`Launch app "onl.solace.calendar.e2e" ${status}`);
  const launched = [...ready, launch("RUNNING"), launch("COMPLETED"), launch("PENDING")];
  const typing = [...launched, step(`Input text ${password}`), `second line ${email} RUNNING`];
  const asserted = (status: string) => step(`Assert that Create new event is visible ${status}`);
  const failed = [...launched, asserted("RUNNING"), asserted("FAILED")];
  const filler = Array.from({ length: 200 }, () => step("Filler RUNNING"));
  const text = (lines: string[]) => `${lines.join("\n")}\n`;

  const unknown = {
    runnerAlreadyRunning: null,
    runnerInstallStarted: null,
    runnerInstallDone: null,
    xcodebuildStarted: null,
    xcodebuildDone: null,
    driverResponded: null,
    flowStarted: null,
    commandsStarted: null,
    commandsFinished: null,
    lastCommandOpen: null,
    furthestStage: null,
  };
  const unavailable = { ...unknown, sessionLog: "unavailable" };
  const missingFlow = { flowDirectory: "missing", flowLog: false, commandsJson: false };
  const unavailableFlow = { flowDirectory: "unavailable", flowLog: null, commandsJson: null };
  const quiet = {
    sessionLog: "complete",
    runnerAlreadyRunning: false,
    driverResponded: false,
    flowStarted: false,
    commandsStarted: 0,
    commandsFinished: 0,
    lastCommandOpen: false,
    ...missingFlow,
  };
  const SESSION = "maestro/tests/2026-11-13_033540";
  const FLOW = "2026-11-13_033540/01-authentication";
  type Paths = { state: string; traces: string; privateDir: string; outside: string };
  type Case = {
    log?: string[] | string | Buffer;
    flow?: string[];
    arrange?: (paths: Paths) => void;
    limits?: Partial<typeof runDeps>;
    exits?: boolean;
    expected: object;
  };
  const cases: Record<string, Case> = {
    "driver install": {
      log: install,
      expected: {
        ...quiet,
        runnerInstallStarted: true,
        runnerInstallDone: false,
        xcodebuildStarted: true,
        xcodebuildDone: false,
        furthestStage: "driver-install",
      },
    },
    "driver channel": {
      log: built,
      expected: { ...quiet, runnerInstallDone: true, xcodebuildDone: true, furthestStage: "driver-channel" },
    },
    "flow setup": {
      log: ready,
      flow: ["logs/maestro.log"],
      expected: {
        sessionLog: "complete",
        driverResponded: true,
        flowStarted: true,
        flowDirectory: "found",
        flowLog: true,
        commandsJson: false,
        commandsStarted: 0,
        commandsFinished: 1,
        lastCommandOpen: false,
        furthestStage: "flow-setup",
      },
    },
    "between commands": {
      log: launched,
      flow: ["logs/maestro.log"],
      expected: { commandsStarted: 1, commandsFinished: 2, lastCommandOpen: false, furthestStage: "between-commands" },
    },
    "inside a command": {
      log: typing,
      flow: ["logs/maestro.log"],
      expected: { commandsStarted: 2, commandsFinished: 2, lastCommandOpen: true, furthestStage: "inside-command" },
    },
    "flow ended": {
      log: failed,
      flow: ["logs/maestro.log", "commands.json"],
      exits: true,
      expected: { commandsJson: true, lastCommandOpen: false, furthestStage: "flow-ended" },
    },
    "missing log": { expected: { ...unknown, ...missingFlow, sessionLog: "missing" } },
    "linked session": {
      arrange: ({ state, outside }) => link(outside, join(state, SESSION)),
      expected: unavailable,
    },
    "linked log": {
      arrange: ({ state, outside }) => link(join(outside, "maestro.log"), join(state, SESSION, "maestro.log")),
      expected: unavailable,
    },
    "dangling session": {
      arrange: ({ state, outside }) => link(join(outside, "missing"), join(state, SESSION)),
      expected: unavailable,
    },
    "dangling log": {
      arrange: ({ state, outside }) => link(join(outside, "missing.log"), join(state, SESSION, "maestro.log")),
      expected: unavailable,
    },
    "linked state ancestor": {
      arrange: ({ state, privateDir }) => {
        const other = join(privateDir, "maestro-state/other-invocation");
        write(join(other, SESSION, "maestro.log"), text(typing));
        link(join(other, "maestro"), join(state, "maestro"));
      },
      expected: unavailable,
    },
    "two sessions": {
      log: typing,
      arrange: ({ state }) => write(join(state, "maestro/tests/2026-11-13_033541/maestro.log"), text(typing)),
      expected: unavailable,
    },
    "unrecognized format": { log: install.map((line) => `[INFO] ${line}`), expected: unavailable },
    "invalid UTF-8": {
      log: Buffer.concat([Buffer.from(text(install)), Buffer.of(0xff, 0xfe), Buffer.from(text([step("Input text RUNNING")]))]),
      expected: unavailable,
    },
    "unterminated record": {
      log: text(install) + record(installer, "[Done] Install XCUITest run"),
      expected: {
        ...unknown,
        sessionLog: "truncated",
        runnerInstallStarted: true,
        xcodebuildStarted: true,
        furthestStage: "driver-install",
      },
    },
    truncated: {
      log: [...install, ...filler, ...built.slice(install.length)],
      limits: { progressLogBytes: Buffer.byteLength(text(install)) },
      expected: {
        ...unknown,
        sessionLog: "truncated",
        runnerInstallStarted: true,
        xcodebuildStarted: true,
        furthestStage: "driver-install",
      },
    },
    "line cap": {
      log: built,
      limits: { progressLogLines: 6 },
      expected: {
        ...unknown,
        sessionLog: "truncated",
        runnerInstallStarted: true,
        xcodebuildStarted: true,
        xcodebuildDone: true,
        furthestStage: "driver-channel",
      },
    },
    "linked flow ancestor": {
      log: ready,
      flow: ["logs/maestro.log"],
      arrange: ({ privateDir }) => {
        renameSync(join(privateDir, "maestro"), join(privateDir, "other-maestro"));
        link(join(privateDir, "other-maestro"), join(privateDir, "maestro"));
      },
      expected: unavailableFlow,
    },
    "linked flow": {
      log: ready,
      arrange: ({ traces, outside }) => link(outside, join(traces, FLOW)),
      expected: { ...unavailableFlow, furthestStage: "flow-setup" },
    },
    "linked flow files": {
      log: ready,
      arrange: ({ traces, outside }) => {
        for (const name of ["logs/maestro.log", "commands.json"]) {
          link(join(outside, "maestro.log"), join(traces, FLOW, name));
        }
      },
      expected: { flowDirectory: "found", flowLog: null, commandsJson: null, furthestStage: "flow-setup" },
    },
  };

  for (const [name, { log, flow = [], arrange, limits, exits = false, expected }] of Object.entries(cases)) {
    Object.assign(runDeps, realRunDeps, limits);
    const root = journeyRoot({ email, password });
    const privateDir = join(root, "private");
    write(join(privateDir, "device.json"), { id: device });
    const outside = join(temp(), "progress-path-sentinel");
    write(join(outside, "maestro.log"), typing.join("\n"));
    const progressFile = join(root, "artifacts/progress/calendar-01-authentication.json");
    const captured: [env: NodeJS.ProcessEnv | undefined, progressFirst: boolean][] = [];
    host.attempt = (command, options) => {
      if (command.includes("hierarchy")) captured.push([options?.env, existsSync(progressFile)]);
      return { status: 1, stdout: "" };
    };
    const environments: NodeJS.ProcessEnv[] = [];
    runDeps.runMaestro = async (command, env, logFile) => {
      environments.push(env);
      const state = env.XDG_STATE_HOME ?? "";
      const traces = command[command.indexOf("--test-output-dir") + 1];
      if (log) write(join(state, SESSION, "maestro.log"), Array.isArray(log) ? text(log) : log);
      if (log) mkdirSync(join(traces, dirname(FLOW)));
      for (const file of flow) write(join(traces, FLOW, file), `${password} ${email}`);
      arrange?.({ state, traces, privateDir, outside });
      write(logFile, `${password} ${device}`);
      if (!exits) throw new MaestroTimeoutError();
      return 1;
    };
    const results: JourneyResult[] = [];
    expect(await runJourney("ios", "calendar", "01-authentication.yaml", results)).toBe(false);
    expect(results[0].reason).toBe(exits ? "maestro-failure" : "journey-timeout");
    expect(dirname(environments[0].XDG_STATE_HOME ?? "")).toBe(join(privateDir, "maestro-state"));
    expect(captured).toEqual([[environments[0], true]]);
    const progress = read(progressFile);
    expect({ name, ...progress }).toMatchObject({ name, ...expected });
    expect(Object.keys(progress).sort()).toEqual(Object.keys({ ...unavailable, ...missingFlow }).sort());
    const details = read(join(root, "artifacts/failures/calendar-01-authentication.json"));
    expect(Object.keys(details).sort()).toEqual([...Object.keys(NO_DETAILS), "hierarchySource"].sort());
    const exported = evidence(root);
    for (const secret of [password, email, device, "progress-path-sentinel", "22087", "Create new event", "onl.solace"]) {
      expect(exported).not.toContain(secret);
    }
  }
});

it("only iOS calendar authentication allows extra time for sign-in and driver exit", async () => {
  for (const [platform, app, name, duration, limit] of [
    ["ios", "calendar", "01-authentication", 2100, 2400],
    ["ios", "calendar", "01-authentication", 2401, 2400],
    ["ios", "calendar", "02-calendar-management", 1, 1800],
    ["ios", "mail", "01-unlock-and-draft", 1, 1800],
    ["ios", "mail", "01-authentication", 1, 1800],
    ["android", "calendar", "01-authentication", 1, 600],
  ] as const) {
    journeyRoot();
    const timeouts: number[] = [];
    runDeps.runMaestro = async (_command, _env, log, timeout) => {
      timeouts.push(timeout);
      write(log, "");
      if (duration > timeout) throw new MaestroTimeoutError();
      return 0;
    };
    const passed = duration <= limit;
    const results: JourneyResult[] = [];
    expect(await runJourney(platform, app, `${name}.yaml`, results)).toBe(passed);
    expect(results).toMatchObject([{ passed, reason: passed ? null : "journey-timeout" }]);
    expect(timeouts).toEqual([limit]);
  }
});

it("only iOS journeys get a unique Maestro state and passing journeys export no progress", async () => {
  const inherited = { XDG_STATE_HOME: temp(), MAESTRO_CLI_LOG_PATTERN_FILE: "%msg%n" };
  const root = journeyRoot(FIXTURE, inherited);
  const environments: NodeJS.ProcessEnv[] = [];
  const timeouts: number[] = [];
  runDeps.runMaestro = async (_command, env, log, timeout) => {
    environments.push(env);
    timeouts.push(timeout);
    write(log, "");
    return environments.length === 3 ? 1 : 0;
  };
  const results: JourneyResult[] = [];
  for (const platform of ["ios", "ios", "android"]) await runJourney(platform, "mail", "synthetic.yaml", results);
  const states = environments.slice(0, 2).map(({ XDG_STATE_HOME = "" }) => XDG_STATE_HOME);
  expect(new Set(states).size).toBe(2);
  for (const state of states) {
    expect(dirname(state)).toBe(join(root, "private/maestro-state"));
    expect(statSync(state).isDirectory()).toBe(true);
  }
  expect(environments.map((env) => "MAESTRO_CLI_LOG_PATTERN_FILE" in env)).toEqual([false, false, true]);
  expect(environments[2]).toMatchObject(inherited);
  expect(results.map(({ passed }) => passed)).toEqual([true, true, false]);
  expect(timeouts).toEqual([1800, 1800, 600]);
  expect(existsSync(join(root, "artifacts/progress"))).toBe(false);
});

it("journey output and driver failures stay private but classified", async () => {
  const secrets = "secret-output-sentinel cookie-token-sentinel";
  const timeout = "java.net.SocketTimeoutException";
  const report = (failure: string) => `<testsuite><testcase>${failure}</testcase></testsuite>`;
  type Case = { output: string; reason?: string; junit?: string; trace?: object[]; details?: object };
  const cases: Case[] = [
    { output: "secret-output-sentinel" },
    { output: `${timeout}: ${secrets}`, reason: "driver-timeout", details: { exceptionType: timeout, command: null } },
    {
      output: "1/1 Flow Failed",
      reason: "driver-timeout",
      junit: report(`<failure>${timeout}: ${secrets}</failure>`),
      trace: [entry("FAILED", { inputTextCommand: { text: "secret-output-sentinel" } })],
      details: { exceptionType: timeout, command: "inputText" },
    },
    {
      output: "Flow failed",
      reason: "driver-timeout",
      junit: report(`<error type="${timeout}" message="cookie-token-sentinel" />`),
      details: { exceptionType: timeout, command: null },
    },
    ...DRIVER_FAILURES.map(([marker, reason]) => ({
      output: `${marker}: ${secrets}`,
      reason,
      details: { exceptionType: null, command: null },
    })),
  ];
  for (const { output, reason = null, junit, trace, details } of cases) {
    const root = journeyRoot({ ...FIXTURE, password: "secret-output-sentinel" });
    const { commands } = stubDevice();
    runDeps.runMaestro = async (command, _env, log) => {
      write(log, output);
      if (junit) write(command[command.indexOf("--output") + 1], junit);
      if (trace) write(join(root, "private/maestro/mail-synthetic/commands.json"), trace);
      return reason ? 1 : 0;
    };
    const results: JourneyResult[] = [];
    expect(await runJourney("ios", "mail", "synthetic.yaml", results)).toBe(reason === null);
    expect(results[0].reason).toBe(reason);
    expect(commands.filter((command) => command.includes("screenshot")).length).toBe(reason ? 1 : 0);
    expect(commands.filter((command) => command.includes("log")).length).toBe(reason ? 1 : 0);
    expect(readFileSync(join(root, "private/mail-synthetic.log"), "utf8")).toBe(output);
    const failure = join(root, "artifacts/failures/mail-synthetic.json");
    if (details) expect(read(failure)).toMatchObject({ exitCode: 1, ...details });
    else expect(existsSync(failure)).toBe(false);
    expect(evidence(root)).not.toMatch(/secret-output-sentinel|cookie-token-sentinel/);
  }
});

it("a failed journey never replays and keeps its first-attempt evidence", async () => {
  const unreachable = "maestro.DeviceUnreachableException: Device became unreachable during viewHierarchy";
  for (const [platform, output, reason] of [
    ["ios", unreachable, "driver-connection"],
    ["ios", `java.net.SocketTimeoutException\n${unreachable}`, "driver-connection"],
    ["ios", "Assertion is false: sign-in-email is visible", "assertion"],
    ["android", unreachable, "driver-connection"],
  ]) {
    const root = journeyRoot();
    const screenshot = join(root, "private/maestro/mail-synthetic/first-attempt.png");
    let runs = 0;
    runDeps.runMaestro = async (command, _env, log) => {
      const attempt = ["first-attempt", "replay"][runs++];
      write(screenshot, `${attempt}-sentinel`);
      write(command[command.indexOf("--output") + 1], `<testsuites><testsuite name="${attempt}-report"/></testsuites>`);
      write(log, `${attempt}-sentinel\n${output}`);
      return attempt === "replay" ? 0 : 1;
    };
    const results: JourneyResult[] = [];
    expect(await runJourney(platform, "mail", "synthetic.yaml", results)).toBe(false);
    expect(runs).toBe(1);
    expect(results).toMatchObject([{ passed: false, reason }]);
    expect(readFileSync(screenshot, "utf8")).toBe("first-attempt-sentinel");
    expect(readFileSync(join(root, "private/mail-synthetic.log"), "utf8")).toContain("first-attempt-sentinel");
    expect(readFileSync(join(root, "private/mail-synthetic.xml"), "utf8")).toContain("first-attempt-report");
    expect(read(join(root, "artifacts/failures/mail-synthetic.json")).reason).toBe(reason);
  }
});

it("Android journeys start only when the API and both port mappings are reachable", async () => {
  type Case = {
    mapped?: number[];
    mappable?: boolean;
    backend?: boolean;
    healthy?: boolean;
    state?: string;
    backendExpected?: boolean;
    reason?: string;
    connectivity?: object;
  };
  const cases: Record<string, Case> = {
    ready: {},
    "API mapping restored": { mapped: [59000] },
    "mapping cannot be restored": {
      mapped: [],
      mappable: false,
      reason: "device-forwarding-missing",
      connectivity: { reverse: { "4001": false, "59000": false } },
    },
    "backend process gone": { backend: false, reason: "backend-unavailable", connectivity: { backendAlive: false } },
    "API not answering": { healthy: false, reason: "backend-unavailable", connectivity: { hostHealthy: false } },
    "device offline": { state: "offline", reason: "device-unavailable", connectivity: { deviceState: "offline" } },
    "device state unrecognised": {
      state: "private-adb-sentinel",
      reason: "device-unavailable",
      connectivity: { deviceState: "unknown" },
    },
    "backend suspended on purpose": { healthy: false, backendExpected: false },
  };
  for (const testCase of Object.values(cases)) {
    const { mapped = [4001, 59000], backend = true, healthy = true, backendExpected = true, reason = null } = testCase;
    const root = journeyRoot();
    const { commands } = stubDevice({ ...testCase, mapped });
    host.processArguments = () => (backend ? "xtask e2e serve" : "private-adb-sentinel");
    host.waitUrl = async () => {
      commands.push(["health"]);
      if (!healthy) throw new Error("private-response-sentinel");
    };
    runDeps.runMaestro = async (command, _env, log) => {
      commands.push([...command]);
      write(log, "1/1 Flow Passed");
      return 0;
    };
    const results: JourneyResult[] = [];
    expect(await runJourney("android", "calendar", "synthetic.yaml", results, backendExpected)).toBe(reason === null);
    expect(results[0].reason).toBe(reason);
    expect(commands.some(([tool]) => tool === "health")).toBe(backendExpected);
    // A journey that starts does so once, after every check and repair.
    expect(commands.findIndex(([tool]) => tool === "synthetic-maestro")).toBe(reason ? -1 : commands.length - 1);
    const missing = [4001, 59000].filter((port) => !mapped.includes(port));
    const repairs = commands.filter(([, , , action, argument]) => action === "reverse" && argument !== "--list");
    expect(repairs.map((command) => command.slice(4))).toEqual(missing.map((port) => [`tcp:${port}`, `tcp:${port}`]));
    expect(results[0].deviceForwardingRestored).toBe(missing.length > 0 && !reason ? true : undefined);
    const failure = join(root, "artifacts/failures/calendar-synthetic.json");
    if (reason) {
      const connectivity = { ...ANDROID_READY, ...testCase.connectivity, reverseRestored: false };
      expect(read(failure)).toEqual({ ...NO_DETAILS, reason, hierarchySource: null, connectivity });
      expect(commands.some((command) => command.includes("screencap") || command.includes("hierarchy"))).toBe(false);
    } else {
      expect(existsSync(failure)).toBe(false);
    }
    expect(evidence(root)).not.toMatch(/private-adb-sentinel|private-response-sentinel/);
  }
});

it("failed Android journey records connectivity without repairing it and iOS is left alone", async () => {
  for (const platform of ["android", "ios"]) {
    const root = journeyRoot();
    const { commands, ports } = stubDevice();
    host.processArguments = () => {
      commands.push(["ps"]);
      return "xtask e2e serve";
    };
    host.waitUrl = async () => void commands.push(["health"]);
    runDeps.runMaestro = async (_command, _env, log) => {
      ports.delete(4001);
      write(log, "Assertion is false: sign-in-email is visible");
      return 1;
    };
    expect(await runJourney(platform, "calendar", "synthetic.yaml", [])).toBe(false);
    const details = read(join(root, "artifacts/failures/calendar-synthetic.json"));
    expect(details.reason).toBe("assertion");
    if (platform === "ios") {
      expect("connectivity" in details).toBe(false);
      expect(commands.some(([tool]) => ["adb", "ps", "health"].includes(tool))).toBe(false);
    } else {
      expect(details.connectivity).toEqual({ ...ANDROID_READY, reverse: { "4001": false, "59000": true } });
      expect(commands.some(([, , , action, argument]) => action === "reverse" && argument !== "--list")).toBe(false);
    }
  }
});

it("failure hierarchies preserve selectors and states without credentials", () => {
  const fixture = {
    email: "journey@solace.test",
    password: "private-password-sentinel",
    peerEmail: "peer-private-sentinel@solace.test",
    peerPassword: "peer-private-sentinel",
  };
  const tree = {
    attributes: { text: "Maestro folder", value: fixture.email, sessionCookie: "private-cookie-sentinel" },
    selected: true,
    checked: false,
    children: [
      {
        attributes: { "resource-id": "sign-in-password", value: fixture.password, text: "another-private-value" },
        children: [{ attributes: { text: "nested-private-value" } }],
      },
      { attributes: { className: "SecureTextField", value: "private-secure-field-value" } },
      { attributes: { text: fixture.peerEmail, value: fixture.peerPassword } },
    ],
  };
  expect(sanitizedHierarchy(tree, fixture)).toEqual({
    attributes: { text: "Maestro folder", value: "[redacted]" },
    checked: false,
    selected: true,
    children: [
      { attributes: { "resource-id": "sign-in-password" }, children: [{ attributes: {}, children: [] }] },
      { attributes: { className: "SecureTextField" }, children: [] },
      { attributes: { text: "[redacted]", value: "[redacted]" }, children: [] },
    ],
  });
});

it("iOS driver is reinstalled between journeys and peer credentials stay private", async () => {
  const fixture = {
    email: "journey@solace.test",
    password: "primary-private-sentinel",
    peerEmail: "peer-private-sentinel@solace.test",
    peerPassword: "peer-private-sentinel",
  };
  for (const platform of ["ios", "android"]) {
    const root = journeyRoot(fixture);
    const commands: (readonly string[])[] = [];
    runDeps.runMaestro = async (command, _env, log) => {
      commands.push(command);
      write(log, "");
      return 0;
    };
    const results: JourneyResult[] = [{ app: "calendar", name: "previous", passed: true, seconds: 1 }];
    expect(await runJourney(platform, "mail", "synthetic.yaml", results)).toBe(true);
    expect(commands[0].includes("--no-reinstall-driver")).toBe(platform === "android");
    expect(commands[0]).toContain(`PEER_EMAIL=${fixture.peerEmail}`);
    expect(commands[0]).toContain(`PEER_PASSWORD=${fixture.peerPassword}`);
    expect(evidence(root)).not.toContain("private-sentinel");
  }
});

it("failure metadata rejects unknown commands and external trace links", () => {
  const root = temp();
  const log = join(root, "log.txt");
  const report = join(root, "report.xml");
  const traces = join(root, "traces");
  write(log, "Unrecognized failure");
  write(report, "<invalid");
  write(join(traces, "commands.json"), [entry("FAILED", { "secret-output-sentinel": { text: "private-cookie-sentinel" } })]);
  expect(failureDetails(log, report, traces, "maestro-failure")).toEqual({
    ...NO_DETAILS,
    reason: "maestro-failure",
    command: "other",
    step: 1,
  });
  rmSync(join(traces, "commands.json"));
  write(join(root, "outside.json"), [entry("FAILED", { inputText: {} })]);
  link(join(root, "outside.json"), join(traces, "commands.json"));
  expect(failureDetails(log, report, traces, "maestro-failure").command).toBeNull();
});

it("missing explicit test environment cannot create a runtime", () => {
  clearEnvironment();
  expect(() => directory()).toThrow(/isolated/);
});

it("evidence excludes raw traces, credentials, and symlink targets", () => {
  const root = isolate();
  const privateDir = join(root, "private");
  write(join(privateDir, "maestro/case/failure.png"), "synthetic screenshot");
  write(join(privateDir, "maestro/case/commands.json"), "inputText: production-secret-sentinel");
  write(join(privateDir, "credentials.png"), "production-secret-sentinel");
  link(join(privateDir, "credentials.png"), join(privateDir, "maestro/case/linked.png"));
  publish([{ app: "calendar", name: "calendar-crud", passed: false, seconds: 1 }]);
  expect(existsSync(join(root, "artifacts/screenshots/case/failure.png"))).toBe(true);
  expect(evidence(root)).not.toMatch(/production-secret-sentinel|commands\.json|linked\.png/);
  expect(readFileSync(join(root, "artifacts/junit.xml"), "utf8")).toContain('failures="1"');
});

it("a symlinked trace directory cannot publish external files", () => {
  const root = isolate();
  const unrelated = temp();
  write(join(unrelated, "secret.png"), "production-secret-sentinel");
  link(unrelated, join(root, "private/maestro"));
  publish([]);
  expect(existsSync(join(root, "artifacts/screenshots"))).toBe(false);
});

it("app transfer preserves executable bits and internal framework links", () => {
  const root = isolate();
  const source = temp();
  const binary = join(source, "calendar.app/calendar");
  const versions = "calendar.app/Frameworks/Fixture.framework/Versions";
  write(join(source, versions, "A/Fixture"), "synthetic framework");
  link("A", join(source, versions, "Current"));
  write(binary, "synthetic executable");
  chmodSync(binary, 0o755);
  mkdirSync(join(source, "mail.app"));
  const archives = join(root, "private/binary-archives");
  mkdirSync(archives);
  expect(spawnSync("tar", ["-C", source, "-czf", join(archives, "apps.tar.gz"), "."]).status).toBe(0);
  restoreBinaries("ios");
  const restored = join(root, "binaries");
  expect(statSync(join(restored, "calendar.app/calendar")).mode & 0o100).toBe(0o100);
  expect(lstatSync(join(restored, versions, "Current")).isSymbolicLink()).toBe(true);
  expect(readFileSync(join(restored, versions, "Current/Fixture"), "utf8")).toBe("synthetic framework");
});

it("an archive cannot write outside its destination", () => {
  const root = temp();
  const archive = join(root, "escape.tar");
  const source = join(root, "source");
  const escaped = join(root, "escape");
  mkdirSync(source);
  write(escaped, "synthetic");
  expect(spawnSync("tar", ["-Pcf", archive, "../escape"], { cwd: source }).status).toBe(0);
  rmSync(escaped);
  expect(() => extract(archive, join(root, "target"))).toThrow(/Unsafe archive path/);
  expect(existsSync(escaped)).toBe(false);
});
