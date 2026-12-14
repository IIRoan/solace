import type { JmapEmailMessage } from "./mail-jmap-types";
import {
  classifyMessageEncryption,
  extractMessageBodies,
} from "./mail-message-bodies";
import { containsArmoredPgpMessage } from "./mail-pgp-layers";
import { splitPlaintextQuote } from "./mail-quoted-text";

export const ENCRYPTED_MAIL_PREVIEW_PLACEHOLDER = "Encrypted message";

export type DecryptedMailPreviewContent = {
  text?: string | null;
  html?: string | null;
  /** `text` is undecoded MIME source, because the message has no text part. */
  rawMimeFallback?: boolean;
};

type PreviewMessage = Pick<
  JmapEmailMessage,
  | "attachments"
  | "bodyStructure"
  | "bodyValues"
  | "htmlBody"
  | "textBody"
  | "preview"
>;

function finalizePreview(raw: string): string {
  if (!raw.trim()) {
    return "";
  }
  if (containsArmoredPgpMessage(raw)) {
    return "";
  }
  return splitPlaintextQuote(raw).body.replace(/\s+/g, " ").trim();
}

/** True when conversation/list preview needs local decryption. */
export function messageNeedsDecryptedPreview(message: PreviewMessage): boolean {
  const state = classifyMessageEncryption(message);
  if (state === "inline_pgp" || state === "pgp_mime") {
    return true;
  }
  return containsArmoredPgpMessage(message.preview);
}

/** Build a one-line list/thread preview, reading HTML with the platform's `htmlToText`. Never returns raw PGP armor. */
export function buildMailPreviewSnippet(
  message: PreviewMessage,
  decrypted: DecryptedMailPreviewContent | null | undefined,
  htmlToText: (html: string) => string,
): string {
  if (decrypted?.text?.trim() && !decrypted.rawMimeFallback) {
    return finalizePreview(decrypted.text);
  }
  if (decrypted?.html?.trim()) {
    return finalizePreview(htmlToText(decrypted.html));
  }

  const bodies = extractMessageBodies(message);
  const raw =
    bodies.html && !bodies.text
      ? htmlToText(bodies.html)
      : (bodies.text ?? message.preview ?? "");

  const preview = finalizePreview(raw);
  if (preview) {
    return preview;
  }

  if (messageNeedsDecryptedPreview(message) || containsArmoredPgpMessage(raw)) {
    return ENCRYPTED_MAIL_PREVIEW_PLACEHOLDER;
  }

  return "";
}
