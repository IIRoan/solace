import { File } from "expo-file-system";
import { getErrorMessage, getOutgoingAttachmentSizeError, listCidPictures } from "@workspace/calendar-core";
import { releaseCachedAttachment, writeAttachmentToCache } from "./attachment-cache";
import { createForwardedAttachment, type PendingComposeAttachment } from "./compose-attachments";
import type { MailDecryptResult } from "./mail-crypto";
import type { MailRuntime } from "./mail-runtime";
import { decryptEncryptedMessage } from "./mail-sender-key";
import { classifyMessageEncryption, resolveDisplayAttachments } from "./message-security";
import { stripPickedImageMetadata } from "./strip-image-metadata";
import type { JmapAttachment, JmapEmailMessage } from "./types";

/** The files the reader lists for a mail; pictures its text shows already travel inside the quote. */
export async function listForwardedFiles(
  runtime: MailRuntime,
  message: JmapEmailMessage,
  cached: MailDecryptResult | undefined,
): Promise<JmapAttachment[]> {
  const encryption = classifyMessageEncryption(message);
  const readDecrypted = () =>
    cached && !cached.offlinePreviewOnly ? cached : decryptEncryptedMessage(runtime, message);
  const decrypted = encryption === "inline_pgp" || encryption === "pgp_mime" ? await readDecrypted() : null;
  const pictures = new Set(listCidPictures(message).map(({ blobId }) => blobId));
  return resolveDisplayAttachments({
    encryption,
    isDecrypting: false,
    decryptSucceeded: true,
    decryptedAttachments: decrypted?.attachments,
    messageAttachments: message.attachments,
  }).filter(({ blobId, unlisted }) => !unlisted && !(blobId && pictures.has(blobId)));
}

type ForwardedFilesOptions = {
  runtime: MailRuntime;
  messageId: string;
  maxBytes: number | undefined;
  /** Photos are re-encoded like picked ones unless this is null. */
  reportStripNotice: ((notice: string) => void) | null;
  signal: AbortSignal;
  onAttach: (attachment: PendingComposeAttachment) => void;
  onError: (message: string) => void;
};

async function readForwardedFile(
  attachment: JmapAttachment,
  cacheKey: string,
  { runtime, maxBytes, reportStripNotice, signal }: ForwardedFilesOptions,
): Promise<PendingComposeAttachment> {
  const assertFits = (name: string, size: number) => {
    const sizeError = getOutgoingAttachmentSizeError(name, size, maxBytes);
    if (sizeError) throw new Error(sizeError);
  };
  assertFits(attachment.name ?? "", attachment.size ?? 0);
  const cached = await writeAttachmentToCache({ attachment, cacheKey, runtime, signal });
  const read = async () => {
    const file = { name: cached.fileName, type: cached.mimeType, bytes: await new File(cached.uri).bytes() };
    const { notice, ...sent } = reportStripNotice ? await stripPickedImageMetadata(cached.uri, file) : { ...file, notice: undefined };
    if (notice) reportStripNotice?.(notice);
    assertFits(sent.name, sent.bytes.byteLength);
    return createForwardedAttachment(sent);
  };
  // The cached copy is readable, so it never outlives this read; a failed removal is retried on resume.
  return read().finally(() => releaseCachedAttachment(cached).catch(() => undefined));
}

/** Attaches the files of a forwarded mail, each on its own, so one that fails never drops the others. */
export async function attachForwardedFiles(files: JmapAttachment[], options: ForwardedFilesOptions): Promise<void> {
  for (const [index, attachment] of files.entries()) {
    if (options.signal.aborted) return;
    // oxlint-disable-next-line react-doctor/async-await-in-loop -- one file in memory at a time, attached in the order listed.
    await readForwardedFile(attachment, `${options.messageId}:forward:${index}`, options).then(
      options.onAttach,
      (error: unknown) =>
        options.onError(`Could not attach "${attachment.name?.trim() || "attachment"}". ${getErrorMessage(error, "")}`.trim()),
    );
  }
}
