/** Execute native Maestro user journeys, classify failures and publish privacy-safe evidence. */
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { stripVTControlCharacters } from "node:util";

import { APPS, type AppName, backendPid, directory, glob, host, isRecord, isWithinDirectory, REPO } from "./common.ts";
import { adbTool, type ConnectivityStatus, observe, prepare, restoreForwarding } from "./connectivity.ts";
import { finishDevice, startDevice } from "./device.ts";
import { serveApi, startServices, stopServices, waitApi } from "./services.ts";

export const CALENDAR_START = ["01-authentication", "02-calendar-management"];
const CONVERSATION_JOURNEYS = ["07-conversation-first-message", "08-conversation-replies", "09-conversation-reader"];
// These failures mean the device, its driver or the test API broke, which says nothing about the apps.
const INFRASTRUCTURE_FAILURES = ["driver-connection", "driver-timeout", "device-unavailable", "device-forwarding-missing", "backend-unavailable"];
type Step = [app: AppName, name: string];
type Shard = { steps: Step[]; verify: "calendar" | "mail" | "smoke" };
const SIGN_IN: Step = ["calendar", "smoke/01-authentication"];
const EVENTS: Step[] = [SIGN_IN, ["calendar", "03-events"]];
const MAIL: Step[] = [["mail", "01-unlock-and-draft"]];
const mail = (...names: string[]): Step[] => names.map((name) => ["mail", name]);
// Each shard runs in its own job against fresh accounts; every journey in it needs the state the ones before it left.
export const SHARDS: Record<"smoke" | "full", Record<string, Shard>> = {
  smoke: {
    calendar: { steps: [SIGN_IN, ["calendar", "smoke/03-events"]], verify: "calendar" },
    mail: { steps: [...MAIL, ...mail("07-conversation-first-message")], verify: "mail" },
    reader: { steps: [...MAIL, ...mail("smoke/02-delivery-and-reader", "sign-out")], verify: "smoke" },
  },
  full: {
    authentication: { steps: [...CALENDAR_START, "10-sign-up"].map((name) => ["calendar", name]), verify: "smoke" },
    views: { steps: [...EVENTS, ["calendar", "04-views-and-drawers"], ["calendar", "09-lists"]], verify: "calendar" },
    recurring: { steps: [...EVENTS, ["calendar", "05-recurring-events"], ["calendar", "08-timed-event"], ["calendar", "11-timeline"]], verify: "calendar" },
    categories: { steps: [...EVENTS, ["calendar", "06-categories"]], verify: "calendar" },
    mailboxes: {
      steps: [...MAIL, ...mail("02-delivery-and-reader", "03-mailboxes-and-settings", "04-mailboxes-and-labels", "06-message-actions")],
      verify: "smoke",
    },
    attachments: { steps: [...MAIL, ...mail("05-attachments-and-filters")], verify: "smoke" },
    offline: { steps: [...MAIL, ...mail("02-delivery-and-reader", "offline", "../common/online-recovery", "sign-out")], verify: "smoke" },
    conversation: { steps: [...MAIL, ...mail(...CONVERSATION_JOURNEYS)], verify: "mail" },
  },
};
// macOS runs five jobs at once and each iOS shard spends minutes on setup, so full iOS runs in four longer shards that keep the old order.
export const IOS_FULL: Record<string, Shard> = {
  authentication: { steps: [...CALENDAR_START, "03-events", "04-views-and-drawers", "09-lists", "10-sign-up"].map((name) => ["calendar", name]), verify: "calendar" },
  recurring: { steps: [...EVENTS, ...["05-recurring-events", "06-categories", "08-timed-event", "11-timeline"].map((name): Step => ["calendar", name])], verify: "calendar" },
  mailboxes: {
    steps: [...MAIL, ...mail("02-delivery-and-reader", "03-mailboxes-and-settings", "04-mailboxes-and-labels", "05-attachments-and-filters", "06-message-actions")],
    verify: "smoke",
  },
  conversation: {
    steps: [...MAIL, ...mail("02-delivery-and-reader", "offline", "../common/online-recovery", ...CONVERSATION_JOURNEYS, "sign-out")],
    verify: "mail",
  },
};

export function shardsFor(platform: string, profile: "smoke" | "full"): Record<string, Shard> {
  return platform === "ios" && profile === "full" ? IOS_FULL : SHARDS[profile];
}
// The first kind with a marker in the failure output decides.
const FAILURE_MARKERS: [kind: string, ...markers: string[]][] = [
  ["app-crash", "AppCrash"],
  ["driver-connection", "DeviceUnreachableException"],
  ["app-main-thread-busy", "process main thread busy", "Your app is doing heavy work on the main/UI thread"],
  ["ax-query-timeout", "Timed out while evaluating UI query", "Your app screen might be too complex"],
  ["app-not-running", "the app is not running", "The app is not running", "App not running during"],
  ["driver-ax-error", "kAXError", "failed, because of unknown reason"],
  ["driver-timeout", "TimeoutException", "DEADLINE_EXCEEDED", "OperationTimeout", "Maestro driver timed out"],
  ["driver-connection", "Connection refused", "Failed to connect to", "UNAVAILABLE: io exception", "DeviceServerDiedException"],
  ["assertion", "Assertion is false"],
  ["selector", "Element not found", "No visible element found"],
];
// Maestro 2.12.0's iOS driver startup and per-call timeout classes, as whole tokens: a longer identifier, nested class or enclosing package is a different class.
const STARTUP_TIMEOUT = /(?<![\w$.])xcuitest\.installer\.LocalXCTestInstaller\$IOSDriverTimeoutException(?![\w$]|\.[\w$])/;
const CALL_TIMEOUT = /(?<![\w$.])maestro\.MaestroException\$DriverTimeout(?![\w$]|\.[\w$])/;
// It truncates nested classes (MaestroException$DriverTimeout) and skips the xcuitest package, so the known timeouts are tried first.
const EXCEPTION = /\b(?:maestro|java|javax|io|org|com|kotlin)\.(?:[A-Za-z_$][\w$]*\.)*[A-Za-z_$][\w$]*(?:Exception|Error)\b/;
// The fixed call names Maestro's DriverTimeout message can carry.
const DRIVER_CALLS =
  /^(?:deviceInfo|eraseText|inputText|isDarkModeEnabled|isKeyboardVisible|isScreenStatic|longPress|pressKey|setDarkMode|setLocation|setOrientation|setPermissions|snapshot|swipe|takeScreenshot|tap)$/;
const COMMANDS =
  /^(?:launchApp|clearState|tapOnElement|inputText|eraseText|pressKey|assertCondition|scrollUntilVisible|waitForAnimationToEnd|takeScreenshot|swipe|hideKeyboard|evalScript)$/;
