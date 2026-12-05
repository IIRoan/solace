import { useEffect } from "react";
import {
  useQueries,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { limitMailDisplayContent } from "@workspace/calendar-core/mail-mime-limits";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import type { MailDecryptResult } from "./mail-crypto";
import {
  listPreviewSnippet,
  messageNeedsDecryptedPreview,
  type DecryptedMailPreviewContent,
} from "./mail-preview";
import { classifyMessageEncryption } from "./message-security";
import { decryptEncryptedMessage } from "./mail-sender-key";
import type { JmapAttachment, JmapEmailMessage } from "./types";
import type { MailRuntime } from "./mail-runtime";

const MAX_CONCURRENT_PREVIEW_DECRYPTS = 2;
let activePreviewDecrypts = 0;
const queuedPreviewDecrypts: (() => void)[] = [];

/** Keeps list previews from saturating the JS thread and network while the reader decrypts. */
async function withPreviewDecryptSlot<T>(task: () => Promise<T>): Promise<T> {
  if (activePreviewDecrypts >= MAX_CONCURRENT_PREVIEW_DECRYPTS) {
    // The releasing task hands its slot over, so the count stays accurate.
    await new Promise<void>((resolve) => queuedPreviewDecrypts.push(resolve));
  } else {
    activePreviewDecrypts += 1;
  }
  try {
    return await task();
  } finally {
    const next = queuedPreviewDecrypts.shift();
    if (next) {
      next();
    } else {
      activePreviewDecrypts -= 1;
    }
  }
}

type SelectedDecryptedPreview = {
  messageId: string | null;
  decrypted: DecryptedMailPreviewContent | null;
};

type ConversationDecryptedContent = {
  previews: Record<string, string>;
  /** Decrypted attachments of conversation messages whose decrypt has landed, by message id. */
  attachments: Record<string, JmapAttachment[]>;
};

export function useConversationDecryptedPreviews(
  runtime: MailRuntime | undefined,
  messages: JmapEmailMessage[],
  selected?: SelectedDecryptedPreview,
): ConversationDecryptedContent {
  const queryClient = useQueryClient();
  const selectedMessageId = selected?.messageId ?? null;
  const selectedDecrypted = selected?.decrypted ?? null;

  const encryptedMessages = messages.filter((message) => messageNeedsDecryptedPreview(message));

  // A stable combine keeps the map (and every list row) unchanged until a decrypt actually lands.
  const combineDecrypted = (results: UseQueryResult<MailDecryptResult>[]) => {
    const map = new Map<
      string,
      DecryptedMailPreviewContent & { attachments: JmapAttachment[] }
    >();
    for (let index = 0; index < encryptedMessages.length; index += 1) {
      const message = encryptedMessages[index];
      const data = results[index]?.data;
      if (message && data) {
        const shown = limitMailDisplayContent({
          text: data.plaintext,
          html: data.html,
          truncated: data.truncated,
        });
        map.set(message.id, {
          text: shown.text,
          html: shown.html,
          rawMimeFallback: data.rawMimeFallback,
          attachments: data.attachments ?? [],
        });
      }
    }
    return map;
  };

  const queries = encryptedMessages.map((message) => {
    const encryption = classifyMessageEncryption(message);
    const hasSelectedDecrypt =
      message.id === selectedMessageId &&
      Boolean(selectedDecrypted?.text || selectedDecrypted?.html);

    return {
      queryKey: QUERY_KEYS.mailDecrypted(message.id),
      enabled:
        Boolean(runtime) &&
        (encryption === "inline_pgp" || encryption === "pgp_mime") &&
        !hasSelectedDecrypt,
      retry: 1,
      staleTime: Infinity,
      gcTime: 5 * 60 * 1000,
      queryFn: async (): Promise<MailDecryptResult> => {
        if (!runtime) {
          throw new Error("Runtime not available");
        }
        return decryptEncryptedMessage(runtime, message);
      },
    };
  });

  const decryptedById = useQueries({
    queries: queries.map((query) => ({ ...query, enabled: false })),
    combine: combineDecrypted,
  });

  useEffect(() => {
    let cancelled = false;
    for (const query of queries) {
      if (!query.enabled) continue;
      // Queue before starting the shared query so the reader can decrypt immediately.
      // Prefetch failures land in the query cache, where the reader surfaces them.
      void withPreviewDecryptSlot(async () => {
        if (!cancelled) await queryClient.prefetchQuery(query);
      }).catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [queries, queryClient]);

  const previews: Record<string, string> = {};
  const attachments: Record<string, JmapAttachment[]> = {};
  for (const message of encryptedMessages) {
    const fromQuery = decryptedById.get(message.id);
    if (fromQuery) {
      attachments[message.id] = fromQuery.attachments;
    }
    const selectedOverride =
      message.id === selectedMessageId ? selectedDecrypted : null;
    const decrypted = selectedOverride ?? fromQuery ?? null;
    if (!decrypted) {
      continue;
    }
    const snippet = listPreviewSnippet(message, decrypted);
    if (snippet) {
      previews[message.id] = snippet;
    }
  }
  return { previews, attachments };
}
