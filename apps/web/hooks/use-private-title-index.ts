"use client";

import { useQueryClient } from "@tanstack/react-query";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { unknownPrivateSearchCoverage } from "@workspace/calendar-core";
import {
  capturePrivateSearchRequest,
  invalidatePrivateSearch,
} from "@/lib/search/private-index-lifecycle";
import type { PrivateTitleIndexSnapshot } from "@/lib/search/private-title-index";
import { createLogger } from "@workspace/logger";
import { PRIVATE_CONTENT_INDEX_ENABLED_KEY } from "@/lib/search/private-index-flags";
import { useSession } from "@/lib/auth-client";
import { PRIVATE_SEARCH_INDEX_CHANGE_EVENT } from "@/hooks/use-private-search-index-controls";
import {
  getActiveE2eeSession,
  subscribeActiveE2eeSession,
} from "@/lib/e2ee-session";
import {
  loadPrivateTitleIndex,
  rebuildPrivateTitleIndex,
} from "@/lib/search/private-title-index";

const ENABLED_KEY = PRIVATE_CONTENT_INDEX_ENABLED_KEY;
const PAUSED_KEY = "search:private-content-index-paused";
const log = createLogger("private-title-index");
const REINDEX_INTERVAL_MS = 15 * 60 * 1000;
const BODY_BACKFILL_DELAY_MS = 5 * 1000;
const getServerEncryptionSession = () => null;

function readIndexFlags() {
  if (typeof window === "undefined") {
    return { enabled: false, paused: false };
  }
  return {
    enabled: window.localStorage.getItem(ENABLED_KEY) === "true",
    paused: window.localStorage.getItem(PAUSED_KEY) === "true",
  };
}

export function usePrivateTitleIndex({ onIndexed }: { onIndexed?: () => Promise<unknown> } = {}) {
  const queryClient = useQueryClient();
  const { data: session } = useSession();
  const accountId = session?.user?.id ?? null;
  const encryptionSession = useSyncExternalStore(
    subscribeActiveE2eeSession,
    getActiveE2eeSession,
    getServerEncryptionSession,
  );
  const [flags, setFlags] = useState(readIndexFlags);
  const [snapshot, setSnapshot] = useState<{
    session: typeof encryptionSession;
    value: PrivateTitleIndexSnapshot;
  } | null>(null);
  const [isIndexing, setIsIndexing] = useState(false);
  const [pendingBodies, setPendingBodies] = useState(0);
  const inFlightRef = useRef<object | null>(null);

  const canIndex =
    Boolean(accountId) &&
    flags.enabled &&
    !flags.paused &&
    encryptionSession?.userId === accountId;

  useEffect(() => {
    const syncFlags = () => {
      invalidatePrivateSearch();
      inFlightRef.current = null;
      setIsIndexing(false);
      setFlags(readIndexFlags());
    };
    window.addEventListener(PRIVATE_SEARCH_INDEX_CHANGE_EVENT, syncFlags);
    window.addEventListener("storage", syncFlags);
    return () => {
      window.removeEventListener(PRIVATE_SEARCH_INDEX_CHANGE_EVENT, syncFlags);
      window.removeEventListener("storage", syncFlags);
    };
  }, []);

  const refreshFromStore = async () => {
    if (!accountId || !encryptionSession) return;
    const owner = encryptionSession;
    const request = capturePrivateSearchRequest(accountId);
    const value = await loadPrivateTitleIndex(accountId);
    if (request.isCurrent() && getActiveE2eeSession() === owner) {
      setSnapshot({ session: owner, value });
      return value;
    }
  };

  const rebuild = async (bodiesOnly = false) => {
    if (!accountId || !canIndex || inFlightRef.current) return;
    const request = {};
    const guard = capturePrivateSearchRequest(accountId);
    inFlightRef.current = request;
    setIsIndexing(true);
    const current = () => inFlightRef.current === request && guard.isCurrent();
    const indexTitles = async () => {
      const value = await rebuildPrivateTitleIndex({ accountId, queryClient, isCurrent: current, bodiesOnly });
      if (!current()) return;
      setSnapshot({ session: guard.session, value });
      setPendingBodies(value.loadedBodies > 0 ? value.pendingBodies : 0);
      await onIndexed?.();
    };
    await indexTitles().catch(() => undefined);
    if (inFlightRef.current === request) {
      inFlightRef.current = null;
      setIsIndexing(false);
    }
  };

  const refreshIndex = useEffectEvent(() => refreshFromStore());
  const rebuildIndex = useEffectEvent((bodiesOnly = false) => rebuild(bodiesOnly));

  useEffect(() => {
    if (!accountId || !flags.enabled) {
      return;
    }

    let cancelled = false;
    void (async () => {
      const stored = await refreshIndex();
      const age = stored?.indexedAt ? Date.now() - Date.parse(stored.indexedAt) : NaN;
      if (
        stored && age >= 0 && age < REINDEX_INTERVAL_MS &&
        stored.pendingBodies === 0 && stored.coverage.titles.state !== "unknown" &&
        !stored.coverage.titles.reasons.includes("fetch_failure")
      ) return;
      if (!cancelled && canIndex) await rebuildIndex();
    })().catch((error) => {
      log.warn("Failed to refresh the private title index", error);
    });

    if (!canIndex) return undefined;

    const interval = window.setInterval(() => {
      void rebuildIndex().catch((error) => {
        log.warn("Failed to rebuild the private title index", error);
      });
    }, REINDEX_INTERVAL_MS);

    return () => {
      cancelled = true;
      inFlightRef.current = null;
      window.clearInterval(interval);
    };
  }, [accountId, canIndex, flags.enabled]);

  useEffect(() => {
    if (pendingBodies <= 0 || isIndexing || !canIndex) return;
    const timeout = window.setTimeout(() => {
      void rebuildIndex(true).catch((error) => {
        log.warn("Failed to rebuild the private title index", error);
      });
    }, BODY_BACKFILL_DELAY_MS);
    return () => window.clearTimeout(timeout);
  }, [canIndex, isIndexing, pendingBodies]);

  const indexActive =
    Boolean(accountId) &&
    flags.enabled &&
    encryptionSession !== null &&
    snapshot?.session === encryptionSession;

  return {
    accountId,
    documents: indexActive ? snapshot.value.documents : [],
    coverage: indexActive
      ? snapshot.value.coverage
      : unknownPrivateSearchCoverage(),
    isIndexing,
    indexedAt: indexActive ? snapshot.value.indexedAt : null,
    enabled: canIndex,
    rebuild,
  };
}
