import { mailKeys } from "@workspace/calendar-core";

/** What a settings page outside Mail needs from the mailbox before it can show. */
export type SettingsMailboxNeed = "identities" | "connection";

export const mailQueryKeys = {
  ...mailKeys,
  accountStatus: (userId: string) =>
    [...mailQueryKeys.all, "account-status", userId] as const,
  settingsMailbox: (userId: string | null, need: SettingsMailboxNeed) =>
    [...mailKeys.all, "settings-mailbox", userId, need] as const,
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
  calendarContents: (messageId: string) =>
    [...mailQueryKeys.message(messageId), "calendar-contents"] as const,
  decryptedPreview: (messageId: string) =>
    [...mailQueryKeys.message(messageId), "decrypted-preview"] as const,
  decryptedFiles: () => [...mailQueryKeys.all, "decrypted-files"] as const,
  listedFiles: (messageIds: string[]) =>
    [...mailQueryKeys.all, "listed-files", messageIds] as const,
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
  /** The server has older mail than the loaded pages. */
  hasMore: boolean;
  /** The last mail of the loaded pages; older mail in the list was opened, synced or restored and says nothing about what lies between. */
  loadedTo?: Pick<JmapEmailMessage, "id" | "receivedAt">;
};
