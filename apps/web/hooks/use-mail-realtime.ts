"use client";

import { useEffect, useRef } from "react";
import { createLogger } from "@workspace/logger";
import { getApiBaseUrl } from "@/lib/api-url";
import { mailDemoApiService } from "@/lib/mail/api-service";
import {
  parseMailRealtimeEvent,
  parseMailSyncResponse,
  type MailSyncResponse,
} from "@/lib/mail/types";

const log = createLogger("mail-realtime");

export function useMailRealtime(input: {
  accountId: string | null;
  enabled: boolean;
  onSync: (result: MailSyncResponse) => void | Promise<void>;
  debounceMs?: number;
}) {
  const onSyncRef = useRef(input.onSync);
  const debounceTimerRef = useRef<number | null>(null);

  useEffect(() => {
    onSyncRef.current = input.onSync;
  }, [input.onSync]);

  // Single effect: runs initial sync, then opens the SSE EventSource to receive server-pushed mail.changed signals. Debounces rapid signals before calling sync. The server polls JMAP every 30 s per connected client, so no client-side polling needed.
  useEffect(() => {
    if (!input.enabled || !input.accountId || typeof window === "undefined") {
      return;
    }

    const accountId = input.accountId;
    const debounceMs = input.debounceMs ?? 750;
    let closed = false;

    const runSync = async () => {
      if (closed) return;
      const result = parseMailSyncResponse(
        await mailDemoApiService.syncAccount(accountId),
      );
      if (!closed) await onSyncRef.current(result);
    };
    let eventSource: EventSource | null = null;

    const scheduleDebouncedSync = () => {
      if (closed) return;
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        void runSync().catch((error) => {
          log.warn("Realtime mail sync failed", error);
        });
      }, debounceMs);
    };

    // Initial sync on mount / accountId change
    void runSync().catch((error) => {
      log.warn("Initial mail sync failed", error);
    });

    if (typeof EventSource !== "function") {
      return () => {
        closed = true;
      };
    }

    try {
      eventSource = new EventSource(`${getApiBaseUrl()}/api/realtime/mail`, {
        withCredentials: true,
      });
    } catch (error) {
      log.warn("Failed to open mail realtime EventSource", error);
      return () => {
        closed = true;
      };
    }

    const handleOpen = () => {
      log.info("Mail realtime connected");
    };

    const handleMailChanged = (event: Event) => {
      if (closed) return;
      let payload;

      try {
        payload = parseMailRealtimeEvent(
          JSON.parse((event as MessageEvent<string>).data),
        );
      } catch (error) {
        log.warn("Ignoring invalid realtime mail payload", error);
        return;
      }

      if (payload.accountId !== input.accountId) return;
      if (payload.sync) {
        if (debounceTimerRef.current !== null) {
          window.clearTimeout(debounceTimerRef.current);
          debounceTimerRef.current = null;
        }
        void Promise.resolve(onSyncRef.current(payload.sync)).catch((error) => {
          log.warn("Realtime mail sync apply failed", error);
        });
        return;
      }
      scheduleDebouncedSync();
    };

    eventSource.addEventListener("open", handleOpen);
    eventSource.addEventListener("mail.changed", handleMailChanged);

    eventSource.onerror = () => {
      if (!closed) {
        log.warn("Mail realtime connection error; browser will reconnect");
      }
    };

    return () => {
      closed = true;
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      eventSource?.removeEventListener("open", handleOpen);
      eventSource?.removeEventListener("mail.changed", handleMailChanged);
      eventSource?.close();
    };
  }, [input.accountId, input.debounceMs, input.enabled]);
}
