"use client";

import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  mayHoldMailFile,
  messageHasVisibleAttachments,
  runTasksWithConcurrencyLimit,
  type KnownMailFiles,
  type MailDemoConfig,
} from "@workspace/calendar-core";
import { limitMailDisplayContent } from "@workspace/calendar-core/mail-mime-limits";
import { createLogger } from "@workspace/logger";
import { noteDecryptedMailFiles, useDecryptedMailFiles } from "@/hooks/use-decrypted-mail-files";
import { decryptMessageForCompose } from "@/lib/mail/decrypt-message-for-compose";
import {
  buildMailPreviewSnippet,
  messageNeedsDecryptedPreview,
  type DecryptedMailPreviewContent,
} from "@/lib/mail/mail-preview";
import {
  fetchMailMessageById,
  findCachedMailMessage,
} from "@/lib/mail/mail-message-query";
import { messageHasLoadedBody } from "@workspace/calendar-core";
import { mailQueryKeys } from "@/lib/mail/mail-query-keys";
import {
  classifyMessageEncryption,
  extractMessageBodies,
} from "@/lib/mail/message-security";
import type { StalwartJmapClient } from "@/lib/mail/jmap-client";
import type {
  JmapEmailMessage,
  JmapSession,
  MailAttachment,
} from "@/lib/mail/types";

const log = createLogger("conversation-decrypted-previews");

type UseConversationDecryptedPreviewsInput = {
  messages: JmapEmailMessage[];
  client: StalwartJmapClient | null | undefined;
  session: JmapSession | null | undefined;
  config: MailDemoConfig | null | undefined;
  selectedMessageId?: string | null;
};

type ConversationMessageContent = DecryptedMailPreviewContent & {
  attachments?: MailAttachment[];
};

type ConversationDecryptedContent = {
  previews: Record<string, string>;
  /** Attachments per thread message, known once a message is decrypted or loaded in full. */
  attachments: Record<string, MailAttachment[]>;
  /** True while an earlier message's preview is still being decrypted for the first time. */
  loading: boolean;
};

async function loadMessageForPreview(input: {
  message: JmapEmailMessage;
  client: StalwartJmapClient;
  session: JmapSession;
  queryClient: ReturnType<typeof useQueryClient>;
}): Promise<JmapEmailMessage> {
  if (messageHasLoadedBody(input.message)) {
    return input.message;
  }
  const cached = findCachedMailMessage(input.queryClient, input.message.id);
  if (cached && messageHasLoadedBody(cached)) {
    return cached;
  }
  return fetchMailMessageById(input.queryClient, {
    client: input.client,
    session: input.session,
    messageId: input.message.id,
    requireBody: true,
  });
}

async function resolveDecryptedPreview(input: {
  message: JmapEmailMessage;
  client: StalwartJmapClient;
  session: JmapSession;
  config: MailDemoConfig | null | undefined;
  queryClient: ReturnType<typeof useQueryClient>;
}): Promise<ConversationMessageContent> {
  const fullMessage = await loadMessageForPreview(input);
  const encryption = classifyMessageEncryption(fullMessage);

  if (encryption === "inline_pgp" || encryption === "pgp_mime") {
    try {
      const decrypted = await decryptMessageForCompose({
        client: input.client,
        session: input.session,
        message: fullMessage,
        config: input.config,
      });
      noteDecryptedMailFiles(input.queryClient, input.message.id, decrypted.attachments);
      return { ...decrypted, ...limitMailDisplayContent(decrypted) };
    } catch {
      log.warn("Failed to decrypt conversation preview", {
        messageId: input.message.id,
      });
      return { text: null, html: null };
    }
  }

  // List preview can look armored while the full body is plaintext.
  const bodies = extractMessageBodies(fullMessage);
  return {
    text: bodies.text,
    html: bodies.html,
    attachments: fullMessage.attachments ?? [],
  };
}

export function useConversationDecryptedPreviews(
  input: UseConversationDecryptedPreviewsInput,
): ConversationDecryptedContent {
  const queryClient = useQueryClient();
  const {
    messages,
    client,
    session,
    config,
    selectedMessageId,
  } = input;

  const encryptedMessages = messages.filter((message) =>
    messageNeedsDecryptedPreview(message),
  );

  const { byId: decryptedById, loading } = useQueries({
    queries: encryptedMessages.map((message) => {
      return {
        queryKey: mailQueryKeys.decryptedPreview(message.id),
        enabled: Boolean(client && session) && message.id !== selectedMessageId,
        retry: 1,
        staleTime: Infinity,
        gcTime: 5 * 60 * 1000,
        queryFn: (): Promise<ConversationMessageContent> => {
          if (!client || !session) {
            throw new Error("Mail session not available");
          }
          return resolveDecryptedPreview({
            message,
            client,
            session,
            config,
            queryClient,
          });
        },
      };
    }),
    combine: (results) => {
      const byId = new Map<string, ConversationMessageContent>();
      for (let index = 0; index < encryptedMessages.length; index += 1) {
        const message = encryptedMessages[index];
        const data = results[index]?.data;
        if (message && data) {
          byId.set(message.id, data);
        }
      }
      return { byId, loading: results.some((result) => result.isLoading) };
    },
  });

  const previews: Record<string, string> = {};
  const attachments: Record<string, MailAttachment[]> = {};
  for (const message of messages) {
    const loaded = decryptedById.get(message.id)?.attachments;
    if (loaded) {
      attachments[message.id] = loaded;
    } else if (!messageNeedsDecryptedPreview(message) && message.attachments) {
      attachments[message.id] = message.attachments;
    }
  }
  for (const message of encryptedMessages) {
    const decrypted = decryptedById.get(message.id) ?? null;
    if (!decrypted) {
      continue;
    }
    const snippet = buildMailPreviewSnippet(message, decrypted);
    if (snippet) {
      previews[message.id] = snippet;
    }
  }
  return { previews, attachments, loading };
}

/** Reads the encrypted mail of a list that asks for files, a few at a time, so each message stays only if it holds one. */
export function useListedMailFiles(
  mailbox: { client: StalwartJmapClient; session: JmapSession } | null,
  messages: JmapEmailMessage[],
  enabled: boolean,
): KnownMailFiles {
  const queryClient = useQueryClient();
  const files = useDecryptedMailFiles();
  const sealed = enabled
    ? messages.filter((message) => mayHoldMailFile(message) && !messageHasVisibleAttachments(message))
    : [];
  useQuery({
    queryKey: mailQueryKeys.listedFiles(sealed.map((message) => message.id)),
    enabled: mailbox !== null && sealed.length > 0,
    staleTime: Infinity,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!mailbox) throw new Error("Mail session not available");
      const known = queryClient.getQueryData<KnownMailFiles>(mailQueryKeys.decryptedFiles());
      await runTasksWithConcurrencyLimit(
        sealed.map((message) => async () => {
          if (signal.aborted || known?.has(message.id)) return;
          await resolveDecryptedPreview({ message, ...mailbox, config: null, queryClient }).catch(() => undefined);
        }),
        2,
      );
      return null;
    },
  });
  return files;
}
