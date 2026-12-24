import { skipToken, useQuery, type QueryClient } from "@tanstack/react-query";
import { hasDecryptedFile } from "@workspace/calendar-core";
import { mailQueryKeys } from "@/lib/mail/mail-query-keys";
import type { MailAttachment } from "@/lib/mail/types";

const NONE: ReadonlySet<string> = new Set();

/** Remembers in memory, by id alone, that mail this device decrypted holds a file; the decrypted copy itself is soon dropped. */
export function noteDecryptedMailFiles(
  queryClient: QueryClient,
  messageId: string,
  attachments: readonly MailAttachment[] | null | undefined,
): void {
  if (!hasDecryptedFile(attachments)) return;
  queryClient.setQueryData<ReadonlySet<string>>(mailQueryKeys.decryptedFiles(), (known = NONE) =>
    known.has(messageId) ? known : new Set(known).add(messageId),
  );
}

/** Ids of the encrypted messages known to hold a file, which nothing the server lists can tell. */
export function useDecryptedMailFiles(): ReadonlySet<string> {
  const { data } = useQuery<ReadonlySet<string>>({
    queryKey: mailQueryKeys.decryptedFiles(),
    queryFn: skipToken,
    gcTime: Infinity,
    staleTime: Infinity,
  });
  return data ?? NONE;
}
