import { mailKeys } from "@workspace/calendar-core";

export const mailQueryKeys = {
  ...mailKeys,
  accountStatus: (userId: string) =>
    [...mailQueryKeys.all, "account-status", userId] as const,
  settingsMailbox: (userId: string | null, autoReply: boolean) =>
    [...mailKeys.all, "settings-mailbox", userId, autoReply ? "vacation" : "identities"] as const,
  inboxSummary: (userId: string | null) =>
    [...mailQueryKeys.all, "inbox-summary", userId] as const,
  threadMessages: mailKeys.thread,
  inlineSearches: () => [...mailQueryKeys.all, "inline-search"] as const,
  inlineSearchWithFilters: (
    mailboxId: string | null,
    query: string,
    filters: MailSearchFilters,
  ) =>
    [
      ...mailQueryKeys.inlineSearches(),
      mailboxId,
      query,
      filters,
    ] as const,
  messageWithBody: (messageId: string, requireBody: boolean) =>
    [
      ...mailQueryKeys.message(messageId),
      requireBody ? "full" : "preview",
    ] as const,
  decryptedPreview: (messageId: string) =>
    [...mailQueryKeys.message(messageId), "decrypted-preview"] as const,
  syncedSettings: (userId: string | null) =>
    [...mailKeys.syncedSettings(), userId] as const,
  vacationResponse: (userId: string | null) =>
    [...mailKeys.vacationResponse(), userId] as const,
  scheduledSends: (userId: string | null) =>
    [...mailKeys.scheduledSends(), userId] as const,
} as const;

import type { MailSearchFilters } from "@/lib/mail/mail-search-filter";
import type { JmapEmailMessage } from "@/lib/mail/types";

export type MailMailboxMessagesCache = {
  messages: JmapEmailMessage[];
  total: number;
  /** When the oldest mail of the loaded pages came in, kept once that mail has left the list. */
  loadedTo?: string;
};