const ASSERTION_TARGETS = [
  ["(q|Q)", "software-keyboard"],
  ["sign-in-email", "sign-in-email"],
  ["Welcome back", "sign-in-screen"],
];
// Maestro 2.12.0 flushes its session log per record (`HH:mm:ss.SSS [LEVEL] logger.method: message`); its loggers and markers are fixed in its source.
const LOG_RECORD = /^\d\d:\d\d:\d\d\.\d{3} \[ *[A-Z]+\] (\S+)\.[^.\s:]+: (.*)/s;
const MAX_TRACE_BYTES = 8 * 1024 * 1024;

export class MaestroTimeoutError extends Error {}
export class MaestroInterruptedError extends Error {}
export class JourneyAbortError extends Error {}

type Json = Record<string, unknown>;

export type JourneyResult = {
  app: string;
  name: string;
  passed: boolean;
  seconds: number;
  reason?: string | null;
  deviceForwardingRestored?: boolean;
};

const NO_DETAILS = {
  reason: null as string | null,
  exceptionType: null as string | null,
  command: null as string | null,
  step: null as number | null,
  assertionTarget: null as string | null,
  exitCode: null as number | null,
  commandDurationMs: null as number | null,
  msSincePreviousTap: null as number | null,
  commandTimeoutMs: null as number | null,
  driverTimeoutKind: null as string | null,
  driverTimeoutCall: null as string | null,
};
type FailureDetails = typeof NO_DETAILS & { hierarchySource?: string | null; connectivity?: ConnectivityStatus | null };

/** Replaced in tests. */
export const runDeps = {
  scenarios: join(REPO, "e2e/native"),
  progressLogBytes: 16 * 1024 * 1024,
  progressLogLines: 400_000,
  runMaestro,
  runJourney,
  nativeTimings,
  resetEnvironment,
};

/** Reads a nested property of JSON that cannot be trusted to have any shape. */
function at(value: unknown, ...path: string[]): unknown {
  return path.reduce((node, key) => (isRecord(node) ? node[key] : undefined), value);
}

/** Only small non-negative integers leave a trace: a duration of at most twenty minutes or a step number. */
function bounded(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 1_200_000 ? value : null;
}

function readOptional(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2));
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

