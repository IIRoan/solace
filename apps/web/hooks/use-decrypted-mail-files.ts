import { skipToken, useQuery, type QueryClient } from "@tanstack/react-query";
import { hasDecryptedFile, type KnownMailFiles } from "@workspace/calendar-core";
import { mailQueryKeys } from "@/lib/mail/mail-query-keys";
import type { MailAttachment } from "@/lib/mail/types";

const NONE: KnownMailFiles = new Map();

/** Remembers in memory, by id alone, whether mail this device decrypted holds a file; the decrypted copy itself is soon dropped. */
export function noteDecryptedMailFiles(
  queryClient: QueryClient,
  messageId: string,
  attachments: readonly MailAttachment[] | null | undefined,
): void {
  const hasFile = hasDecryptedFile(attachments);
  queryClient.setQueryData<KnownMailFiles>(mailQueryKeys.decryptedFiles(), (known = NONE) =>
    known.get(messageId) === hasFile ? known : new Map(known).set(messageId, hasFile),
  );
}

/** Which encrypted messages hold a file as far as this device has read them, which nothing the server lists can tell. */
export function useDecryptedMailFiles(): KnownMailFiles {
  const { data } = useQuery<KnownMailFiles>({
    queryKey: mailQueryKeys.decryptedFiles(),
    queryFn: skipToken,
    gcTime: Infinity,
    staleTime: Infinity,
  });
  return data ?? NONE;
}
