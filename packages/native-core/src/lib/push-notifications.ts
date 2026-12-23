import * as SecureStore from "expo-secure-store";
import type { Notification } from "expo-notifications";
import type { QueryClient } from "@tanstack/react-query";
import {
  isSolaceIosBundleId,
  type RegisterPushDeviceRequest,
} from "@workspace/calendar-core";
import { calendarApiService } from "./api";
import { SECURE_STORE_KEYS } from "./constants";
import { DEVICE_ONLY } from "./secure-store-chunked";

import {
  captureSessionDataScope,
  getSessionDataScope,
  type SessionDataScope,
} from "./session-data-lifecycle";

export type PushTapData = {
  t?: unknown;
  eid?: unknown;
  mid?: unknown;
  accountId?: unknown;
};

export type PushDeviceMeta = Omit<RegisterPushDeviceRequest, "token">;

export type RegisterPushDeviceResult = "registered" | "unchanged";

let registerInFlight: Promise<RegisterPushDeviceResult> | null = null;
let registerInFlightToken: string | null = null;
let registerInFlightIsCurrent: (() => boolean) | null = null;
let installationQueue = Promise.resolve();

function withInstallation<T>(run: () => Promise<T>): Promise<T> {
  const operation = installationQueue.then(run);
  installationQueue = operation.then(
    () => undefined,
    () => undefined,
  );
  return operation;
}
const registrationListeners = new Set<() => void>();
const dispatchedTokens = new Map<string, SessionDataScope | null>();

export function subscribeNativePushRegistration(
  listener: () => void,
): () => void {
  registrationListeners.add(listener);
  return () => {
    registrationListeners.delete(listener);
  };
}

function notifyPushRegistration(): void {
  for (const listener of registrationListeners) listener();
}

export function resetPushRegistrationDedupeForTests(): void {
  registerInFlight = null;
  registerInFlightToken = null;
  registerInFlightIsCurrent = null;
  dispatchedTokens.clear();
}

export function normalizePushTapData(raw: unknown): PushTapData | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }

  const record = raw as Record<string, unknown>;
  const type = typeof record.t === "string" ? record.t.trim() : "";
  if (type !== "event" && type !== "mail") {
    return null;
  }

  const data: PushTapData = { t: type };
  const eventId = typeof record.eid === "string" ? record.eid.trim() : "";
  const mailId =
    typeof record.mid === "string"
      ? record.mid
      : typeof record.emailId === "string"
        ? record.emailId
        : "";

  if (eventId) {
    data.eid = eventId;
  }
  if (type === "mail" && typeof record.accountId === "string") {
    data.accountId = record.accountId;
  }
  if (mailId) {
    data.mid = mailId;
  }

  return data;
}

function collectPushTapDataCandidates(
  notification: Notification | null | undefined,
): unknown[] {
  const candidates: unknown[] = [];
  const contentData = notification?.request.content.data;
  if (contentData && typeof contentData === "object") {
    candidates.push(contentData);
    const nestedBody = (contentData as Record<string, unknown>).body;
    if (nestedBody && typeof nestedBody === "object") {
      candidates.push(nestedBody);
    }
  }

  const trigger = notification?.request.trigger;
  if (
    trigger &&
    typeof trigger === "object" &&
    "type" in trigger &&
    trigger.type === "push"
  ) {
    const payload = (trigger as { payload?: unknown }).payload;
    if (payload && typeof payload === "object") {
      candidates.push(payload);
      const nestedBody = (payload as Record<string, unknown>).body;
      if (nestedBody && typeof nestedBody === "object") {
        candidates.push(nestedBody);
      }
    }
  }

  return candidates;
}

export function extractPushTapData(
  notification: Notification | null | undefined,
): PushTapData {
  for (const candidate of collectPushTapDataCandidates(notification)) {
    const normalized = normalizePushTapData(candidate);
    if (normalized) {
      return normalized;
    }
  }
  return {};
}

/** Each app maps the pushes it receives to its own routes and cache keys. */
export interface PushTapHandler {
  route: (data: PushTapData, client?: QueryClient) => string | null;
  invalidate: (queryClient: QueryClient, data: PushTapData) => void;
}

