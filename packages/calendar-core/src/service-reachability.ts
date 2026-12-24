/** Which Solace servers the last request could not reach, so both apps can say so until they answer again. */
export type ReachabilityService = "api" | "mail";

const UNREACHABLE_STATUSES = new Set([502, 503, 504]);

/** Any other answer means the server is up; these mean a proxy could not reach it or it is switching over. */
export function isUnreachableStatus(status: number): boolean {
  return UNREACHABLE_STATUSES.has(status);
}

/** A failed request reached no server: a network error, a timeout, or one of the statuses above; a caller's own abort says nothing. */
export function isUnreachableError(error: unknown, callerAborted = false): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { status, statusCode, name } = error as { status?: unknown; statusCode?: unknown; name?: unknown };
  const code = typeof status === "number" ? status : statusCode;
  if (typeof code === "number") return isUnreachableStatus(code);
  if (name === "AbortError" || name === "TimeoutError") return !callerAborted;
  return name === "TypeError";
}

export interface ReachabilityState {
  unreachable: readonly ReachabilityService[];
  /** Services that answered again in the last few seconds, so the card can say so before it goes. */
  recovered: readonly ReachabilityService[];
  /** When the next automatic check runs, while anything is unreachable. */
  retryAt: number | null;
  checking: boolean;
}

export const REACHABILITY_RETRY_MS = 10_000;
const RECOVERED_SHOWN_MS = 3_000;

let state: ReachabilityState = { unreachable: [], recovered: [], retryAt: null, checking: false };
const listeners = new Set<() => void>();
const probes = new Map<ReachabilityService, Set<() => Promise<unknown>>>();
let retryTimer: ReturnType<typeof setTimeout> | undefined;

