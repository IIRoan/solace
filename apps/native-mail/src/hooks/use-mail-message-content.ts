import {
  MAIL_KEY_CONTINUITY_ENABLED,
  mailSignerAddress,
  mailOriginalBlobId,
  hasMailMimeSignature,
  resolveMailAttachmentEncryption,
  resolveMailMessageContext,
  resolveMailReadState,
} from "@workspace/calendar-core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEmbeddedPgpText } from "@workspace/calendar-client/use-embedded-pgp-text";
import { useMailPictures } from "@workspace/calendar-client/use-mail-pictures";
import { limitMailDisplayContent } from "@workspace/calendar-core/mail-mime-limits";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import { useMailMessage, useMailRuntime } from "@/lib/mail/use-mail";
import {
  classifyMessageEncryption,
  extractMessageBodies,
  resolveDisplayAttachments,
} from "@/lib/mail/message-security";
import { useConversationThread } from "@/lib/mail/use-conversation-thread";
import { useConversationDecryptedPreviews } from "@/lib/mail/use-conversation-decrypted-previews";
import { decryptMailMessage, type MailDecryptResult } from "@/lib/mail/mail-crypto";
import { decryptEncryptedMessage, hasSavedExternalSigner } from "@/lib/mail/mail-sender-key";
import type { JmapAttachment, KeyedAttachment } from "@/lib/mail/types";