export function resolvePushDeviceMeta(input: {
  platform: string;
  bundleId?: string | null;
  appVariant?: string | null;
}): PushDeviceMeta | null {
  if (input.platform !== "ios") {
    return null;
  }

  if (!isSolaceIosBundleId(input.bundleId)) {
    return null;
  }

  return {
    platform: "ios",
    bundleId: input.bundleId,
    environment: input.appVariant === "development" ? "sandbox" : "production",
  };
}

async function readPushToken(): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(SECURE_STORE_KEYS.PUSH_TOKEN);
  } catch {
    return null;
  }
}

async function storePushToken(token: string): Promise<void> {
  await SecureStore.setItemAsync(
    SECURE_STORE_KEYS.PUSH_TOKEN,
    token,
    DEVICE_ONLY,
  );
}

async function removePushToken(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(SECURE_STORE_KEYS.PUSH_TOKEN);
  } catch {
    // Best-effort — sign-out should continue even if SecureStore fails.
  }
}

export function loadStoredPushToken(): Promise<string | null> {
  return withInstallation(readPushToken);
}

export async function registerNativePushDevice(input: {
  token: string;
  meta: PushDeviceMeta;
  isCurrent?: () => boolean;
}): Promise<RegisterPushDeviceResult> {
  const ownerScope = captureSessionDataScope();
  const isCurrent = input.isCurrent ?? (() => true);
  const token = input.token.trim();
  if (!token || !isCurrent()) {
    return "unchanged";
  }

  if (
    registerInFlight &&
    registerInFlightToken === token &&
    registerInFlightIsCurrent?.()
  ) {
    return registerInFlight;
  }

  registerInFlightToken = token;
  registerInFlightIsCurrent = isCurrent;
  const operation = withInstallation(async () => {
    if (!isCurrent()) return "unchanged" as const;
    const stored = await readPushToken();
    if (!isCurrent()) return "unchanged" as const;
    const request = { ...input.meta, token };
    dispatchedTokens.set(token, ownerScope);
    if (input.isCurrent) {
      await calendarApiService.registerPushDevice(request, { isCurrent });
    } else {
      await calendarApiService.registerPushDevice(request);
    }
    if (!isCurrent()) return "unchanged" as const;
    const retired = new Set([
      stored,
      ...Array.from(dispatchedTokens)
        .filter(([, scope]) => scope?.accountId === ownerScope?.accountId)
        .map(([previous]) => previous),
    ]);
    retired.delete(token);
    retired.delete(null);
    const cleanup = await Promise.allSettled(
      Array.from(retired).map(async (previous) => {
        if (!previous || !isCurrent()) return;
        await calendarApiService.unregisterPushDevice(previous, undefined, {
          isCurrent,
        });
        dispatchedTokens.delete(previous);
      }),
    );
    const failed = cleanup.find((result) => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
    if (!isCurrent()) return "unchanged" as const;
    await storePushToken(token);
    if (!isCurrent()) return "unchanged" as const;
    dispatchedTokens.delete(token);
    notifyPushRegistration();
    return "registered" as const;
  }).finally(() => {
    if (registerInFlight !== operation) return;
    registerInFlight = null;
    registerInFlightToken = null;
    registerInFlightIsCurrent = null;
  });
  registerInFlight = operation;
  return operation;
}

export async function unregisterNativePushDevice(
  authHeaders?: Record<string, string>,
  ownerScope: SessionDataScope | null = captureSessionDataScope(),
): Promise<void> {
  await withInstallation(async () => {
    const current = getSessionDataScope();
    const mayClear = !current || current === ownerScope;
    const stored = mayClear ? await readPushToken() : null;
    const tokens = new Set([
      stored,
      ...Array.from(dispatchedTokens)
        .filter(([, scope]) => scope === ownerScope)
        .map(([token]) => token),
    ]);
    tokens.delete(null);
    await Promise.all(
      Array.from(tokens).map(async (token) => {
        if (!token) return;
        await calendarApiService.unregisterPushDevice(token, authHeaders).then(
          () => {
            dispatchedTokens.delete(token);
          },
          () => undefined,
        );
      }),
    );
    if (mayClear) await removePushToken();
  });
}
