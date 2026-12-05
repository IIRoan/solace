import {
  resolveMessageReplyRecipients,
  type MailAttachmentPreviewKind,
} from "@workspace/calendar-core";
import type { JmapEmailMessage } from "./types";

export type ReaderAttachmentIcon = "image" | "file-text" | "file";

export function readerAttachmentIcon(
  previewKind: MailAttachmentPreviewKind | null,
): ReaderAttachmentIcon {
  if (previewKind === "image") return "image";
  if (previewKind === "pdf" || previewKind === "text") return "file-text";
  return "file";
}

/** Who a reply goes to first, by name when the message gives one; null when nobody else is on it. */
export function replyTargetName(
  message: JmapEmailMessage,
  input: {
    fromEmail?: string | null;
    identities?: readonly { email: string }[];
  },
): string | null {
  const email = resolveMessageReplyRecipients(message, {
    mode: "reply",
    ...input,
  }).to[0];
  if (!email) return null;
  const named = [message.replyTo, message.from, message.to, message.cc]
    .flatMap((list) => list ?? [])
    .find(
      (address) =>
        address.email?.toLowerCase() === email && address.name?.trim(),
    );
  return named?.name?.trim() || email;
}

export function formatFileCount(count: number): string {
  return `${count} ${count === 1 ? "file" : "files"}`;
}

export function formatAttachmentCount(count: number): string {
  return `${count} ${count === 1 ? "Attachment" : "Attachments"}`;
}