export function mailHttpFailures(content: string): { operation: string; statusCode: number }[] {
  const events = content.split("Mail API request failed").slice(1, 51);
  return events.flatMap((event) => {
    const start = event.slice(0, 500);
    const operation = /["']?operation["']?\s*:\s*["'](config|account-status|bootstrap|append-encryption|vault-backup|directory|token)["']/.exec(start);
    const status = /["']?statusCode["']?\s*:\s*([1-5]\d\d)\b/.exec(start);
    return operation && status ? [{ operation: operation[1], statusCode: Number(status[1]) }] : [];
  });
}

export function captureMailHttpFailures(platform: string, device: string, target: string): void {
  const query = ["--info", "--style", "json", "--last", "15m", "--predicate", 'eventMessage CONTAINS "Mail API request failed"'];
  const command =
    platform === "ios"
      ? ["xcrun", "simctl", "spawn", device, "log", "show", ...query]
      : [adbTool(), "-s", device, "logcat", "-d", "-t", "1000", "ReactNativeJS:W", "*:S"];
  const result = { available: false, failures: [] as ReturnType<typeof mailHttpFailures> };
  const { status, stdout } = host.attempt(command, { timeout: 20_000 });
  try {
    if (status === 0) {
      const messages: unknown[] = platform === "ios" ? JSON.parse(stdout).map((event: unknown) => at(event, "eventMessage")) : [stdout];
      result.failures = mailHttpFailures(messages.join("\n"));
      result.available = true;
    }
  } catch {
    // Device logs are optional evidence, so an unreadable one only counts as unavailable.
  }
  writeJson(target, result);
}

function maestroEnvironment(): NodeJS.ProcessEnv {
  const home = join(directory(), "private/maestro-home");
  mkdirSync(home, { recursive: true });
  const options = `${process.env.JAVA_TOOL_OPTIONS ?? ""} -Duser.home="${home}"`.trim();
  return { ...process.env, MAESTRO_CLI_NO_ANALYTICS: "1", JAVA_TOOL_OPTIONS: options };
}

function agendaAnchor(fixture: string): Date {
  return new Date(statSync(fixture).mtimeMs - 7 * 86_400_000);
}

/** The day as Calendar's month view names it to a screen reader. */
export function agendaAnchorDay(fixture: string): string {
  const part = (options: Intl.DateTimeFormatOptions) => agendaAnchor(fixture).toLocaleDateString("en-US", { ...options, timeZone: "UTC" });
  return `${part({ weekday: "long" })} ${part({ day: "numeric" })} ${part({ month: "long" })}`;
}

export function agendaAnchorLabel(fixture: string): string {
  return agendaAnchor(fixture).toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" });
}

function failureContent(log: string, report: string | null): string {
  const xml = report ? readOptional(report) : "";
  const failures = [...xml.matchAll(/<(failure|error)\b[^>]*?(?:\/>|>.*?<\/\1>)/gs)].reverse();
  return [...failures.map(([element]) => element), readFileSync(log, "utf8")].map((text) => text.slice(-32_768)).join("\n");
}

export function failureKind(log: string, report: string | null = null): string {
  const content = failureContent(log, report);
  const match = FAILURE_MARKERS.find(([, ...markers]) => markers.some((marker) => content.includes(marker)));
  return match?.[0] ?? "maestro-failure";
}

/** Parses JSON that Maestro wrote; null for links, oversized files, paths that leave the folder and invalid content. */
function readTrace(folder: string, path: string): unknown {
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const info = fstatSync(fd);
      const contained = isWithinDirectory(realpathSync(folder), realpathSync(path));
      return contained && info.isFile() && info.size <= MAX_TRACE_BYTES ? JSON.parse(readFileSync(fd, "utf8")) : null;
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

function traceEntries(traces: string): [source: string, entries: unknown[]][] {
  const sources = isLink(traces) ? [] : glob("**/commands.json", traces);
  return sources.flatMap((source) => {
    const entries = readTrace(traces, source);
    return Array.isArray(entries) ? [[source, entries]] : [];
  });
}

export function collectReaderTimings(traces: string) {
  const observed = new Set<string>();
  const measurements: { opening: number; tapToBodyMs: number; bodyAssertionMs: number; bodyWaitBudgetMs: number }[] = [];
  for (const [, entries] of traceEntries(traces)) {
    let tap: number | null = null;
    for (const entry of entries) {
      const timestamp = timestampOf(entry);
      const duration = bounded(at(entry, "metadata", "duration"));
      if (at(entry, "metadata", "status") !== "COMPLETED" || timestamp === null || duration === null) continue;
      const command = at(entry, "metadata", "evaluatedCommand") ?? at(entry, "command");
      if (at(command, "tapOnElement") !== undefined) tap = timestamp;
      const assertion = at(command, "assertConditionCommand");
      const visible = at(assertion, "condition", "visible");
      const expanded = at(assertion, "label") === "Wait for the expanded message body" || at(visible, "idRegex") === "mail-message-text";
      const budget = at(assertion, "timeout");
      if (visible === undefined || !expanded || (budget !== "5000" && budget !== "10000") || tap === null) continue;
      const opening = bounded(timestamp + duration - tap);
      const key = `${timestamp} ${duration}`;
      if (opening === null || observed.has(key)) continue;
      observed.add(key);
      measurements.push({
        opening: measurements.length + 1,
        tapToBodyMs: opening,
        bodyAssertionMs: duration,
        bodyWaitBudgetMs: Number(budget),
      });
    }
  }
  return measurements;
}

function collectReaderDocumentTimings(traces: string) {
  const observed = new Set<string>();
  const measurements: { document: number; status: "completed" | "failed"; tapToReadyMs: number | null; readyAssertionMs: number; readyWaitBudgetMs: number }[] = [];
  for (const [, entries] of traceEntries(traces)) {
    let tap: number | null = null;
    for (const entry of entries) {
      const timestamp = timestampOf(entry);
      const duration = bounded(at(entry, "metadata", "duration"));
      const status = at(entry, "metadata", "status");
      if (timestamp === null || duration === null) continue;
      const command = at(entry, "metadata", "evaluatedCommand") ?? at(entry, "command");
      if (status === "COMPLETED" && at(command, "tapOnElement") !== undefined) tap = timestamp;
      const assertion = at(command, "assertConditionCommand");
      if (at(assertion, "label") !== "Wait for the current HTML document" || at(assertion, "condition", "visible", "idRegex") !== "mail-html-body-ready" || at(assertion, "timeout") !== "10000") continue;
      if (status !== "COMPLETED" && status !== "FAILED") continue;
      const key = `${timestamp} ${duration} ${status}`;
      if (observed.has(key)) continue;
      observed.add(key);
      measurements.push({
        document: measurements.length + 1,
        status: status === "COMPLETED" ? "completed" : "failed",
        tapToReadyMs: status === "COMPLETED" && tap !== null ? bounded(timestamp + duration - tap) : null,
        readyAssertionMs: duration,
        readyWaitBudgetMs: 10000,
      });
    }
  }
  return measurements;
}

function timestampOf(entry: unknown): number | null {
  const timestamp = at(entry, "metadata", "timestamp");
  return typeof timestamp === "number" && Number.isInteger(timestamp) && timestamp > 0 ? timestamp : null;
}

type FailedStep = {
  source: string;
  step: number;
  kind: string;
  command: Json;
  evaluated: unknown;
  duration: number | null;
  gap: number | null;
};

function failedTraceStep(traces: string): FailedStep | null {
  let failed: FailedStep | null = null;
  for (const [source, entries] of traceEntries(traces)) {
    let tapFinished: number | null = null;
    for (const [index, entry] of entries.entries()) {
      const command = at(entry, "command");
      const status = at(entry, "metadata", "status");
      if (!isRecord(command)) continue;
      const kinds = Object.keys(command).map((key) => key.replace(/Command$/, ""));
      const timestamp = timestampOf(entry);
      const duration = bounded(at(entry, "metadata", "duration"));
      if (status === "COMPLETED" && kinds.includes("tapOnElement")) {
        tapFinished = timestamp === null || duration === null ? null : timestamp + duration;
      }
      const [kind] = kinds;
      if (status !== "FAILED" || kind === undefined || ["runFlow", "repeat", "retry"].includes(kind)) continue;
      const step = (bounded(at(entry, "metadata", "sequenceNumber")) ?? index) + 1;
      if (failed && step < failed.step) continue;
      const gap = timestamp === null || tapFinished === null ? null : bounded(timestamp - tapFinished);
      failed = { source, step, kind, command, evaluated: at(entry, "metadata", "evaluatedCommand") ?? command, duration, gap };
    }
  }
  return failed;
}

function driverTimeout(content: string, reason: string | null): [kind: string | null, call: string | null] {
  if (reason !== "driver-timeout") return [null, null];
  if (STARTUP_TIMEOUT.test(content) || content.includes("iOS driver not ready in time")) return ["startup", null];
  const call = /Maestro driver timed out during (\S{1,64}) call(?![\w$])/.exec(content)?.[1];
  if (!call && !CALL_TIMEOUT.test(content)) return ["other", null];
  return ["call", call && DRIVER_CALLS.test(call) ? call : "other"];
}

/** Everything here is a fixed label, a class name or a bounded number; no selector, text or value is exported. */
export function failureDetails(
  log: string,
  report: string | null,
  traces: string,
  reason: string | null,
  exitCode: number | null = null,
): FailureDetails {
  const content = failureContent(log, report);
  const exception = STARTUP_TIMEOUT.exec(content) ?? CALL_TIMEOUT.exec(content) ?? EXCEPTION.exec(content);
  const [driverTimeoutKind, driverTimeoutCall] = driverTimeout(content, reason);
  const exceptionType = exception?.[0].slice(0, 200) ?? null;
  const details = { ...NO_DETAILS, reason, exceptionType, exitCode, driverTimeoutKind, driverTimeoutCall };
  const failed = failedTraceStep(traces);
  if (!failed) return details;
  details.command = COMMANDS.test(failed.kind) ? failed.kind : "other";
  details.step = failed.step;
  details.commandDurationMs = failed.duration;
  details.msSincePreviousTap = failed.gap;
  const assertion = failed.command.assertConditionCommand ?? failed.command.assertCondition;
  if (failed.kind !== "assertCondition" || !isRecord(assertion)) return details;
  const encoded = JSON.stringify(assertion);
  details.assertionTarget = ASSERTION_TARGETS.find(([selector]) => encoded.includes(selector))?.[1] ?? null;
  const timeout = at(failed.evaluated, "assertConditionCommand", "timeout") ?? at(failed.evaluated, "assertCondition", "timeout");
  details.commandTimeoutMs = bounded(typeof timeout === "string" && /^\d{1,7}$/.test(timeout) ? Number(timeout) : timeout);
  return details;
}

type NativeTimings = {
  commandSource: "available" | "unavailable";
  submit: {
    operation: "invalid-sign-in-enter";
    durationMs: number;
    conditionStartAfterEndMs: number;
  } | null;
  condition: {
    operation: "invalid-credentials-wait";
    durationMs: number;
    budgetMs: number;
    outcome: "completed" | "failed";
  } | null;
  capture: {
    operation: "invalid-credentials-error";
    source: "failure-capture";
    present: boolean;
  } | null;
  lifecycle: { operation: "maestro-command-span"; durationMs: number } | null;
  apiRequestTiming: "unavailable";
  errorAppearanceTiming: "unavailable";
  selectorPollTiming: "unavailable";
  mailFailureTiming: "unavailable";
};

function unavailableTimings(): NativeTimings {
  return {
    commandSource: "unavailable",
    submit: null,
    condition: null,
    capture: null,
    lifecycle: null,
    apiRequestTiming: "unavailable",
    errorAppearanceTiming: "unavailable",
    selectorPollTiming: "unavailable",
    mailFailureTiming: "unavailable",
  };
}

function captureErrorPresence(flow: string, step: number): boolean | null {
  const prefix = join(flow, `screen-hierarchy/step-${String(step).padStart(3, "0")}`);
  const files = [...new Set([`${prefix}.json`, ...glob(`${basename(prefix)}-*.json`, dirname(prefix))])].filter(
    (path) => existsSync(path),
  );
  const root = join(directory(), "private");
  if (files.length !== 1 || linked(files[0], root)) return null;
  const nodes: unknown[] = [readTrace(flow, files[0])];
  let present = false;
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index];
    if (!isRecord(node) || (!isRecord(node.attributes) && !Array.isArray(node.children)) || nodes.length > 4096)
      return null;
    const attributes = isRecord(node.attributes) ? node.attributes : {};
    // Secure fields must never become evidence of an error, even if their input happens to match the error words.
    if (
      /true|1/i.test(String(attributes.password ?? "")) ||
      /password|securetext/i.test(`${attributes["resource-id"]} ${attributes.class} ${attributes.className}`)
    )
      continue;
    present ||= ["text", "title", "accessibilityText", "hintText", "value"].some(
      (key) => typeof attributes[key] === "string" && /(Invalid|invalid|incorrect)/.test(attributes[key]),
    );
    if (node.children !== undefined && !Array.isArray(node.children)) return null;
    if (Array.isArray(node.children)) {
      if (node.children.length > 4096 - nodes.length) return null;
      nodes.push(...node.children);
    }
  }
  return present;
}

/** Command execution and its later failure capture are observations, never API latency or a selector-poll history. */
export function nativeTimings(traces: string, state: string | null): NativeTimings {
  const result = unavailableTimings();
  result.lifecycle = lifecycleTiming(state);
  const root = join(directory(), "private");
  if (linked(traces, root)) return result;
  const files = glob("**/commands.json", traces);
  if (files.length !== 1 || linked(files[0], root)) return result;
  const entries = readTrace(traces, files[0]);
  if (!Array.isArray(entries) || entries.length > 4096) return result;
  const leaves = entries.flatMap((entry, index) => {
    const command = at(entry, "command");
    const keys = isRecord(command) ? Object.keys(command).filter((key) => command[key] !== null) : [];
    if (keys.length === 1 && /^(runFlow|repeat|retry)Command$/.test(keys[0])) return [];
    return [{ entry, index }];
  });
  const candidates = leaves.filter(
    ({ entry }) =>
      isRecord(at(entry, "command", "assertConditionCommand")) &&
      at(
        at(entry, "metadata", "evaluatedCommand") ?? at(entry, "command"),
        "assertConditionCommand",
        "condition",
        "visible",
        "textRegex",
      ) === ".*(Invalid|invalid|incorrect).*",
  );
  if (candidates.length !== 1) return result;
  const target = candidates[0];
  const outcome = at(target.entry, "metadata", "status");
  const sequences = leaves
    .map(({ entry }) => at(entry, "metadata", "sequenceNumber"))
    .filter((value) => value !== undefined);
  if (new Set(sequences).size !== sequences.length || sequences.some((value) => bounded(value) === null)) return result;
  if (
    outcome === "FAILED" &&
    leaves.slice(leaves.indexOf(target) + 1).some(({ entry }) => at(entry, "metadata", "status") === "FAILED")
  )
    return result;
  const start = timestampOf(target.entry);
  const duration = bounded(at(target.entry, "metadata", "duration"));
  const evaluated = at(target.entry, "metadata", "evaluatedCommand") ?? at(target.entry, "command");
  const rawBudget = at(evaluated, "assertConditionCommand", "timeout");
  const budget = bounded(typeof rawBudget === "string" && /^\d{1,7}$/.test(rawBudget) ? Number(rawBudget) : rawBudget);
  if (
    (outcome !== "COMPLETED" && outcome !== "FAILED") ||
    start === null ||
    !Number.isSafeInteger(start) ||
    duration === null ||
    budget === null
  )
    return result;
  result.commandSource = "available";
  result.condition = {
    operation: "invalid-credentials-wait",
    durationMs: duration,
    budgetMs: budget,
    outcome: outcome === "FAILED" ? "failed" : "completed",
  };
  const previous = leaves[leaves.indexOf(target) - 1]?.entry;
  const submitStart = timestampOf(previous);
  const submitDuration = bounded(at(previous, "metadata", "duration"));
  const submitCommand = at(previous, "metadata", "evaluatedCommand") ?? at(previous, "command");
  const gap = submitStart === null || submitDuration === null ? null : bounded(start - submitStart - submitDuration);
  if (
    at(previous, "metadata", "status") === "COMPLETED" &&
    at(submitCommand, "pressKeyCommand", "code") === "ENTER" &&
    submitStart !== null &&
    Number.isSafeInteger(submitStart) &&
    submitDuration !== null &&
    gap !== null
  ) {
    result.submit = {
      operation: "invalid-sign-in-enter",
      durationMs: submitDuration,
      conditionStartAfterEndMs: gap,
    };
  }
  if (outcome === "FAILED") {
    const step = (bounded(at(target.entry, "metadata", "sequenceNumber")) ?? target.index) + 1;
    const present = captureErrorPresence(dirname(files[0]), step);
    if (present !== null)
      result.capture = {
        operation: "invalid-credentials-error",
        source: "failure-capture",
        present,
      };
  }
  return result;
}

function publishNativeTimings(traces: string, state: string | null, name: string): void {
  let evidence = unavailableTimings();
  try {
    evidence = runDeps.nativeTimings(traces, state);
  } catch {
    /* Optional evidence cannot change a journey's outcome. */
  }
  try {
    const target = join(directory(), `artifacts/timings/${name}.json`);
    if (!linked(target, directory())) writeJson(target, evidence);
  } catch {
    /* An unavailable evidence destination cannot change a journey's outcome either. */
  }
}

/** Any link below the private root, even one resolving inside it, could point a read at another invocation's files. */
function linked(path: string, root: string): boolean {
  if (path === root) return false;
  return !isWithinDirectory(root, path) || isLink(path) || linked(dirname(path), root);
}

type Found = "found" | "missing" | "unavailable";

/** Exactly one real folder is this invocation's; none is proven absent, and anything else is unknown. */
function onlyDirectory(parent: string, root: string): [path: string | null, found: Found] {
  try {
    if (linked(parent, root)) return [null, "unavailable"];
    const entries = readdirSync(parent, { withFileTypes: true });
    const folders = entries.filter((entry) => entry.isDirectory());
    if (entries.length > 16 || folders.length > 1 || entries.some((entry) => entry.isSymbolicLink())) return [null, "unavailable"];
    return folders.length === 1 ? [join(parent, folders[0].name), "found"] : [null, "missing"];
  } catch (error) {
    return [null, errorCode(error) === "ENOENT" ? "missing" : "unavailable"];
  }
}

function errorCode(error: unknown): unknown {
  return error instanceof Error && "code" in error ? error.code : null;
}

type LogRecord = {
  logger: string;
  message: string;
  last: string;
  clock: number | null;
};

function recordClock(line: string): number | null {
  const parts = line.slice(0, 12).split(/[:.]/).map(Number);
  const [hours, minutes, seconds, millis] = parts;
  return hours < 24 && minutes < 60 && seconds < 60 && millis < 1000
    ? ((hours * 60 + minutes) * 60 + seconds) * 1000 + millis
    : null;
}

function logRecords(path: string, root: string): [status: string, records: LogRecord[]] {
  const limit = runDeps.progressLogBytes;
  const buffer = Buffer.alloc(limit + 1);
  let data: Buffer;
  try {
    if (linked(dirname(path), root)) return ["unavailable", []];
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      if (!fstatSync(fd).isFile()) return ["unavailable", []];
      data = buffer.subarray(0, readSync(fd, buffer));
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    return [errorCode(error) === "ENOENT" ? "missing" : "unavailable", []];
  }
  // A cap or a killed writer can cut the last record, so only whole lines are read and nothing after them is proven absent.
  const end = data.subarray(0, limit).lastIndexOf("\n") + 1;
  let lines: string[];
  try {
    lines = new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(0, end)).split(/\r?\n/).slice(0, -1);
  } catch {
    return ["unavailable", []];
  }
  const records: LogRecord[] = [];
  for (const line of lines.slice(0, runDeps.progressLogLines)) {
    const match = LOG_RECORD.exec(line);
    const previous = records.at(-1);
    if (match) records.push({ logger: match[1], message: match[2], last: line, clock: recordClock(line) });
    // A multi-line message continues its record; the console listener's status word ends its last line.
    else if (previous) previous.last = line;
  }
  // Text without a single recognizable record is an unknown format, not proof that nothing happened.
  if (records.length === 0 && data.toString("latin1").trim()) return ["unavailable", []];
  return [end < data.length || lines.length > runDeps.progressLogLines ? "truncated" : "complete", records];
}

