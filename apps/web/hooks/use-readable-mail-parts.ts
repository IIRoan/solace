"use client";

import { useQuery } from "@tanstack/react-query";
import { useEmbeddedPgpText } from "@workspace/calendar-client/use-embedded-pgp-text";
import { useMailPictures } from "@workspace/calendar-client/use-mail-pictures";
import { classifyMessageEncryption, listCalendarAttachmentCandidates } from "@workspace/calendar-core";
import type { StalwartJmapClient } from "@/lib/mail/jmap-client";
import { withCalendarContents } from "@/lib/mail/mail-app-helpers";
import { captureMailVerificationContext } from "@/lib/mail/mail-sender-verification";
import { mailCryptoWorkerClient } from "@/lib/mail/worker-client";
import { mailQueryKeys } from "@/lib/mail/mail-query-keys";
import type { JmapEmailMessage, JmapSession } from "@/lib/mail/types";

type Mailbox = { client: Pick<StalwartJmapClient, "downloadBlob" | "getBlobAsText">; session: JmapSession };

/** What the body of an open unencrypted mail leaves out: an encrypted message inside its text, the pictures its HTML names and the text of its calendar files. */
export function useReadableMailParts(message: JmapEmailMessage | null, mailbox: Mailbox | null) {
  const { pictures, isLoading } = useMailPictures(
    message,
    mailbox &&
      (async ({ blobId, name, type }) => {
        const blob = await mailbox.client.downloadBlob(mailbox.session, blobId, name || "inline", type || "application/octet-stream");
        return new Uint8Array(await blob.arrayBuffer());
      }),
  );
  const text = useEmbeddedPgpText(
    message,
    mailbox &&
      ((armoredMessage) =>
        mailCryptoWorkerClient.decryptMessage({
          armoredMessage,
          expectedVaultFingerprint: captureMailVerificationContext().fingerprint,
        })),
  );
  const calendars = message && classifyMessageEncryption(message) === "plain" ? listCalendarAttachmentCandidates(message) : [];
  const { data: contents, isLoading: calendarsLoading } = useQuery({
    queryKey: mailQueryKeys.calendarContents(message?.id ?? ""),
    queryFn: async () => {
      if (!mailbox) return {};
      const texts = await Promise.all(calendars.map(({ blobId }) => mailbox.client.getBlobAsText(mailbox.session, blobId)));
      return Object.fromEntries(calendars.map(({ blobId }, index) => [blobId, texts[index]]));
    },
    enabled: Boolean(mailbox) && calendars.length > 0,
    retry: false,
    staleTime: Infinity,
  });
  const files = pictures?.attachments ?? message?.attachments ?? [];
  let attachments = pictures?.attachments ?? null;
  if (calendarsLoading) attachments = files.filter(({ blobId }) => !calendars.some((calendar) => calendar.blobId === blobId));
  else if (contents) attachments = withCalendarContents(files, calendars, contents);
  // The opened text replaces an HTML version, which still shows the sealed one.
  return { text, html: text === null ? (pictures?.html ?? null) : "", attachments, picturesLoading: isLoading };
}
