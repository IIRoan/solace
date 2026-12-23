import { mailKeys } from "@workspace/calendar-core";

export const mailQueryKeys = {
  ...mailKeys,
  accountStatus: (userId: string) =>
    [...mailQueryKeys.all, "account-status", userId] as const,
  settingsMailbox: (userId: string | null, needsConnection: boolean) =>
    [...mailKeys.all, "settings-mailbox", userId, needsConnection ? "connection" : "identities"] as const,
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
  maskedAddresses: (userId: string | null) =>
    [...mailKeys.maskedAddresses(), userId] as const,
  scheduledSends: (userId: string | null) =>
    [...mailKeys.scheduledSends(), userId] as const,
} as const;

import type { MailSearchFilters } from "@/lib/mail/mail-search-filter";
import type { JmapEmailMessage } from "@/lib/mail/types";

export type MailMailboxMessagesCache = {
  messages: JmapEmailMessage[];
  total: number;
};
