import { useRef, useState } from "react";
import { Alert } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import {
  discardMailSendAttempt,
  hasUnansweredMailSend,
  isEarlierVersionSent,
  isMailSendScopeOpen,
  isUnconfirmedMailSend,
  MailRecipientsRefusedError,
  refusedRecipientsNotice,
  buildReplyContext,
  canSendCompose,
  extractComposeInlineImages,
  getEmbeddedImagesSizeError,
  getOutgoingAttachmentsTotalSizeError,
  resolveOutgoingComposeBodies,
  runTasksWithConcurrencyLimit,
  selfCopyWithEmbeddedImages,
  uploadPlaintextMailAttachments,
  shouldWarnAboutMissingAttachment,
  validateComposeRecipients,
  resolveMailSendHold,
  shouldEncryptOutgoingMail,
  UNKNOWN_SUBMISSION,
  type JmapAttachmentInput,
  type MailComposeSettings,
  type OutgoingMimeAttachment,
} from "@workspace/calendar-core";
import { useHeldSendToast } from "./use-held-send-toast";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import { useRecentContacts } from "@workspace/native-core/hooks/use-recent-contacts";
import { extractRecentContactEntries } from "@workspace/native-core/lib/record-recent-contacts";
import {
  captureSessionDataScope,
  isSessionDataScopeCurrent,
} from "@workspace/native-core/lib/session-data-lifecycle";
import type { ComposeFormState } from "@/lib/mail/compose-form";
import { mailErrorMessage } from "@/lib/mail/mail-error-message";
import { validateComposeInput } from "@/lib/mail/mail-helpers";
import type { MailRuntime } from "@/lib/mail/mail-runtime";
import { resolveOutgoingMessageBody } from "@/lib/mail/outgoing-message-crypto";
import {
  forgetOutgoingMessage,
  holdOutgoingMessage,
  waitingOutgoingRequest,
} from "@/lib/mail/outgoing-messages";
import { runUnsavedMailWork } from "@/lib/mail/unsaved-mail-work";
import type { JmapEmailMessage } from "@/lib/mail/types";
import type { ComposeMode, ComposeRequest, ComposeRestore } from "@/lib/mail/compose-request";
import {
  sendComposedMessage,
  type resolveComposeContext,
} from "@/lib/mail/use-mail";
import type { SettledDraft } from "./use-compose-draft-autosave";

type ReopenCompose = (
  draftId: string | null,
  failure?: Pick<ComposeRestore, "sendScope" | "error">,
) => ComposeRequest;

type HandedOffSend = { reopen: ReopenCompose; draft: Promise<SettledDraft> };

type ComposeSendInput = {
  sendScope: string;
  runtime: MailRuntime | undefined;
  mode: ComposeMode | undefined;
  sourceMessage: JmapEmailMessage | null;
  form: ComposeFormState;
  identityId: string | null;
  composeContext: ReturnType<typeof resolveComposeContext>;
  settings: MailComposeSettings;
  settleDraftSave: (sentHtml: string, sendScope: string) => Promise<SettledDraft>;
  setError: (message: string | null) => void;
  /** Closes compose once nothing is left to ask; the send goes on without it. */
  onHandOff: () => void;
  /** Reopens compose after an undone or failed send. */
  onRestore: (request: ComposeRequest) => void;
  /** The rich editor's latest HTML, including keystrokes it has not posted yet. */
  flushBody?: () => Promise<string | null>;
  /** Waits for quoted images and drops any that never loaded. */
  finalizeQuotedImages?: (html: string) => Promise<string>;
};

/** Only a send slow enough to wonder about is announced while it runs. */
const SENDING_NOTICE_DELAY_MS = 1500;

const MAY_BE_SENT = {
  toast: "Couldn't confirm your message was sent.",
  title: "This message may have been sent",
  advice: "Check Sent before you send it again.",
};
const EARLIER_VERSION_SENT = {
  toast: "An earlier version was sent, without your last changes.",
  title: "An earlier version was sent",
  advice: "If you send this one too, recipients get both.",
};

type FailedSend = { sent: typeof MAY_BE_SENT | null; saved: boolean; hasAttachments: boolean };

