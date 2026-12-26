"use client";

import { useQueries, useQueryClient } from "@tanstack/react-query";
import {
  decryptedMailHasFile,
  type MailDemoConfig,
} from "@workspace/calendar-core";
import { limitMailDisplayContent } from "@workspace/calendar-core/mail-mime-limits";
import { createLogger } from "@workspace/logger";
import { noteMailFiles, useListedMailFiles as useListedFiles } from "@workspace/calendar-client/use-mail-files";
import { getActiveE2eeSession } from "@/lib/e2ee-session";
import { isPrivateContentIndexEnabled } from "@/lib/search/private-index-flags";
import { loadPrivateTitleIndex } from "@/lib/search/private-title-index";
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

function isPgpMail(message: JmapEmailMessage): boolean {
  const encryption = classifyMessageEncryption(message);
  return encryption === "inline_pgp" || encryption === "pgp_mime";
}

async function resolveDecryptedPreview(input: {
  message: JmapEmailMessage;
  client: StalwartJmapClient;
  session: JmapSession;
  config: MailDemoConfig | null | undefined;
  queryClient: ReturnType<typeof useQueryClient>;
}): Promise<ConversationMessageContent> {
  const fullMessage = await loadMessageForPreview(input);

  if (isPgpMail(fullMessage)) {
    try {
      const decrypted = await decryptMessageForCompose({
        client: input.client,
        session: input.session,
        message: fullMessage,
        config: input.config,
      });
      noteMailFiles(input.queryClient, new Map([[input.message.id, decryptedMailHasFile(decrypted)]]));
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

/** Which encrypted mail of a list that asks for files holds one. */
export function useListedMailFiles(
  mailbox: { client: StalwartJmapClient; session: JmapSession } | null,
  messages: JmapEmailMessage[],
  enabled: boolean,
) {
  const queryClient = useQueryClient();
  return useListedFiles({
    messages,
    enabled: enabled && mailbox !== null,
    readIndex: async () => {
      const accountId = isPrivateContentIndexEnabled() ? getActiveE2eeSession()?.userId : undefined;
      return accountId ? (await loadPrivateTitleIndex(accountId)).documents : [];
    },
    readFile: async (message) => {
      if (!mailbox) throw new Error("Mail session not available");
      const fullMessage = await loadMessageForPreview({ message, ...mailbox, queryClient });
      if (!isPgpMail(fullMessage)) throw new Error("Mail cannot be opened");
      return decryptedMailHasFile(await decryptMessageForCompose({ ...mailbox, message: fullMessage, config: null }));
    },
  });
}
