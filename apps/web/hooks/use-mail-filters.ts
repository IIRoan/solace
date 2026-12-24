"use client";

import { useMailFilterController, type MailFilterController } from "@workspace/calendar-client/use-mail-filters";
import { toast } from "@workspace/ui/lib/toast";
import type { MailConnection } from "@/hooks/use-mail-vacation-response";
import { mailQueryKeys } from "@/lib/mail/mail-query-keys";

/** Blocked and allowed senders and rules, read from and saved to the mail server. */
export function useMailFilters(connection: MailConnection | null, userId: string | null): MailFilterController {
  return useMailFilterController(mailQueryKeys.filters(userId), userId ? connection : null, {
    saved: (message, undo) => toast.success(message, { action: { label: "Undo", onClick: undo } }),
    failed: (message) => toast.error(message),
  });
}

export type MailFiltersController = MailFilterController;
