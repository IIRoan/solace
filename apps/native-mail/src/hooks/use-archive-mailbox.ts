import { useQueryClient } from "@tanstack/react-query";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import { sortMailboxes } from "../lib/mail/mail-helpers";
import type { MailRuntime } from "../lib/mail/mail-runtime";

/** Resolves the Archive folder's id, creating the folder the first time mail is archived. */
export function useArchiveMailbox(runtime: MailRuntime | undefined) {
  const queryClient = useQueryClient();
  return async (): Promise<string> => {
    if (!runtime) throw new Error("Mail is still loading.");
    const archive = await runtime.client.ensureArchiveMailbox(
      runtime.session,
      runtime.mailboxes,
    );
    queryClient.setQueryData<MailRuntime>(QUERY_KEYS.mailRuntime(), (current) =>
      current && !current.mailboxes.some((mailbox) => mailbox.id === archive.id)
        ? { ...current, mailboxes: sortMailboxes([...current.mailboxes, archive]) }
        : current,
    );
    return archive.id;
  };
}
