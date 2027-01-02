import { useLayoutEffect, useRef, useState } from "react";
import { Alert, AppState } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import {
  createMailSendRecovery,
  discardMailSendAttempt,
  hasUnansweredMailSend,
  EarlierVersionSentError,
  isMailSendScopeOpen,
  isUnconfirmedMailSend,
  MailRecipientsRefusedError,
  readMailSendRecord,
  refusedRecipientsNotice,
  canSendCompose,
  extractComposeInlineImages,
  getEmbeddedImagesSizeError,
  getOutgoingAttachmentsTotalSizeError,
  mailErrorMessage,
  resolveOutgoingComposeBodies,
  runTasksWithConcurrencyLimit,
  selfCopyWithEmbeddedImages,
  uploadPlaintextMailAttachments,
  shouldWarnAboutMissingAttachment,
  validateComposeRecipients,
  isMailSendHeld,
  remainingMailSendHold,
  resolveMailSendHold,
  shouldEncryptOutgoingMail,
  UNKNOWN_SUBMISSION,
  type JmapAttachmentInput,
  type MailComposeSettings,
  type OutgoingMimeAttachment,
  type SentJmapMessage,
} from "@workspace/calendar-core";
import { earlierVersionNotice, MAY_BE_SENT, useFailedSend } from "./use-failed-send";
import { useHeldSendToast } from "./use-held-send-toast";
import { useNotKeptWarning } from "./use-not-kept-warning";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import { useRecentContacts } from "@workspace/native-core/hooks/use-recent-contacts";
import { extractRecentContactEntries } from "@workspace/native-core/lib/record-recent-contacts";
import {
  captureSessionDataScope,
  isSessionDataScopeCurrent,
} from "@workspace/native-core/lib/session-data-lifecycle";
import type { ComposeFormState } from "@/lib/mail/compose-form";
import { validateComposeInput } from "@/lib/mail/mail-helpers";
import type { MailRuntime } from "@/lib/mail/mail-runtime";
import { describeSubmittedMessage, resolveOutgoingMessageBody } from "@/lib/mail/outgoing-message-crypto";
import {
  noteOutgoingAccepted,
  noteOutgoingAttempt,
  noteOutgoingDraft,
  noteOutgoingRefused,
  removeOutgoingMessage,
  saveOutgoingMessage,
} from "@/lib/mail/outgoing-message-store";
import { forgetOutgoingMessage, markOutgoingSent } from "@/lib/mail/outgoing-messages";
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
  failure?: Pick<ComposeRestore, "sendScope" | "error" | "draftSaved">,
) => ComposeRequest;

type HandedOffSend = { reopen: ReopenCompose; draft: Promise<SettledDraft> };

