import {
  buildMailBodyExcerpt,
  buildMailPreviewSnippet as buildPreviewSnippet,
  looksLikeMimeMessage,
  splitHtmlQuote,
  type DecryptedMailPreviewContent as PreviewContent,
} from "@workspace/calendar-core";
import type { JmapEmailMessage } from "@/lib/mail/types";

export {
  ENCRYPTED_MAIL_PREVIEW_PLACEHOLDER,
  messageNeedsDecryptedPreview,
} from "@workspace/calendar-core";

/** Web's decrypted content does not say when its text is raw MIME, so the preview detects it. */
export type DecryptedMailPreviewContent = Omit<PreviewContent, "rawMimeFallback">;

function stripHtmlToText(html: string): string {
  const { html: cleanedHtml } = splitHtmlQuote(html);
  return buildMailBodyExcerpt({ html: cleanedHtml });
}

/** Build a one-line list/thread preview. Never returns raw PGP armor. */
export function buildMailPreviewSnippet(
  message: JmapEmailMessage,
  decrypted?: DecryptedMailPreviewContent | null,
): string {
  // An HTML-only message has its raw MIME source as text.
  const rawMimeFallback = Boolean(
    decrypted?.text &&
      decrypted.html?.trim() &&
      looksLikeMimeMessage(decrypted.text),
  );
  return buildPreviewSnippet(
    message,
    decrypted && { ...decrypted, rawMimeFallback },
    stripHtmlToText,
  );
}
