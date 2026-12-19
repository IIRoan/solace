import type { EncryptedSearchShard } from "@workspace/calendar-core";
import { getActiveE2eeSession, type ActiveE2eeSession } from "@/lib/e2ee-session";
import { isPrivateContentIndexEnabled } from "./private-index-flags";

import type { PrivateTitleIndexSnapshot } from "./private-title-index";

function createSnapshotCache() {
  return new WeakMap<ActiveE2eeSession, {
    shard: EncryptedSearchShard;
    snapshot: PrivateTitleIndexSnapshot;
  }>();
}

let snapshots = createSnapshotCache();
let blockedSession: ReturnType<typeof getActiveE2eeSession>;

export function invalidatePrivateSearch(): void {
  snapshots = createSnapshotCache();
}

export function suspendPrivateSearch(): void {
  blockedSession = getActiveE2eeSession();
  invalidatePrivateSearch();
}

export function capturePrivateSearchRequest(accountId: string) {
  const session = getActiveE2eeSession();
  const startedAt = snapshots;
  return {
    session,
    snapshots,
    isCurrent: () =>
      session !== null &&
      session !== blockedSession &&
      session.userId === accountId &&
      getActiveE2eeSession() === session &&
      startedAt === snapshots &&
      isPrivateContentIndexEnabled() &&
      (typeof window === "undefined" ||
        window.localStorage.getItem("search:private-content-index-paused") !==
          "true"),
  };
}