type ComposeSendInput = {
  sendScope: string;
  runtime: MailRuntime | undefined;
  mode: ComposeMode | undefined;
  /** The message answered or forwarded. */
  sourceMessageId: string | undefined;
  sourceMessage: JmapEmailMessage | null;
  answersMasked: boolean;
  form: ComposeFormState;
  identityId: string | null;
  composeContext: ReturnType<typeof resolveComposeContext>;
  settings: MailComposeSettings;
  beginHandOff: () => string | null;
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
const CLOSED_BEFORE_SENT = "This message was closed before it was sent.";

function listenForConnection(wake: () => void) {
  let active = true;
  let subscription: { remove: () => void } | undefined;
  import("expo-network").then(({ addNetworkStateListener }) => {
    if (!active) return;
    // iOS reports the current path on subscription. Only a change should cut the backoff short.
    let previous: string | null | undefined;
    subscription = addNetworkStateListener(({ type, isConnected, isInternetReachable }) => {
      const path = isConnected && isInternetReachable !== false ? type ?? "connected" : null;
      if (path && previous !== undefined && path !== previous) wake();
      previous = path;
    });
  }).catch(() => undefined);
  const foreground = AppState.addEventListener("change", (state) => {
    if (state === "active") wake();
  });
  return () => {
    active = false;
    subscription?.remove();
    foreground.remove();
  };
}

function countInlineImages(html: string): number {
  return html.match(/<img\b/gi)?.length ?? 0;
}

export function useComposeSend({
  sendScope,
  runtime,
  mode,
  sourceMessageId,
  sourceMessage,
  answersMasked,
  form,
  identityId,
  composeContext,
  settings,
  beginHandOff,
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
  const holdFailedSend = useFailedSend(onRestore);
  const warnNotKeptOnce = useNotKeptWarning();
  const preparingRef = useRef(false);
  const [preparing, setPreparing] = useState(false);
  const { to, cc, bcc, subject, body, attachments, replyContext } = form;
  const htmlBody = settings.plainTextMode ? "" : form.htmlBody;

  const editVersion = useRef(0);
  const files = attachments.map((file) => file.id).join(",");
  useLayoutEffect(() => {
    editVersion.current += 1;
  }, [to, cc, bcc, subject, body, htmlBody, files, identityId]);

  const announceRefused = ({ refusedRecipients }: Pick<SentJmapMessage, "refusedRecipients">) => {
    if (refusedRecipients) toast(refusedRecipientsNotice(refusedRecipients), "error", { duration: null });
  };
  const reportSendFailure = (err: unknown) => {
    setError(mailErrorMessage(err, "Failed to send message"));
    if (err instanceof EarlierVersionSentError) announceRefused(err);
  };
  /** Compose is gone, so the message waits in a toast that reopens it as it was. */
  const reportBackgroundFailure = async (err: unknown, { reopen, draft }: HandedOffSend, isSessionCurrent: () => boolean) => {
    const { draftId, saved } = await draft;
    if (!isSessionCurrent()) return;
    const unconfirmed = isUnconfirmedMailSend(err) || hasUnansweredMailSend(sendScope);
    const error = unconfirmed ? UNKNOWN_SUBMISSION : mailErrorMessage(err, "Failed to send message");
    const maybeSent = unconfirmed ? MAY_BE_SENT : null;
    const earlierVersion = err instanceof EarlierVersionSentError ? { scheduledFor: err.scheduledFor ?? null } : null;
    const sent = earlierVersion ? earlierVersionNotice(earlierVersion.scheduledFor !== null) : maybeSent;
    const refused = err instanceof MailRecipientsRefusedError ? err.message : null;
    (refused ? noteOutgoingRefused(sendScope) : noteOutgoingAttempt(sendScope, earlierVersion)).catch(() => undefined);
    holdFailedSend(sendScope, reopen(draftId, { sendScope, error, draftSaved: saved }), { sent, refused, saved, hasAttachments: attachments.length > 0 });
    if (err instanceof EarlierVersionSentError) announceRefused(err);
  };
  const sendNow = async (sendAt?: string) => {
    if (preparingRef.current) return;
    preparingRef.current = true;
    setPreparing(true);
    const version = editVersion.current;
    const session = captureSessionDataScope();
    const isSessionCurrent = () => isSessionDataScopeCurrent(session);
    const forgetStoredCopy = () => removeOutgoingMessage(sendScope).catch(() => undefined);
    // A full disk never stops a send, and what an earlier try stored stays.
    const warnNotKept = () => {
      if (isSessionCurrent()) warnNotKeptOnce(sendScope);
    };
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
      const unanswered = hasUnansweredMailSend(sendScope);
      const { hold, error: holdError } = resolveMailSendHold({
        sendAt,
        undoSendSeconds: settings.undoSendSeconds,
        policy: runtime.mailServerPolicy,
        hasExternalRecipients: !willEncrypt,
        now: Date.now(),
        unanswered,
      });
      if (holdError) throw new Error(holdError);
      const source = mode === "draft" || !mode ? null : { mode, messageId: sourceMessageId };
      const fields = { to, cc, bcc, subject, body, htmlBody: sentHtml };
      const reopen: ReopenCompose = (draftId, failure) => ({
        ...source,
        restore: {
          fields,
          attachments,
          identityId,
          sendAt: sendAt ?? null,
          answersMasked,
          draftId,
          replyContext,
          ...failure,
        },
      });
      const isOpen = () => isSessionCurrent() && isMailSendScopeOpen(sendScope);
      let recovering = false;
      const recovery = createMailSendRecovery(isOpen, (notice) => {
        recovering = true;
        clearTimeout(sendingNotice);
        toast(notice, "info");
      }, listenForConnection);
      const handOff = async (): Promise<HandedOffSend> => {
        if (handedOff) return handedOff;
        if (!isOpen()) throw new Error(CLOSED_BEFORE_SENT);
        if (recovering && version !== editVersion.current) throw new Error("Your message changed while reconnecting. Review it and press Send again.");
        // Kept on this device before compose closes and until the server took it, so ending the app loses neither its files nor whether it may be out.
        const draftId = beginHandOff();
        const kept = await saveOutgoingMessage({
          sendScope,
          mode: source?.mode ?? null,
          messageId: source?.messageId ?? null,
          fields,
          identityId,
          replyContext,
          answersMasked,
          sendAt: sendAt ?? null,
          draft: { draftId, saved: false },
          attachments,
        }).catch(() => false);
        if (!isOpen()) {
          await forgetStoredCopy();
          throw new Error(CLOSED_BEFORE_SENT);
        }
        const sending: HandedOffSend = {
          reopen,
          draft: settleDraftSave(sentHtml, sendScope).catch(() => ({ draftId, saved: false })),
        };
        handedOff = sending;
        sending.draft.then((stored) => noteOutgoingDraft(sendScope, stored)).catch(() => undefined);
        sendingNotice = setTimeout(() => {
          if (isSessionCurrent()) toast("Sending your message…", "info");
        }, SENDING_NOTICE_DELAY_MS);
        onHandOff();
        if (!kept) warnNotKept();
        return sending;
      };
      // Encrypted mail keeps its images inline as data URLs, so one HTML body holds the whole message.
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
      const content = { plaintext, html: inline.html, mimeAttachments: mimeParts };
      const outgoing = unanswered ? await describeSubmittedMessage(runtime, content, willEncrypt) : await recovery.run(() => resolveOutgoingMessageBody({
        runtime,
        recipients: allRecipients,
        ...content,
        // The Sent copy keeps its images embedded, like the encrypted mail.
        sentCopyContent: selfCopy.html === inline.html ? undefined : selfCopy,
        sign: settings.signOutgoingMail,
        onRecipientsReady: handOff,
      }));
      const { draft } = await handOff();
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
                    recovery.run(() => runtime.client.uploadBlob(runtime.session, part.content, part.contentType, isCurrent)),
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

      // The client lets go of an accepted attempt, and what is kept on this device may lack it.
      let submitted = readMailSendRecord(sendScope);
      const submission = {
        recovery,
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
        onSubmitting: () => {
          submitted = readMailSendRecord(sendScope);
          return noteOutgoingAttempt(sendScope).catch(warnNotKept);
        },
        onFinished: () => {
          forgetOutgoingMessage(sendScope);
          forgetStoredCopy().catch(() => undefined);
        },
        attachments:
          uploadedAttachments.length > 0 ? uploadedAttachments : undefined,
        pgpMimeCiphertext,
        pgpMimeMessage,
        signedMimeMessage,
        sentCopyCiphertext,
        inReplyTo: replyContext?.inReplyTo,
        references: replyContext?.references,
        answersMasked,
        hold,
      };
      await sendComposedMessage(queryClient, runtime, submission)
        .then((receipt) => {
          clearTimeout(sendingNotice);
          markOutgoingSent(sendScope);
          if (submitted) noteOutgoingAccepted(sendScope, submitted, receipt).catch(() => undefined);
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
          const remaining = remainingMailSendHold(hold, receipt, Date.now());
          if (isMailSendHeld(remaining, Date.now())) {
            announceHeldSend({ hold: remaining, receipt, reopen });
          } else {
            toast(sentMessage);
          }
          announceRefused(receipt);
        });
    };
    const sendAndReport = () =>
      send().catch((err: unknown) => {
        clearTimeout(sendingNotice);
        if (handedOff) return reportBackgroundFailure(err, handedOff, isSessionCurrent);
        if (isSessionCurrent() && isMailSendScopeOpen(sendScope)) reportSendFailure(err);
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