function lifecycleTiming(state: string | null): NativeTimings["lifecycle"] {
  if (!state) return null;
  const root = join(directory(), "private");
  const [session] = onlyDirectory(join(state, "maestro/tests"), root);
  if (!session) return null;
  const [status, records] = logRecords(join(session, "maestro.log"), root);
  if (
    status !== "complete" ||
    records.some(({ clock }, i) => clock === null || (i > 0 && clock < (records[i - 1].clock ?? Infinity)))
  )
    return null;
  if (
    records.filter(
      ({ logger, message }) =>
        logger === "maestro.cli.runner.TestSuiteInteractor" && message.startsWith("Running flow "),
    ).length !== 1
  )
    return null;
  const commands = records.filter(({ logger }) => logger === "maestro.cli.runner.CliConsoleListener");
  const first = commands[0];
  const last = commands.at(-1);
  if (!first?.last.endsWith(" RUNNING") || !last || !/ (COMPLETED|FAILED|SKIPPED|WARNED)$/.test(last.last)) return null;
  const duration = first.clock === null || last.clock === null ? null : bounded(last.clock - first.clock);
  return duration === null ? null : { operation: "maestro-command-span", durationMs: duration };
}

function maestroProgress(state: string, traces: string) {
  const root = join(directory(), "private");
  const [session, sessionFound] = onlyDirectory(join(state, "maestro/tests"), root);
  const [sessionLog, records] = session ? logRecords(join(session, "maestro.log"), root) : [sessionFound, []];
  const complete = sessionLog === "complete";
  // A truncated or unreadable log proves only what it shows, never an absence.
  const seen = (logger: string, marker: string) =>
    records.some((record) => record.logger === logger && record.message.trimStart().startsWith(marker)) || (complete ? false : null);
  const installer = (marker: string) => seen("xcuitest.installer.LocalXCTestInstaller", marker);
  const [run, runFound] = onlyDirectory(traces, root);
  const [flow, flowDirectory] = run ? onlyDirectory(run, root) : [null, runFound];
  const flowFile = (name: string) => {
    if (!flow) return flowDirectory === "missing" ? false : null;
    return linked(join(flow, name), root) ? null : glob(name, flow).length > 0;
  };
  const ends = records.filter(({ logger }) => logger === "maestro.cli.runner.CliConsoleListener").map(({ last }) => last);
  const progress = {
    sessionLog,
    runnerAlreadyRunning: installer("UI Test runner already running, returning"),
    runnerInstallStarted: installer("[Start] Install XCUITest runner on "),
    runnerInstallDone: installer("[Done] Install XCUITest runner on "),
    xcodebuildStarted: installer("[Start] Running XcUITest with `xcodebuild test-without-building`"),
    xcodebuildDone: installer("[Done] Running XcUITest with `xcodebuild test-without-building`"),
    driverResponded: installer("[Done] Perform XCUITest driver status check on "),
    flowStarted: seen("maestro.cli.runner.TestSuiteInteractor", "Running flow "),
    flowDirectory,
    flowLog: flowFile("logs/maestro.log"),
    commandsJson: flowFile("commands.json"),
    commandsStarted: complete ? ends.filter((last) => last.endsWith(" RUNNING")).length : null,
    commandsFinished: complete ? ends.filter((last) => / (?:COMPLETED|FAILED|SKIPPED|WARNED)$/.test(last)).length : null,
    lastCommandOpen: complete ? (ends.at(-1)?.endsWith(" RUNNING") ?? false) : null,
  };
  // The furthest stage the private evidence proves, not where the journey was guaranteed to stop.
  const stages: [stage: string, proven: unknown][] = [
    ["flow-ended", progress.commandsJson],
    ["inside-command", progress.lastCommandOpen],
    ["between-commands", progress.commandsStarted],
    ["flow-setup", progress.flowStarted || flowDirectory === "found"],
    ["driver-channel", progress.runnerAlreadyRunning || progress.runnerInstallDone || progress.xcodebuildDone],
    ["driver-install", progress.runnerInstallStarted],
    ["before-driver", complete],
  ];
  return { ...progress, furthestStage: stages.find(([, proven]) => proven)?.[0] ?? null };
}

