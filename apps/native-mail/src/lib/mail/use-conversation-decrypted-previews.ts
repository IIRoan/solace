import { useEffect } from "react";
import {
  useQueries,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { decryptedMailHasFile } from "@workspace/calendar-core";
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

/** Whether encrypted mail holds a file; its content is dropped again, because a list may ask this of many messages. */
export async function readMailHasFile(queryClient: QueryClient, runtime: MailRuntime, message: JmapEmailMessage): Promise<boolean> {
  const encryption = classifyMessageEncryption(message);
  if (encryption !== "inline_pgp" && encryption !== "pgp_mime") throw new Error("Mail cannot be opened");
  const opened = queryClient.getQueryData<MailDecryptResult>(QUERY_KEYS.mailDecrypted(message.id));
  if (opened && !opened.offlinePreviewOnly) return decryptedMailHasFile(opened);
  return decryptedMailHasFile(await withPreviewDecryptSlot(() => decryptEncryptedMessage(runtime, message)));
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

function previewQueries(
  runtime: MailRuntime | undefined,
  messages: JmapEmailMessage[],
  selectedMessageId: string | null,
  hasSelectedContent: boolean,
) {
  const encryptedMessages = messages.filter((message) => messageNeedsDecryptedPreview(message));
  const queries = encryptedMessages.map((message) => {
    const encryption = classifyMessageEncryption(message);
    const hasSelectedDecrypt =
      message.id === selectedMessageId &&
      hasSelectedContent;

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

  return { encryptedMessages, queries };
}

const snippets = new WeakMap<MailDecryptResult, WeakMap<JmapEmailMessage, string>>();

function cachedSnippet(message: JmapEmailMessage, data: MailDecryptResult) {
  const byMessage = snippets.get(data) ?? new WeakMap<JmapEmailMessage, string>();
  const cached = byMessage.get(message);
  if (cached !== undefined) return cached;
  const shown = limitMailDisplayContent({
    text: data.plaintext,
    html: data.html,
    truncated: data.truncated,
  });
  const snippet = listPreviewSnippet(message, {
    text: shown.text,
    html: shown.html,
    rawMimeFallback: data.rawMimeFallback,
  });
  byMessage.set(message, snippet);
  snippets.set(data, byMessage);
  return snippet;
}

function buildPreviews(
  encryptedMessages: JmapEmailMessage[],
  results: UseQueryResult<MailDecryptResult>[],
  selectedMessageId: string | null,
  selectedDecrypted: DecryptedMailPreviewContent | null,
): ConversationDecryptedContent {
  const previews: Record<string, string> = {};
  const attachments: Record<string, JmapAttachment[]> = {};
  for (const [index, message] of encryptedMessages.entries()) {
    const data = results[index]?.data;
    if (data) attachments[message.id] = data.attachments ?? [];
    const override = message.id === selectedMessageId ? selectedDecrypted : null;
    const snippet = override
      ? listPreviewSnippet(message, override)
      : data && cachedSnippet(message, data);
    if (snippet) {
      previews[message.id] = snippet;
    }
  }
  return { previews, attachments };
}

export function useConversationDecryptedPreviews(
  runtime: MailRuntime | undefined,
  messages: JmapEmailMessage[],
  selected?: SelectedDecryptedPreview,
): ConversationDecryptedContent {
  const queryClient = useQueryClient();
  const selectedMessageId = selected?.messageId ?? null;
  const selectedDecrypted = selected?.decrypted ?? null;

  const { queries, encryptedMessages } = previewQueries(
    runtime,
    messages,
    selectedMessageId,
    Boolean(selectedDecrypted?.text || selectedDecrypted?.html),
  );
  const content = useQueries({
    queries: queries.map((query) => ({ ...query, enabled: false })),
    combine: (results: UseQueryResult<MailDecryptResult>[]) =>
      buildPreviews(encryptedMessages, results, selectedMessageId, selectedDecrypted),
  });

  useEffect(() => {
    let cancelled = false;
    for (const query of queries) {
      if (!query.enabled) continue;
      // Queue before starting the shared query so the reader can decrypt immediately.
      void withPreviewDecryptSlot(async () => {
        if (!cancelled) await queryClient.prefetchQuery(query);
      }).catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [queries, queryClient]);

  return content;
}