function update(next: Partial<ReachabilityState>): void {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

/** Only a screen that can check a server retries it, so tests, workers and background code never keep a timer running. */
function scheduleRetry(): void {
  clearTimeout(retryTimer);
  if (!state.unreachable.some((service) => probes.get(service)?.size)) {
    if (state.retryAt !== null) update({ retryAt: null });
    return;
  }
  // On a whole second, so a countdown read from a once-a-second clock is exact.
  const retryAt = Math.ceil((Date.now() + REACHABILITY_RETRY_MS) / 1000) * 1000;
  retryTimer = setTimeout(retryReachabilityNow, retryAt - Date.now());
  update({ retryAt });
}

/** Asks every unreachable service again through the first check a screen registered for it. */
export function retryReachabilityNow(): void {
  if (state.checking) return;
  clearTimeout(retryTimer);
  const checks = state.unreachable.flatMap((service) => [...(probes.get(service) ?? [])].slice(0, 1));
  update({ checking: true });
  const settle = () => {
    update({ checking: false });
    scheduleRetry();
  };
  Promise.allSettled(checks.map((check) => check())).then(settle, settle);
}

export function reportReachability(service: ReachabilityService, reachable: boolean): void {
  if (state.unreachable.includes(service) !== reachable) return;
  if (reachable) {
    update({
      unreachable: state.unreachable.filter((entry) => entry !== service),
      recovered: [...state.recovered.filter((entry) => entry !== service), service],
    });
    setTimeout(() => {
      if (state.recovered.includes(service)) update({ recovered: state.recovered.filter((entry) => entry !== service) });
    }, RECOVERED_SHOWN_MS);
  } else {
    update({
      unreachable: [...state.unreachable, service],
      recovered: state.recovered.filter((entry) => entry !== service),
    });
  }
  if (!state.checking) scheduleRetry();
}

/** Registers how a screen checks a service while it is down; returns the unregister. */
export function registerReachabilityProbe(service: ReachabilityService, probe: () => Promise<unknown>): () => void {
  const registered = probes.get(service) ?? new Set();
  registered.add(probe);
  probes.set(service, registered);
  if (!state.checking && state.retryAt === null) scheduleRetry();
  return () => {
    registered.delete(probe);
    if (!state.checking) scheduleRetry();
  };
}

/** A stable snapshot for `useSyncExternalStore`: the same object until something changes. */
export function getReachability(): ReachabilityState {
  return state;
}

/** The connection card speaks for this service: it cannot be reached, or answered again a moment ago. */
export function isOnConnectionCard(service: ReachabilityService): boolean {
  return state.unreachable.includes(service) || state.recovered.includes(service);
}

export function subscribeReachability(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const RELAPSE_WAIT_MS = { first: 30_000, longest: 300_000 };

/** Refreshes each time a service answers again after it could not be reached, and later each time when that refresh takes it down again; returns the unsubscribe. */
export function onServiceRecovered(service: ReachabilityService, refresh: () => Promise<unknown>): () => void {
  let wasDown = state.unreachable.includes(service);
  let refreshing = 0;
  let hasRelapsed = false;
  let wait = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = () => {
    refreshing += 1;
    hasRelapsed = false;
    const settle = () => {
      refreshing -= 1;
      if (!hasRelapsed) wait = 0;
    };
    refresh().then(settle, settle);
  };
  const unsubscribe = subscribeReachability(() => {
    const isDown = state.unreachable.includes(service);
    if (isDown === wasDown) return;
    wasDown = isDown;
    clearTimeout(timer);
    if (!isDown) {
      if (wait === 0) run();
      else timer = setTimeout(run, wait);
    } else if (refreshing > 0 && !hasRelapsed) {
      hasRelapsed = true;
      wait = Math.min(Math.max(wait * 2, RELAPSE_WAIT_MS.first), RELAPSE_WAIT_MS.longest);
    }
  });
  return () => {
    clearTimeout(timer);
    unsubscribe();
  };
}

/** Reports a fetch that reached no server; whether an answer means the server is up is for its reader to say. */
export async function trackUnreachable(
  service: ReachabilityService,
  request: Promise<Response>,
  signal?: AbortSignal | null,
): Promise<Response> {
  try {
    const response = await request;
    if (isUnreachableStatus(response.status)) reportReachability(service, false);
    return response;
  } catch (error) {
    if (isUnreachableError(error, signal?.aborted ?? false)) reportReachability(service, false);
    throw error;
  }
}

/** JMAP answers 200 while its store is down and marks each method `serverUnavailable` instead. */
export function isJmapServerUnavailable(methodResponses: readonly unknown[] | undefined): boolean {
  return (methodResponses ?? []).some((entry) => {
    if (!Array.isArray(entry) || entry[0] !== "error") return false;
    const args: unknown = entry[1];
    return typeof args === "object" && args !== null && (args as { type?: unknown }).type === "serverUnavailable";
  });
}

export interface ReachabilityNotice {
  label: string;
  description: string;
}

const LABEL = "Can't reach Solace";
const RECOVERY =
  "This clears on its own. If your own connection works, the server is restarting or switching over, which usually takes under a minute.";
const API = "Changes can't be saved and what you see may be out of date.";
const MAIL = "New mail can't load and messages can't be sent. Mail sent to you isn't lost: the sender's server delivers it once Solace is back.";

/** The status card's title and details, or null while every server answers. */
export function reachabilityNotice(services: readonly ReachabilityService[]): ReachabilityNotice | null {
  if (services.length === 0) return null;
  const effects = [services.includes("api") ? API : null, services.includes("mail") ? MAIL : null].filter(Boolean);
  return { label: LABEL, description: [...effects, RECOVERY].join(" ") };
}

/** What the status card shows: a server down with its retry countdown, or briefly that it answers again. */
export type ConnectionStatus =
  | (ReachabilityNotice & { kind: "down"; retryText: string; checking: boolean; retryNow: () => void })
  | (ReachabilityNotice & { kind: "recovered" });

export const RECOVERED_NOTICE: ReachabilityNotice = { label: "Back online", description: "Solace answers again." };

/** The card's second line: the countdown to the next automatic check, or that one is running. */
export function reachabilityRetryText(retryAt: number | null, checking: boolean, now: number): string {
  if (checking || retryAt === null) return "Checking…";
  const seconds = Math.ceil((retryAt - now) / 1000);
  return `Retrying in ${Math.min(REACHABILITY_RETRY_MS / 1000, Math.max(1, seconds))}s`;
}