export async function runMaestro(
  [file, ...args]: readonly string[],
  env: NodeJS.ProcessEnv,
  logFile: string,
  timeoutSeconds: number,
): Promise<number> {
  const log = openSync(logFile, "w");
  // A new session puts Maestro and its host children, such as xcodebuild, in one group that a timeout or interruption stops together.
  const child = spawn(file, args, { cwd: REPO, env, stdio: ["ignore", log, log], detached: true });
  closeSync(log);
  let stopped: Error | null = null;
  const stop = (error: Error) => {
    stopped = error;
    // Only an unreaped leader still reserves its group id; after a normal wait that id may name an unrelated group.
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // The group has already exited.
    }
  };
  const interrupt = () => stop(new MaestroInterruptedError("Maestro run interrupted"));
  const timer = setTimeout(() => stop(new MaestroTimeoutError("Maestro run timed out")), timeoutSeconds * 1000);
  process.once("SIGINT", interrupt).once("SIGTERM", interrupt);
  try {
    const [code, signal] = (await once(child, "exit")) as [number | null, NodeJS.Signals];
    if (stopped) throw stopped;
    return code ?? 128 + os.constants.signals[signal];
  } finally {
    clearTimeout(timer);
    process.off("SIGINT", interrupt).off("SIGTERM", interrupt);
  }
}

