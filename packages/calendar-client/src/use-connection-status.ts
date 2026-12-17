import { useEffect, useSyncExternalStore } from "react";
import {
  RECOVERED_NOTICE,
  getReachability,
  reachabilityNotice,
  reachabilityRetryText,
  registerReachabilityProbe,
  retryReachabilityNow,
  subscribeReachability,
  type ReachabilityService,
} from "@workspace/calendar-core";
import type { HttpClient } from "./http-client";

export type ReachabilityProbes = Partial<Record<ReachabilityService, () => Promise<unknown>>>;

export type ConnectionStatus =
  | { kind: "down"; label: string; description: string; retryText: string; checking: boolean; retryNow: () => void }
  | { kind: "recovered"; label: string; description: string };

/** Session lookup reads the database, so it fails exactly while the API cannot serve the account. */
export function apiReachabilityProbe(httpClient: HttpClient): () => Promise<unknown> {
  return () => httpClient.get("/api/auth/get-session", { retries: 0 });
}

const noTicks = () => () => {};
const everySecond = (tick: () => void) => {
  const timer = setInterval(tick, 1000);
  return () => clearInterval(timer);
};
const currentSecond = () => Math.floor(Date.now() / 1000) * 1000;
const noTime = () => 0;

/** The status card for the servers this screen can check: down with a retry countdown, briefly recovered, or null. */
export function useConnectionStatus(probes: ReachabilityProbes): ConnectionStatus | null {
  useEffect(() => {
    const unregister = Object.entries(probes).flatMap(([service, probe]) =>
      probe ? [registerReachabilityProbe(service as ReachabilityService, probe)] : [],
    );
    return () => unregister.forEach((off) => off());
  }, [probes]);
  const { unreachable, recovered, retryAt, checking } = useSyncExternalStore(subscribeReachability, getReachability, getReachability);
  const down = unreachable.filter((service) => probes[service]);
  const counting = down.length > 0 && retryAt !== null;
  const now = useSyncExternalStore(counting ? everySecond : noTicks, counting ? currentSecond : noTime, noTime);
  const notice = reachabilityNotice(down);
  if (notice) {
    return { kind: "down", ...notice, retryText: reachabilityRetryText(retryAt, checking, now), checking, retryNow: retryReachabilityNow };
  }
  if (recovered.some((service) => probes[service])) return { kind: "recovered", ...RECOVERED_NOTICE };
  return null;
}
