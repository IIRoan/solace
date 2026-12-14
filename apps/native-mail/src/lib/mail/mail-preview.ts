import {
  buildMailPreviewSnippet as buildPreviewSnippet,
  ENCRYPTED_MAIL_PREVIEW_PLACEHOLDER,
  stripHtmlTags,
  type DecryptedMailPreviewContent,
} from "@workspace/calendar-core";
import type { JmapEmailMessage } from "./types";

export {
  ENCRYPTED_MAIL_PREVIEW_PLACEHOLDER,
  messageNeedsDecryptedPreview,
  type DecryptedMailPreviewContent,
} from "@workspace/calendar-core";

/** Build a one-line list/thread preview. Never returns raw PGP armor. */
export function buildMailPreviewSnippet(
  message: JmapEmailMessage,
  decrypted?: DecryptedMailPreviewContent | null,
): string {
  return buildPreviewSnippet(message, decrypted, stripHtmlTags);
}

/** Inbox-row snippet that hides the "Encrypted message" placeholder so decrypted text can replace it. */
export function listPreviewSnippet(
  message: JmapEmailMessage,
  decrypted?: DecryptedMailPreviewContent | null,
): string {
  const snippet = buildMailPreviewSnippet(message, decrypted);
  if (!snippet || snippet === ENCRYPTED_MAIL_PREVIEW_PLACEHOLDER) {
    return "";
  }
  return snippet;
}