function captureFailureScreenshot(platform: string, device: string, name: string): void {
  const target = join(directory(), `artifacts/screenshots/native/${name}.png`);
  const stderrFile = join(directory(), `private/${name}-native-screenshot.log`);
  mkdirSync(dirname(target), { recursive: true });
  const { status } =
    platform === "ios"
      ? host.attempt(["xcrun", "simctl", "io", device, "screenshot", "--type=png", target], { stderrFile })
      : host.attempt([adbTool(), "-s", device, "exec-out", "screencap", "-p"], { stdoutFile: target, stderrFile });
  if (status === 0) return;
  rmSync(target, { force: true });
  console.log(`Native failure screenshot unavailable: ${name}`);
}

export function sanitizedHierarchy(node: Json, fixture: Json, inheritedHidden = false): Json {
  const attributes = isRecord(node.attributes) ? node.attributes : {};
  const hidden =
    inheritedHidden ||
    /^(true|1)$/.test(String(attributes.password)) ||
    /password/i.test(String(attributes["resource-id"])) ||
    /securetext/i.test(`${attributes.class} ${attributes.className}`);
  const contents = hidden ? [] : ["text", "title", "accessibilityText", "hintText", "value"];
  const secrets = Object.values(fixture).flatMap((value) => (typeof value === "string" && value ? [value] : []));
  const exported: Record<string, string> = {};
  for (const name of ["resource-id", "bounds", "class", "className", ...contents]) {
    const value = attributes[name];
    if (typeof value !== "string") continue;
    exported[name] = secrets.reduce((text, secret) => text.replaceAll(secret, "[redacted]"), value).slice(0, 512);
  }
  const result: Json = { attributes: exported };
  for (const state of ["checked", "selected", "enabled", "focused", "clickable"]) {
    if (typeof node[state] === "boolean") result[state] = node[state];
  }
  const children: unknown[] = Array.isArray(node.children) ? node.children : [];
  result.children = children.filter(isRecord).map((child) => sanitizedHierarchy(child, fixture, hidden));
  return result;
}

function exportHierarchy(name: string, tree: Json, fixture: Json): void {
  writeJson(join(directory(), `artifacts/hierarchy/${name}.json`), sanitizedHierarchy(tree, fixture));
}

export function exportFailedStepHierarchy(traces: string, fixture: Json, name: string): boolean {
  const failed = failedTraceStep(traces);
  if (!failed) return false;
  const flow = dirname(failed.source);
  const file = `screen-hierarchy/step-${String(failed.step).padStart(3, "0")}`;
  const candidates = [join(flow, `${file}.json`), ...glob(`${file}-*.json`, flow)].map((path) => readTrace(flow, path));
  const tree = candidates.filter(isRecord).find(({ attributes, children }) => isRecord(attributes) || Array.isArray(children));
  if (tree) exportHierarchy(name, tree, fixture);
  return tree !== undefined;
}

export function captureFailureHierarchy(tool: string, device: string, fixture: Json, name: string, env: NodeJS.ProcessEnv): boolean {
  const stdoutFile = join(directory(), `private/${name}-hierarchy.json`);
  const stderrFile = join(directory(), `private/${name}-hierarchy.log`);
  const command = [tool, "--device", device, "hierarchy", "--no-reinstall-driver", "--no-ansi"];
  const unavailable = (category: string) => {
    console.log(`Failure hierarchy unavailable (${category}): ${name}`);
    return false;
  };
  const { status, error } = host.attempt(command, { env, timeout: 60_000, stdoutFile, stderrFile });
  if (error) return unavailable(error.code === "ETIMEDOUT" ? "timeout" : "os-error");
  if (status !== 0) return unavailable(`exit-status=${status}`);
  let tree: unknown;
  try {
    tree = JSON.parse(readFileSync(stdoutFile, "utf8"));
  } catch {
    return unavailable("invalid-json");
  }
  if (!isRecord(tree)) return unavailable("invalid-shape");
  exportHierarchy(name, tree, fixture);
  return true;
}

