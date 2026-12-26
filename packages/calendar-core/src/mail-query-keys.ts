export const mailKeys = {
  all: ["mail"] as const,
  config: () => [...mailKeys.all, "config"] as const,
  messages: () => [...mailKeys.all, "messages"] as const,
  mailboxMessages: (mailboxId: string | null) =>
    [...mailKeys.messages(), mailboxId] as const,
  message: (messageId: string) =>
    [...mailKeys.all, "message", messageId] as const,
  pictures: (messageId: string) =>
    [...mailKeys.message(messageId), "pictures"] as const,
  embeddedPgp: (messageId: string) =>
    [...mailKeys.message(messageId), "embedded-pgp"] as const,
  files: () => [...mailKeys.all, "files"] as const,
  listedFiles: (messageIds: string[]) =>
    [...mailKeys.all, "listed-files", messageIds] as const,
  threads: () => [...mailKeys.all, "threads"] as const,
  thread: (threadId: string | null) =>
    [...mailKeys.threads(), threadId] as const,
  hiddenMailboxIds: () => [...mailKeys.all, "hiddenMailboxIds"] as const,
  syncedSettings: () => [...mailKeys.all, "syncedSettings"] as const,
  vacationResponse: () => [...mailKeys.all, "vacation-response"] as const,
  maskedAddresses: () => [...mailKeys.all, "masked-addresses"] as const,
  filters: (userId: string | null) => [...mailKeys.all, "filters", userId] as const,
  scheduledSends: () => [...mailKeys.all, "scheduled-sends"] as const,
};
