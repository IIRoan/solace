import { loadEventSearchCorpus } from "@workspace/calendar-client";
import { calendarApiService } from "@workspace/native-core/lib/api";
import { captureSessionDataScope, type SessionDataScope } from "@workspace/native-core/lib/session-data-lifecycle";

// A palette search may join an active rebuild without retaining decrypted events after indexing.
const rebuilding = new WeakMap<SessionDataScope, ReturnType<typeof loadEventSearchCorpus>>();

export async function loadIndexCorpus(accountId: string, signal?: AbortSignal) {
  const scope = captureSessionDataScope(accountId);
  const pending = loadEventSearchCorpus(calendarApiService, { includeExceptions: true }, signal);
  if (!scope || signal) return pending;
  rebuilding.set(scope, pending);
  try {
    return await pending;
  } finally {
    if (rebuilding.get(scope) === pending) rebuilding.delete(scope);
  }
}

export function loadPaletteCorpus(signal: AbortSignal) {
  const scope = captureSessionDataScope();
  const pending = scope && rebuilding.get(scope);
  return pending ?? loadEventSearchCorpus(calendarApiService, { includeExceptions: true }, signal);
}