export function publish(results: JourneyResult[], summary = false): void {
  const artifacts = join(directory(), "artifacts");
  const cases = results.map(({ app, name, passed, seconds, reason }) => {
    const message = `Journey failed (${reason ?? "maestro-failure"}); inspect screenshots and hierarchy`;
    const failure = passed ? "" : `<failure message="${Bun.escapeHTML(message)}" />`;
    return `<testcase classname="${Bun.escapeHTML(app)}" name="${Bun.escapeHTML(name)}" time="${seconds}">${failure}</testcase>`;
  });
  const failures = results.filter(({ passed }) => !passed).length;
  const suite = `<testsuite name="Native user journeys" tests="${results.length}" failures="${failures}">${cases.join("")}</testsuite>`;
  writeFileSync(join(artifacts, "junit.xml"), `<?xml version="1.0" encoding="utf-8"?>\n${suite}`);
  writeJson(join(artifacts, "results.json"), { results });
  const raw = join(directory(), "private/maestro");
  for (const source of isLink(raw) ? [] : glob("**/*.png", raw)) {
    const target = join(artifacts, "screenshots", relative(raw, source));
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, target);
  }
  const rows = results.map(({ app, name, passed }) => `| ${app} | ${name} | ${passed ? "PASS" : "FAIL"} |`);
  const table = `${["| App | Journey | Result |", "| --- | --- | --- |", ...rows].join("\n")}\n`;
  writeFileSync(join(artifacts, "summary.md"), table);
  if (summary && process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, table);
}

/** The API's warnings and errors written after `from`; it logs only opaque ids and redacted messages. */
export function apiProblems(path: string, from: number, limit = 40): string[] {
  let text: string;
  try {
    text = stripVTControlCharacters(readFileSync(path).subarray(from).toString("utf8"));
  } catch {
    return [];
  }
  return text.split("\n").filter((line) => /\b(WARN|ERROR)\b/.test(line)).slice(-limit);
}

export async function runJourney(
  platform: string,
  app: AppName,
  flow: string,
  results: JourneyResult[],
  backendExpected = true,
): Promise<boolean> {
  const started = performance.now();
  const journey = basename(flow, ".yaml");
  const name = `${app}-${journey}`;
  const artifact = (path: string) => join(directory(), "artifacts", path);
  const privatePath = (path: string) => join(directory(), "private", path);
  const device: string = JSON.parse(readFileSync(privatePath("device.json"), "utf8")).id;
  const fixtureFile = privatePath("fixture.json");
  const fixture: Record<string, string> = JSON.parse(readFileSync(fixtureFile, "utf8"));
  const tool = readFileSync(privatePath("maestro-path"), "utf8");
  const log = privatePath(`${name}.log`);
  const report = privatePath(`${name}.xml`);
  const traces = privatePath(`maestro/${name}`);
  mkdirSync(traces, { recursive: true });
  const apiLog = privatePath("backend.log");
  const apiLogStart = statSync(apiLog, { throwIfNoEntry: false })?.size ?? 0;
  const variables = {
    APP_ID: `onl.solace.${app}.e2e`,
    HOME_LABEL: app === "calendar" ? "Create new event" : "Compose message",
    SCREENSHOT_DIR: "journey",
    AGENDA_DATE_LABEL: agendaAnchorLabel(fixtureFile),
    AGENDA_DAY: agendaAnchorDay(fixtureFile),
    EMAIL: fixture.email,
    PASSWORD: fixture.password,
    ...("peerEmail" in fixture && { PEER_EMAIL: fixture.peerEmail }),
    ...("peerPassword" in fixture && { PEER_PASSWORD: fixture.peerPassword }),
    ...("inviteEmail" in fixture && {
      INVITE_TOKEN: fixture.inviteToken,
      INVITE_NAME: fixture.inviteEmail.split("@")[0],
      INVITE_PASSWORD: fixture.invitePassword,
    }),
  };
  const command = [tool, "--device", device, "test"];
  if (platform === "android" && results.length > 0) command.push("--no-reinstall-driver");
  command.push("--format", "JUNIT", "--output", report, "--test-output-dir", traces);
  command.push(...Object.entries(variables).flatMap(([key, value]) => ["--env", `${key}=${value}`]), flow);
  const env = maestroEnvironment();
  let state: string | null = null;
  if (platform === "ios") {
    // Each iOS invocation logs into its own state folder, so its progress cannot mix with another Maestro session's log.
    mkdirSync(privatePath("maestro-state"), { recursive: true });
    state = mkdtempSync(privatePath(`maestro-state/${name}-`));
    env.XDG_STATE_HOME = state;
    // The progress parser reads Maestro's default record format, which this variable would replace.
    delete env.MAESTRO_CLI_LOG_PATTERN_FILE;
  }
  console.log(`Running ${platform}: ${app}/${journey}`);
  // The emulator reaches the API only through adb reverse mappings, which vanish when its adb connection restarts.
  const [preflight, blocked] = platform === "android" ? await prepare(device, backendExpected) : [null, null];
  const restored = preflight?.reverseRestored === true;
  if (restored) console.log(`Restored Android port forwarding before ${app}/${journey}`);
  let exitCode: number | null = null;
  let reason = blocked;
  // Without the API the journey would only report a sign-in or loading assertion that says nothing about the app.
  if (!blocked) {
    const iosTimeout = name === "calendar-01-authentication" ? 1500 : 1200;
    // The mappings can also vanish mid-journey, which left a CI sign-in unable to reach the API.
    const watcher =
      platform === "android"
        ? setInterval(() => {
            if (restoreForwarding(device).length) console.log(`Restored Android port forwarding during ${app}/${journey}`);
          }, 2000)
        : undefined;
    // A failed journey runs once: a replay would start from app and server state it already changed, such as a completed sign-in.
    try {
      exitCode = await runDeps.runMaestro(command, env, log, platform === "ios" ? iosTimeout : 600);
      if (exitCode !== 0) reason = failureKind(log, report);
    } catch (error) {
      if (!(error instanceof MaestroTimeoutError)) throw error;
      reason = "journey-timeout";
    } finally {
      clearInterval(watcher);
    }
  }
  if (app === "mail" && CONVERSATION_JOURNEYS.includes(journey)) {
    const openings = collectReaderTimings(traces);
    const documents = collectReaderDocumentTimings(traces);
    writeJson(artifact(`reader-timings/${journey}.json`), { openings, documents });
    if (documents.length === 0 && openings.length > 0) reason ??= "missing-reader-document-timings";
    if (openings.length === 0) reason ??= "missing-reader-timings";
  }
  const passed = reason === null;
  if (platform === "ios" && (!passed || process.env.SOLACE_E2E_DIAGNOSTIC_TIMINGS === "1"))
    publishNativeTimings(traces, state, name);
  if (!passed) {
    const details: FailureDetails = blocked ? { ...NO_DETAILS, reason } : failureDetails(log, report, traces, reason, exitCode);
    const original = !blocked && exportFailedStepHierarchy(traces, fixture, name);
    details.hierarchySource = original ? "failed-step" : null;
    // After a failed journey this only observes: repairing here would hide what the journey ran against.
    if (platform === "android") details.connectivity = blocked ? preflight : await observe(device, backendExpected);
    writeJson(artifact(`failures/${name}.json`), details);
    if (app === "mail") captureMailHttpFailures(platform, device, artifact(`failures/${name}-http.json`));
    // Read before any later capture starts another Maestro session in the same environment.
    if (state) writeJson(artifact(`progress/${name}.json`), maestroProgress(state, traces));
    for (const line of apiProblems(apiLog, apiLogStart)) console.log(`API: ${line}`);
    if (!blocked) captureFailureScreenshot(platform, device, name);
    if (!blocked && !original && captureFailureHierarchy(tool, device, fixture, name, env)) {
      writeJson(artifact(`failures/${name}.json`), { ...details, hierarchySource: "post-failure" });
    }
  }
  console.log(`${passed ? "PASS" : `FAIL (${reason})`}: ${app}/${journey}; inspect the journey report and screenshots`);
  const seconds = Math.round((performance.now() - started) / 10) / 100;
  results.push({ app, name: journey, passed, seconds, reason, ...(restored && { deviceForwardingRestored: true }) });
  publish(results);
  return passed;
}

