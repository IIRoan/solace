import { containsArmoredPgpMessage, splitPlaintextQuote, stripHtmlTags } from "@workspace/calendar-core";
import {
  classifyMessageEncryption,
  extractMessageBodies,
} from "./message-security";
import type { JmapEmailMessage } from "./types";

export const ENCRYPTED_MAIL_PREVIEW_PLACEHOLDER = "Encrypted message";

export type DecryptedMailPreviewContent = {
  text?: string | null;
  html?: string | null;
  /** `text` is undecoded MIME source, because the message has no text part. */
  rawMimeFallback?: boolean;
};

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function finalizePreview(raw: string): string {
  if (!raw.trim()) {
    return "";
  }
  if (containsArmoredPgpMessage(raw)) {
    return "";
  }
  return collapseWhitespace(splitPlaintextQuote(raw).body);
}

/** True when conversation/list preview needs local decryption. */
export function messageNeedsDecryptedPreview(
  message: Pick<
    JmapEmailMessage,
    | "attachments"
    | "bodyStructure"
    | "bodyValues"
    | "htmlBody"
    | "textBody"
    | "preview"
  >,
): boolean {
  const state = classifyMessageEncryption(message);
  if (state === "inline_pgp" || state === "pgp_mime") {
    return true;
  }
  return containsArmoredPgpMessage(message.preview);
}

/** Build a one-line list/thread preview. Never returns raw PGP armor. */
export function buildMailPreviewSnippet(
  message: JmapEmailMessage,
  decrypted?: DecryptedMailPreviewContent | null,
): string {
  if (decrypted?.text?.trim() && !decrypted.rawMimeFallback) {
    return finalizePreview(decrypted.text);
  }
  if (decrypted?.html?.trim()) {
    return finalizePreview(stripHtmlTags(decrypted.html));
  }

  const bodies = extractMessageBodies(message);
  let raw: string;
  if (bodies.html && !bodies.text) {
    raw = stripHtmlTags(bodies.html);
  } else {
    raw = bodies.text ?? message.preview ?? "";
  }

  const preview = finalizePreview(raw);
  if (preview) {
    return preview;
  }

  if (messageNeedsDecryptedPreview(message) || containsArmoredPgpMessage(raw)) {
    return ENCRYPTED_MAIL_PREVIEW_PLACEHOLDER;
  }

  return "";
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
