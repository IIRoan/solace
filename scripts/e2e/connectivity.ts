/** Android emulator connectivity checks and reverse port forwarding repair. */
import { join } from "node:path";

import { backendPid, host } from "./common.ts";

const HEALTH_URL = "http://127.0.0.1:4001/api/health";
// The apps reach the disposable API and the S3 mock through these two reverse mappings only.
const REQUIRED_PORTS = [4001, 59000];
const DEVICE_STATES = ["device", "offline", "unauthorized"];

export type ConnectivityStatus = {
  backendAlive: boolean;
  hostHealthy: boolean | null;
  deviceState: string;
  reverse: Record<string, boolean>;
  reverseRestored?: boolean;
};

export function adbTool(): string {
  const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
  return sdk ? join(sdk, "platform-tools/adb") : "adb";
}

function adb(device: string, ...args: string[]) {
  return host.attempt([adbTool(), "-s", device, ...args]);
}

function backendAlive(): boolean {
  try {
    return backendPid() !== null;
  } catch {
    return false;
  }
}

function deviceState(device: string): string {
  const { status, stdout } = adb(device, "get-state");
  if (status !== 0) return "unavailable";
  return DEVICE_STATES.find((state) => state === stdout.trim()) ?? "unknown";
}

function mappedPorts(device: string): number[] {
  const { status, stdout } = adb(device, "reverse", "--list");
  // Each line ends with the device-side and host-side sockets; what precedes them differs between adb versions.
  const mappings = stdout.split("\n").map((line) => line.trim().split(/\s+/).slice(-2).join(" "));
  return status === 0 ? REQUIRED_PORTS.filter((port) => mappings.includes(`tcp:${port} tcp:${port}`)) : [];
}

/** Fixed booleans and states only; adb output, logs and response bodies never leave this module. */
export async function observe(device: string, backendExpected = true): Promise<ConnectivityStatus> {
  const ports = mappedPorts(device);
  const health = () => host.waitUrl(HEALTH_URL, {}, 10).then(() => true, () => false);
  return {
    backendAlive: backendAlive(),
    // A journey that suspends the backend on purpose has no health to report.
    hostHealthy: backendExpected ? await health() : null,
    deviceState: deviceState(device),
    reverse: Object.fromEntries(REQUIRED_PORTS.map((port) => [port, ports.includes(port)])),
  };
}

function failureReason(status: ConnectivityStatus, backendExpected: boolean): string | null {
  if (backendExpected && !(status.backendAlive && status.hostHealthy)) return "backend-unavailable";
  if (status.deviceState !== "device") return "device-unavailable";
  return Object.values(status.reverse).every(Boolean) ? null : "device-forwarding-missing";
}

/** Re-issues each required mapping that is gone and returns those ports. */
export function restoreForwarding(device: string): number[] {
  const mapped = mappedPorts(device);
  const missing = REQUIRED_PORTS.filter((port) => !mapped.includes(port));
  for (const port of missing) adb(device, "reverse", `tcp:${port}`, `tcp:${port}`);
  return missing;
}

// A mapping re-issued while adb reconnects to the emulator can be dropped again, so it is re-issued until it holds.
export const forwardingRetry = { attempts: 5, pauseMs: 2000 };

/** Re-issues a required mapping that is gone, then reports what is true now and why a journey cannot start. */
export async function prepare(device: string, backendExpected = true): Promise<[ConnectivityStatus, string | null]> {
  const missing = restoreForwarding(device);
  const held = () => mappedPorts(device).length === REQUIRED_PORTS.length;
  for (let attempt = 1; missing.length && attempt < forwardingRetry.attempts && !held(); attempt++) {
    await Bun.sleep(forwardingRetry.pauseMs);
    restoreForwarding(device);
  }
  const status = await observe(device, backendExpected);
  status.reverseRestored = missing.length > 0 && missing.every((port) => status.reverse[port]);
  return [status, failureReason(status, backendExpected)];
}