export function useMailMessageContent(messageId: string) {
  const queryClient = useQueryClient();
  const runtimeQuery = useMailRuntime(true);
  const runtime = runtimeQuery.data;

  const messageQuery = useMailMessage(runtime, messageId);
  const message = messageQuery.data ?? null;

  const { conversationMessages } =
    useConversationThread(runtime, message);
  const { pictures, isLoading: picturesLoading } = useMailPictures(
    message,
    runtime
      ? ({ blobId, name, type }) =>
          runtime.client.downloadBlob(runtime.session, blobId, name || "inline", type || "application/octet-stream")
      : null,
  );
  const readable = message ? extractMessageBodies(message) : null;
  const embeddedText = useEmbeddedPgpText(
    message,
    runtime ? (armoredMessage) => decryptMailMessage(messageId, armoredMessage) : null,
  );
  const withPictures = readable && pictures ? { ...readable, html: pictures.html } : readable;
  // The opened text replaces an HTML version, which still shows the sealed one.
  const bodies = readable && embeddedText !== null ? { ...readable, text: embeddedText, html: null } : withPictures;
  const encryption = message ? classifyMessageEncryption(message) : "plain";
  const readsOriginal = Boolean(message && encryption !== "inline_pgp" && mailOriginalBlobId(message));
  const signed = Boolean(message && hasMailMimeSignature(message));
  const isEncrypted = encryption !== "plain" && !readsOriginal && !(signed && encryption === "unknown_encrypted");
  const {
    data: cachedDecryptResult,
    isSuccess: isFreshDecryptSuccess,
    isLoading: isDecryptLoading,
    isFetching: isDecryptFetching,
    error: decryptQueryError,
    refetch: refetchDecrypt,
  } = useQuery<MailDecryptResult>({
    queryKey: QUERY_KEYS.mailDecrypted(messageId),
    enabled: (isEncrypted || readsOriginal) && Boolean(runtime) && Boolean(message),
    retry: 1,
    staleTime: MAIL_KEY_CONTINUITY_ENABLED ? 60_000 : Infinity,
    gcTime: 5 * 60 * 1000,
    queryFn: async () => {
      if (!runtime || !message)
        throw new Error("Runtime or message not available");
      return decryptEncryptedMessage(runtime, message);
    },
  });

  const unsignedSender = !isEncrypted && !signed && (!readsOriginal || decryptQueryError) ? mailSignerAddress(message?.from) : undefined;
  const { data: savedSigner } = useQuery({
    queryKey: QUERY_KEYS.mailUnsignedSigner(messageId),
    enabled: Boolean(runtime && unsignedSender),
    retry: false,
    staleTime: 60_000,
    queryFn: async () => runtime && unsignedSender ? hasSavedExternalSigner(unsignedSender) : false,
  });

  const hasCompleteCachedBody = Boolean(
    cachedDecryptResult && !cachedDecryptResult.offlinePreviewOnly,
  );
  const unverified: MailDecryptResult | undefined =
    !isEncrypted && (!readsOriginal || decryptQueryError) && (signed || (unsignedSender && savedSigner))
      ? {
          plaintext: bodies?.text ?? "",
          html: bodies?.html,
          signatureVerificationState: signed ? "unverified" : "not_signed",
          senderKeyTrustState: signed ? undefined : { kind: "pinned" },
          hasVerifiedSignature: false,
        }
      : undefined;
  const decryptResult: MailDecryptResult | undefined =
    MAIL_KEY_CONTINUITY_ENABLED &&
    cachedDecryptResult &&
    (isDecryptFetching || decryptQueryError)
      ? {
          ...cachedDecryptResult,
          reviewSigner: undefined,
          senderKeyTrustState: { kind: "unavailable", reason: "history" },
        }
      : cachedDecryptResult ?? unverified;
  const isDecryptSuccess = isFreshDecryptSuccess || hasCompleteCachedBody;

  const selectedDecryptedPreview = decryptResult
    ? {
        text: decryptResult.plaintext,
        html: decryptResult.html,
        rawMimeFallback: decryptResult.rawMimeFallback,
      }
    : null;

  const { html: htmlContent, text: plainContent } = limitMailDisplayContent({
    html: decryptResult?.html ?? (isEncrypted || decryptResult ? null : (bodies?.html ?? null)),
    text:
      decryptResult ? decryptResult.plaintext : (isEncrypted ? null : (bodies?.text ?? null)),
    truncated: decryptResult ? decryptResult.truncated : bodies?.truncated,
  });
  const isDecrypting =
    picturesLoading ||
    ((isEncrypted || readsOriginal) &&
      !hasCompleteCachedBody &&
      (isDecryptLoading || isDecryptFetching));
  const decryptError =
    isEncrypted && !hasCompleteCachedBody ? decryptQueryError : null;
  const rawHtmlSource = limitMailDisplayContent({
    html: decryptResult ? decryptResult.html : bodies?.html,
  }).html;

  const displayAttachments = resolveDisplayAttachments({
    encryption,
    isDecrypting,
    decryptSucceeded: isDecryptSuccess,
    decryptedAttachments: decryptResult?.attachments,
    messageAttachments: pictures?.attachments ?? message?.attachments,
  });

  const displayAttachmentItems = keyAttachments(messageId, displayAttachments);
  // The conversation the reader's drawer lists; until it loads it is just the open message.
  const threadMessages =
    message && !conversationMessages.some((entry) => entry.id === message.id)
      ? [message]
      : conversationMessages;

  const { previews: conversationPreviews } = useConversationDecryptedPreviews(runtime, conversationMessages, {
    messageId,
    decrypted: selectedDecryptedPreview,
  });

  return {
    runtime,
    message,
    isMessageLoading: messageQuery.isLoading || (!runtime && !runtimeQuery.isError),
    isMessageError: messageQuery.isError || (!runtime && runtimeQuery.isError),
    retryMessage: () => (runtime ? messageQuery : runtimeQuery).refetch(),
    conversationMessages,
    threadMessages,
    conversationPreviews,
    encryption: resolveMailAttachmentEncryption(encryption, decryptResult?.attachments),
    decryptResult,
    isDecryptSuccess,
    isDecrypting,
    decryptError,
    readState: resolveMailReadState({
      error: decryptError,
      decrypted: isDecryptSuccess || Boolean(unverified),
      isDecrypting,
    }),
    messageContext: message
      ? resolveMailMessageContext(message, runtime?.mailboxes ?? [])
      : "received",
    refetchDecrypt,
    recheckSigner: async () => {
      await queryClient.invalidateQueries({ queryKey: QUERY_KEYS.mailDecryptedAll(), refetchType: "none" });
      return refetchDecrypt({ throwOnError: true });
    },
    htmlContent,
    plainContent,
    rawHtmlSource,
    calendarAttachments: displayAttachments,
    displayAttachmentItems,
  };
}

function keyAttachments(
  messageId: string,
  attachments: JmapAttachment[],
): KeyedAttachment[] {
  return attachments.map((attachment, index) => ({
    key: `${messageId}:${attachment.blobId ?? index}`,
    attachment,
  }));
}