function scenario(app: AppName | "common", name: string): string {
  return join(runDeps.scenarios, app, `${name}.yaml`);
}

function abortUnless(passed: boolean, message: string): void {
  if (!passed) throw new JourneyAbortError(message);
}

const allPassed = (results: JourneyResult[]) => results.every(({ passed }) => passed);

export async function runDiagnostic(platform: string): Promise<void> {
  abortUnless(platform === "ios", "The focused diagnostic supports iOS only");
  const results: JourneyResult[] = [];
  for (const name of CALENDAR_START) {
    abortUnless(await runDeps.runJourney(platform, "calendar", scenario("calendar", name), results), "The focused iOS diagnostic failed");
  }
}

async function runStep(platform: string, [app, name]: Step, results: JourneyResult[]): Promise<boolean> {
  if (name !== "offline") return runDeps.runJourney(platform, app, scenario(app, name), results);
  const backend = backendPid();
  if (backend === null) throw new Error("Refusing to suspend a process outside the disposable backend");
  process.kill(backend, "SIGSTOP");
  const passed = await runDeps.runJourney(platform, app, scenario(app, name), results, false).finally(() => process.kill(backend, "SIGCONT"));
  if (passed) await waitApi();
  return passed;
}

/** Replaces the device, services, API and accounts with new ones, keeping the first attempt's evidence beside the next. */
async function resetEnvironment(platform: string): Promise<void> {
  await stopServices();
  const root = directory();
  for (const path of ["private/postgres", "private/mail-store", "private/avatars", "private/maestro"]) {
    rmSync(join(root, path), { recursive: true, force: true });
  }
  renameSync(join(root, "artifacts"), join(root, "private/first-attempt"));
  mkdirSync(join(root, "artifacts"));
  renameSync(join(root, "private/first-attempt"), join(root, "artifacts/first-attempt"));
  await startDevice(platform);
  await startServices();
  await serveApi();
  host.run([join(REPO, "target/debug/xtask"), "e2e", "seed"]);
  await finishDevice(platform);
}

async function runSteps(platform: string, shard: Shard): Promise<JourneyResult[]> {
  const results: JourneyResult[] = [];
  for (const step of shard.steps) {
    if (!(await runStep(platform, step, results))) break;
  }
  return results;
}

export async function runShard(platform: string, profile: string, name: string): Promise<void> {
  const shard = profile === "smoke" || profile === "full" ? shardsFor(platform, profile)[name] : undefined;
  if (!shard) throw new JourneyAbortError("Choose a shard of the smoke or full profile");
  let results = await runSteps(platform, shard);
  const failed = results.find(({ passed }) => !passed);
  // A journey cannot resume from state it already changed, so the whole shard runs once more from nothing.
  if (failed && INFRASTRUCTURE_FAILURES.includes(failed.reason ?? "")) {
    const message = `${failed.app}/${failed.name} failed with ${failed.reason}; running the ${name} journeys again on a new device`;
    console.log(`::warning title=Native E2E retry::${message}`);
    await runDeps.resetEnvironment(platform);
    results = await runSteps(platform, shard);
  }
  abortUnless(results.length === shard.steps.length && allPassed(results), `The ${name} journeys failed`);
  host.run([join(REPO, "target/debug/xtask"), "e2e", "verify", shard.verify]);
}

function collect(): void {
  const saved = readOptional(join(directory(), "artifacts/results.json"));
  const unfinished = [{ app: "setup", name: "setup-did-not-complete", passed: false, seconds: 0 }];
  publish(saved ? JSON.parse(saved).results : unfinished, true);
}

type Job = { name: string; status: string; conclusion: string | null };

const BUILD_JOBS = { api: ["Test API", 1], apps: ["Release app", APPS.length] } as const;

/** Journey jobs boot their device while this run builds the test API and apps, then wait here for those jobs. */
export async function awaitBuilds(kind: keyof typeof BUILD_JOBS, pollMs = 10_000): Promise<void> {
  const [suffix, count] = BUILD_JOBS[kind];
  const { GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
  const url = `repos/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}/jobs?filter=latest&per_page=100`;
  for (let misses = 0; ; ) {
    let jobs: Job[];
    try {
      ({ jobs } = JSON.parse(host.output(["gh", "api", url])));
      misses = 0;
    } catch (error) {
      // A runner sometimes cannot reach api.github.com for a moment; only a lasting outage ends the wait.
      if (++misses >= 6) throw error;
      await Bun.sleep(pollMs);
      continue;
    }
    const builds = jobs.filter(({ name }) => name.endsWith(` / ${suffix}`));
    const failed = builds.find(({ status, conclusion }) => status === "completed" && conclusion !== "success");
    if (failed) throw new Error(`${failed.name} did not succeed`);
    if (builds.length >= count && builds.every(({ status }) => status === "completed")) return;
    await Bun.sleep(pollMs);
  }
}

async function cli([platform, ...flags]: string[]): Promise<void> {
  if (platform === "collect") return collect();
  if (platform === "await-builds") return awaitBuilds(flags[0] === "api" ? "api" : "apps");
  if (flags[0] === "--diagnostic") return runDiagnostic(platform);
  if (flags[0] === "--shard") return runShard(platform, flags[1] ?? "", flags[2] ?? "");
  throw new JourneyAbortError("Unknown journey arguments");
}

if (import.meta.main) {
  try {
    await cli(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof JourneyAbortError)) throw error;
    console.error(error.message);
    process.exitCode = 1;
  }
}
