import { useQuery } from "@tanstack/react-query";
import {
  classifyMessageEncryption,
  extractMessageBodies,
  hasMailMimeSignature,
  mailKeys,
  mailOriginalBlobId,
  splitEmbeddedPgp,
  type JmapEmailMessage,
} from "@workspace/calendar-core";

function findEmbeddedPgp(message: JmapEmailMessage | null) {
  // A signature covers the mail as sent, so signed mail is never shown with other text in it.
  if (!message || classifyMessageEncryption(message) !== "plain" || hasMailMimeSignature(message) || mailOriginalBlobId(message)) return null;
  const { text, truncated } = extractMessageBodies(message);
  return truncated ? null : splitEmbeddedPgp(text);
}

/** The text of a mail with the one encrypted message inside it opened in place; null when it holds none or it does not open. */
export function useEmbeddedPgpText(
  message: JmapEmailMessage | null,
  decrypt: ((armoredMessage: string) => Promise<{ plaintext: string | null; rawMimeFallback?: boolean }>) | null,
): string | null {
  const embedded = findEmbeddedPgp(message);
  const { data } = useQuery({
    queryKey: mailKeys.embeddedPgp(message?.id ?? ""),
    queryFn: async () => {
      if (!embedded || !decrypt) return null;
      const { plaintext, rawMimeFallback } = await decrypt(embedded.armored);
      return plaintext && !rawMimeFallback ? embedded.before + plaintext + embedded.after : null;
    },
    enabled: Boolean(decrypt) && embedded !== null,
    retry: false,
    staleTime: Infinity,
    gcTime: 5 * 60 * 1000,
  });
  return (embedded && data) || null;
}
