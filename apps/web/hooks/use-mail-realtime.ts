"use client";

import { useEffect, useEffectEvent } from "react";
import { onServiceRecovered } from "@workspace/calendar-core";
import { createLogger } from "@workspace/logger";
import { toast } from "@workspace/ui/lib/toast";
import { getApiBaseUrl } from "@/lib/api-url";
import { mailDemoApiService } from "@/lib/mail/api-service";
import { parseMailRealtimeEvent } from "@/lib/mail/types";

const log = createLogger("mail-realtime");
const REOPEN_MS = { first: 5_000, longest: 300_000 };
/** Catches a change whose signal was lost or whose read failed. */
const SYNC_INTERVAL_MS = 60_000;

function announceCalendarImport(summary: { eventsCreated: number; eventsUpdated: number; eventsDeleted: number }) {
  const count = summary.eventsCreated + summary.eventsUpdated + summary.eventsDeleted;
  if (count === 0) return;
  toast.success(
    count === 1
      ? "Calendar updated from an email invite."
      : `Calendar updated from ${count} email invite changes.`,
  );
}

/** Calls `onChange` whenever mail may have changed or a change may have been missed, over a stream that reopens itself. */
export function useMailRealtime(input: {
  accountId: string | null;
  enabled: boolean;
  onChange: () => Promise<void>;
}) {
  const { accountId, enabled } = input;
  const sync = useEffectEvent(() =>
    input.onChange().catch((error: unknown) => log.warn("Mail sync failed", error)),
  );

  useEffect(() => {
    if (!enabled || !accountId) return;
    let closed = false;
    let source: EventSource | null = null;
    let reopenTimer: number | undefined;
    let reopenMs = REOPEN_MS.first;

    const handleMailChanged = (event: MessageEvent<string>) => {
      let payload;
      try {
        payload = parseMailRealtimeEvent(JSON.parse(event.data));
      } catch (error) {
        log.warn("Ignoring invalid realtime mail payload", error);
        return;
      }
      if (payload.accountId !== accountId) return;
      if (payload.sync) announceCalendarImport(payload.sync.calendarImport);
      sync();
    };

    // The API files invitations from new mail while it answers this.
    const fileInvitations = () => {
      mailDemoApiService
        .syncAccount(accountId)
        .then(({ calendarImport }) => {
          if (!closed) announceCalendarImport(calendarImport);
        })
        .catch((error: unknown) => log.warn("Invitation sync failed", error));
    };

    const open = () => {
      window.clearTimeout(reopenTimer);
      if (typeof EventSource !== "function") return;
      const opened = new EventSource(`${getApiBaseUrl()}/api/realtime/mail`, { withCredentials: true });
      source = opened;
      opened.addEventListener("open", () => {
        reopenMs = REOPEN_MS.first;
        fileInvitations();
        sync();
      });
      opened.addEventListener("mail.changed", handleMailChanged);
      opened.onerror = () => {
        // The browser reconnects a dropped stream by itself, but never one the server refused.
        if (opened.readyState !== EventSource.CLOSED) return;
        reopenTimer = window.setTimeout(open, reopenMs);
        reopenMs = Math.min(reopenMs * 2, REOPEN_MS.longest);
      };
    };

    const catchUp = () => {
      if (source?.readyState === EventSource.CLOSED) open();
      return sync();
    };
    const catchUpWhenShown = () => {
      if (document.visibilityState === "visible") catchUp();
    };

    sync();
    open();
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") sync();
    }, SYNC_INTERVAL_MS);
    window.addEventListener("online", catchUp);
    document.addEventListener("visibilitychange", catchUpWhenShown);
    const stopRecovery = onServiceRecovered("mail", catchUp);

    return () => {
      closed = true;
      window.clearTimeout(reopenTimer);
      window.clearInterval(interval);
      window.removeEventListener("online", catchUp);
      document.removeEventListener("visibilitychange", catchUpWhenShown);
      stopRecovery();
      source?.close();
    };
  }, [accountId, enabled]);
}