/** Asks before the last copy goes, since Drafts never holds attachments, and before a message that may be out looks unsent. */
function confirmDismiss({ sent, saved, hasAttachments }: FailedSend, open: () => void, dismiss: () => void): void {
  const losesContent = !saved || hasAttachments;
  if (!sent && !losesContent) {
    dismiss();
    return;
  }
  const lossTitle = saved ? "Discard the attachments?" : "Discard this message?";
  const kept = saved ? "Your message is in Drafts" : "It couldn't be saved to Drafts";
  const detail = saved && hasAttachments ? `${kept}, but attachments aren't saved with drafts.` : `${kept}.`;
  Alert.alert(
    sent?.title ?? lossTitle,
    sent ? `${sent.advice} ${detail}` : detail,
    [
      { text: "Open Message", onPress: open },
      losesContent ? { text: "Discard", style: "destructive", onPress: dismiss } : { text: "Dismiss", onPress: dismiss },
    ],
  );
}

function countInlineImages(html: string): number {
  return html.match(/<img\b/gi)?.length ?? 0;
}

export function useComposeSend({
  sendScope,
  runtime,
  mode,
  sourceMessage,
  form,
  identityId,
  composeContext,
  settings,
  settleDraftSave,
  setError,
  onHandOff,
  onRestore,
  flushBody,
  finalizeQuotedImages,
}: ComposeSendInput) {
  const { toast } = useToast();
  const { recordUsage } = useRecentContacts();
  const queryClient = useQueryClient();
  const announceHeldSend = useHeldSendToast(runtime, onRestore);
  const preparingRef = useRef(false);
  const [preparing, setPreparing] = useState(false);
  const { to, cc, bcc, subject, body, attachments } = form;
  const htmlBody = settings.plainTextMode ? "" : form.htmlBody;
  const replyContext =
    sourceMessage && (mode === "reply" || mode === "reply-all")
      ? buildReplyContext(sourceMessage)
      : null;

  const reportSendFailure = (err: unknown) => setError(mailErrorMessage(err, "Failed to send message"));
  /** Compose is gone, so the message waits in a toast that reopens it as it was. */
  const reportBackgroundFailure = async (err: unknown, { reopen, draft }: HandedOffSend, isSessionCurrent: () => boolean) => {
    const { draftId, saved } = await draft;
    if (!isSessionCurrent()) return;
    const unconfirmed = isUnconfirmedMailSend(err) || hasUnansweredMailSend(sendScope);
    const error = unconfirmed ? UNKNOWN_SUBMISSION : mailErrorMessage(err, "Failed to send message");
    const maybeSent = unconfirmed ? MAY_BE_SENT : null;
    const sent = isEarlierVersionSent(err) ? EARLIER_VERSION_SENT : maybeSent;
    const request = reopen(draftId, { sendScope, error });
    holdOutgoingMessage(queryClient, sendScope, request);
    // Nothing is left to do once it was opened, failed again under a newer toast or the account signed out.
    const ifWaiting = (act: () => void) => () => {
      if (waitingOutgoingRequest(sendScope) === request) act();
    };
    const open = ifWaiting(() => onRestore(request));
    const dismiss = ifWaiting(() => {
      forgetOutgoingMessage(sendScope);
      discardMailSendAttempt(sendScope);
    });
    const refused = err instanceof MailRecipientsRefusedError ? err.message : null;
    toast(sent?.toast ?? refused ?? "Couldn't send your message.", "error", {
      duration: null,
      action: { label: "Open", onPress: open },
      onDismiss: ifWaiting(() => confirmDismiss({ sent, saved, hasAttachments: attachments.length > 0 }, open, dismiss)),
    });
  };
  const sendNow = async (sendAt?: string) => {
    if (preparingRef.current) return;
    preparingRef.current = true;
    setPreparing(true);
    const session = captureSessionDataScope();
    const isSessionCurrent = () => isSessionDataScopeCurrent(session);
    let handedOff: HandedOffSend | null = null;
    let sendingNotice: ReturnType<typeof setTimeout> | undefined;
    const send = async () => {
      const validation = validateComposeInput({ to, cc, bcc, subject });
      // An editor that has not loaded yet answers with an empty body, which must not replace the seeded one.
      const editedHtml = htmlBody.trim() ? ((await flushBody?.()) || htmlBody) : "";
      const sentHtml = editedHtml && finalizeQuotedImages ? await finalizeQuotedImages(editedHtml) : editedHtml;

      // The signature is ordinary body text by now, so the message goes out exactly as written.
      const { textBody: plaintext, htmlBody: outgoingHtml } = resolveOutgoingComposeBodies({
        body,
        htmlBody: sentHtml,
      });
      const allRecipients = [
        ...validation.to,
        ...validation.cc,
        ...validation.bcc,
      ];

      if (!runtime) {
        throw new Error("Your mailbox is not ready to send messages yet.");
      }
      const willEncrypt = shouldEncryptOutgoingMail(
        allRecipients,
        runtime.config.defaultDomain,
      );
      const { hold, error: holdError } = resolveMailSendHold({
        sendAt,
        undoSendSeconds: settings.undoSendSeconds,
        policy: runtime.mailServerPolicy,
        hasExternalRecipients: !willEncrypt,
        now: Date.now(),
      });
      if (holdError) throw new Error(holdError);
      const reopen: ReopenCompose = (draftId, failure) => ({
        mode: mode === "draft" ? undefined : mode,
        messageId: mode === "draft" ? undefined : sourceMessage?.id,
        restore: {
          fields: { to, cc, bcc, subject, body, htmlBody: sentHtml },
          attachments,
          identityId,
          sendAt: sendAt ?? null,
          draftId,
          ...failure,
        },
      });
      const handOff = (): HandedOffSend => {
        if (handedOff) return handedOff;
        if (!isMailSendScopeOpen(sendScope)) throw new Error("This message was closed before it was sent.");
        const sending: HandedOffSend = {
          reopen,
          draft: settleDraftSave(sentHtml, sendScope).catch(() => ({ draftId: form.draftId, saved: false })),
        };
        handedOff = sending;
        sendingNotice = setTimeout(() => {
          if (isSessionCurrent()) toast("Sending your message…", "info");
        }, SENDING_NOTICE_DELAY_MS);
        onHandOff();
        return sending;
      };
      // Solace's reader drops cid parts of decrypted mail, so encrypted mail keeps its images inline as data URLs.
      const inline =
        outgoingHtml && !willEncrypt
          ? // The same ids when a failed send is tried again, so the server's copy is recognized as this message.
            extractComposeInlineImages(outgoingHtml, (index) => `${index}.${sendScope.replace(/^compose:/, "")}@solace`)
          : { html: outgoingHtml, images: [] };
      const embeddedImagesError = willEncrypt ? getEmbeddedImagesSizeError(outgoingHtml) : null;
      if (embeddedImagesError) throw new Error(embeddedImagesError);
      const fileParts: OutgoingMimeAttachment[] = attachments.map((pending) => ({
        filename: pending.name,
        contentType: pending.type,
        content: pending.bytes,
      }));
      const mimeParts: OutgoingMimeAttachment[] = [
        ...inline.images.map((image) => ({ ...image, disposition: "inline" as const })),
        ...fileParts,
      ];
      const selfCopy = selfCopyWithEmbeddedImages({ text: plaintext, html: inline.html, attachments: fileParts }, outgoingHtml);
      const sizeError = getOutgoingAttachmentsTotalSizeError(
        mimeParts.map((part) => part.content.byteLength),
        runtime.mailServerPolicy.limits.maxOutgoingAttachmentBytes,
      );
      if (sizeError) throw new Error(sizeError);
      const outgoing = await resolveOutgoingMessageBody({
        runtime,
        recipients: allRecipients,
        plaintext,
        html: inline.html,
        mimeAttachments: mimeParts,
        // The Sent copy keeps its images embedded, since the reader drops cid parts of decrypted mail.
        sentCopyContent: selfCopy.html === inline.html ? undefined : selfCopy,
        sign: settings.signOutgoingMail,
        onRecipientsReady: handOff,
      });
      const { draft } = handOff();
      const {
        textBody,
        encrypted,
        pgpMimeCiphertext,
        pgpMimeMessage,
        signedMimeMessage,
        sentCopyCiphertext,
        contentFingerprint,
        isCurrent: isVaultCurrent,
      } = outgoing;
      const isCurrent = () => isMailSendScopeOpen(sendScope) && isVaultCurrent();
      const sentHtmlBody = encrypted || signedMimeMessage ? undefined : inline.html;

      // Encrypted mail carries its attachments inside the ciphertext, so only plaintext sends upload them.
      const uploadedAttachments =
        outgoing.kind !== "plaintext"
          ? []
          : await uploadPlaintextMailAttachments(outgoing, () =>
              runTasksWithConcurrencyLimit<JmapAttachmentInput>(
                mimeParts.map((part) => async () => {
                  const uploaded = await uploadPlaintextMailAttachments(outgoing, () =>
                    runtime.client.uploadBlob(runtime.session, part.content, part.contentType, isCurrent),
                  );
                  return {
                    blobId: uploaded.blobId,
                    name: part.filename,
                    type: part.contentType,
                    size: part.content.byteLength,
                    disposition: part.disposition,
                    cid: part.cid,
                  };
                }),
                runtime.mailServerPolicy.maxConcurrentUploads,
              ),
            );

      const submission = {
        sendScope,
        contentFingerprint,
        isCurrent: isVaultCurrent,
        to: validation.to,
        cc: validation.cc,
        bcc: validation.bcc,
        subject: subject.trim(),
        textBody,
        htmlBody: sentHtmlBody,
        identityId,
        // The copy stored at the hand-off leaves Drafts only once this send is accepted.
        previousDraftId: (await draft).draftId,
        attachments:
          uploadedAttachments.length > 0 ? uploadedAttachments : undefined,
        pgpMimeCiphertext,
        pgpMimeMessage,
        signedMimeMessage,
        sentCopyCiphertext,
        inReplyTo: replyContext?.inReplyTo,
        references: replyContext?.references,
        hold,
      };
      await sendComposedMessage(queryClient, runtime, submission)
        // A dropped connection leaves the answer unknown; the same scope only looks the submission up, never sends twice.
        .catch((err: unknown) => {
          if (!isUnconfirmedMailSend(err)) throw err;
          return sendComposedMessage(queryClient, runtime, submission).catch((again: unknown) => {
            throw isEarlierVersionSent(again) || again instanceof MailRecipientsRefusedError ? again : err;
          });
        })
        .then((receipt) => {
          clearTimeout(sendingNotice);
          forgetOutgoingMessage(sendScope);
          discardMailSendAttempt(sendScope);
          if (!isSessionCurrent()) return;
          const recipientValidation = validateComposeRecipients({
            to,
            cc,
            bcc,
            subject,
          });
          const entries = extractRecentContactEntries(
            [
              ...recipientValidation.to,
              ...recipientValidation.cc,
              ...recipientValidation.bcc,
            ].map((address) => ({
              email: address.email,
              displayName: address.name ?? null,
            })),
            composeContext?.fromEmail,
          );
          if (entries.length > 0) {
            recordUsage(entries, "mail");
          }
          const sentMessage = encrypted ? "Encrypted message sent" : signedMimeMessage ? "Signed message sent" : "Message sent";
          if (hold && receipt.emailId) {
            announceHeldSend({
              hold,
              receipt,
              reopen: reopen(receipt.emailId),
            });
          } else {
            toast(sentMessage);
          }
          if (receipt.refusedRecipients) toast(refusedRecipientsNotice(receipt.refusedRecipients), "error", { duration: null });
        });
    };
    const sendAndReport = () =>
      send().catch((err: unknown) => {
        clearTimeout(sendingNotice);
        if (handedOff) return reportBackgroundFailure(err, handedOff, isSessionCurrent);
        reportSendFailure(err);
        return undefined;
      });
    await runUnsavedMailWork(queryClient, sendAndReport).finally(() => {
      preparingRef.current = false;
      setPreparing(false);
    });
  };

  const handleSend = (sendAt?: string) => {
    setError(null);
    const validation = validateComposeInput({ to, cc, bcc, subject });
    const firstError =
      validation.errors.to ??
      validation.errors.recipients ??
      validation.errors.subject;
    if (firstError) {
      setError(firstError);
      return;
    }

    const missingAttachmentKeyword = shouldWarnAboutMissingAttachment({
      enabled: settings.attachmentReminderEnabled,
      attachmentCount: attachments.length,
      subject,
      bodyText: body,
      keywords: settings.attachmentReminderKeywords,
    });
    if (missingAttachmentKeyword) {
      Alert.alert(
        "Forgot an attachment?",
        `Your message mentions “${missingAttachmentKeyword}” but no files are attached.`,
        [
          { text: "Go back", style: "cancel" },
          { text: "Send anyway", onPress: () => void sendNow(sendAt).catch(reportSendFailure) },
        ],
      );
      return;
    }
    void sendNow(sendAt).catch(reportSendFailure);
  };

  const canSend =
    Boolean(composeContext) &&
    !preparing &&
    !form.decrypting &&
    canSendCompose({
      to,
      cc,
      bcc,
      subject,
      bodyText: body,
      attachmentCount: attachments.length + countInlineImages(htmlBody),
    });

  return {
    send: handleSend,
    sending: preparing,
    canSend,
  };
}
