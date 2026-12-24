import { useEffect, useEffectEvent } from "react";
import {
  discardMailSendAttempt,
  EARLIER_VERSION,
  getCurrentMailComposeDraftId,
  MailRecipientsRefusedError,
  refusedRecipientsNotice,
  UNKNOWN_SUBMISSION,
} from "@workspace/calendar-core";
import { createLogger } from "@workspace/logger";
import {
  captureSessionDataScope,
  isSessionDataScopeCurrent,
  subscribeSessionDataScope,
  type SessionDataScope,
} from "@workspace/native-core/lib/session-data-lifecycle";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import type { MailRuntime } from "@/lib/mail/mail-runtime";
import {
  loadOutgoingMessages,
  noteOutgoingAccepted,
  noteOutgoingAttempt,
  noteOutgoingRefused,
  removeOutgoingMessage,
  type OutgoingCopy,
} from "@/lib/mail/outgoing-message-store";
import { forgetOutgoingMessage, markOutgoingSent, startOutgoingMessage } from "@/lib/mail/outgoing-messages";
import { useMailCompose } from "@/providers/MailComposeProvider";
import { EARLIER_VERSION_SENT, MAY_BE_SENT, useFailedSend } from "./use-failed-send";

const log = createLogger("native-interrupted-sends");
const NEVER_SUBMITTED = "Solace closed before this message was sent. Press Send to send it now.";
const ATTACHMENTS_LOST = "Some attachments are no longer on this device, so add them again.";

/** What earlier launches left, read once per session and settled once. */
let interrupted: { session: SessionDataScope; messages: Promise<OutgoingCopy[]>; settled: boolean } | null = null;

subscribeSessionDataScope(() => {
  interrupted = null;
});

function interruption({ attempt, edited }: OutgoingCopy, accepted: boolean) {
  if (edited && (accepted || !attempt)) return { sent: EARLIER_VERSION_SENT, error: EARLIER_VERSION };
  return attempt ? { sent: MAY_BE_SENT, error: UNKNOWN_SUBMISSION } : { sent: null, error: NEVER_SUBMITTED };
}

/** Only its draft is left of a message the server already took. */
function onlyDraftLeft({ attempt, edited }: OutgoingCopy): boolean {
  return Boolean(attempt?.acknowledged) && !edited;
}

/** Claims the drafts of what it reads, so none is opened and sent again before the mailbox is there to ask. */
async function readInterrupted(session: SessionDataScope): Promise<OutgoingCopy[]> {
  const messages = await loadOutgoingMessages();
  if (!isSessionDataScopeCurrent(session)) return [];
  for (const message of messages) {
    const { draftId } = message.draft;
    startOutgoingMessage(message.sendScope, draftId ? [draftId] : []);
    if (onlyDraftLeft(message)) markOutgoingSent(message.sendScope);
  }
  return messages;
}

/** Takes up what was being sent when the app ended: asks the server once per launch, and offers what it cannot confirm again. */
export function useInterruptedSends(runtime: MailRuntime | undefined) {
  const { openCompose } = useMailCompose();
  const { toast } = useToast();
  const holdFailedSend = useFailedSend(openCompose);

  const settle = async (message: OutgoingCopy, mailbox: MailRuntime, session: SessionDataScope) => {
    const { sendScope, attempt, edited, draft, fields, attachments } = message;
    const isCurrent = () => isSessionDataScopeCurrent(session);
    const answer = attempt
      ? await mailbox.client
          .confirmSend(mailbox.session, attempt, {
            sendScope,
            isCurrent,
            isUiCurrent: () => false,
            getCurrentDraftId: getCurrentMailComposeDraftId,
            edited,
            previousDraftId: draft.draftId ?? undefined,
            onFinished: () => {
              forgetOutgoingMessage(sendScope);
              removeOutgoingMessage(sendScope).catch(() => undefined);
            },
          })
          .catch((error: unknown) => (error instanceof MailRecipientsRefusedError ? error : null))
      : null;
    if (!isCurrent()) return;
    const refused = answer instanceof MailRecipientsRefusedError ? answer.message : null;
    const receipt = answer instanceof MailRecipientsRefusedError ? null : answer;
    const announceRefused = () => {
      if (receipt?.refusedRecipients) toast(refusedRecipientsNotice(receipt.refusedRecipients), "error", { duration: null });
    };
    if (receipt && !edited) {
      markOutgoingSent(sendScope);
      discardMailSendAttempt(sendScope);
      if (!onlyDraftLeft(message)) {
        toast("Your message was sent.");
        announceRefused();
      }
      await noteOutgoingAccepted(sendScope, receipt);
      return;
    }
    if (onlyDraftLeft(message)) return;
    if (answer) (refused ? noteOutgoingRefused : noteOutgoingAttempt)(sendScope).catch(() => undefined);
    const { sent, error } = refused ? { sent: null, error: refused } : interruption(message, receipt !== null);
    holdFailedSend(
      sendScope,
      {
        mode: message.mode ?? undefined,
        messageId: message.messageId ?? undefined,
        restore: {
          fields,
          attachments,
          identityId: message.identityId,
          replyContext: message.replyContext,
          answersMasked: message.answersMasked,
          sendAt: message.sendAt,
          draftId: draft.draftId,
          draftSaved: draft.saved,
          sendScope,
          error: message.attachmentsLost ? `${error} ${ATTACHMENTS_LOST}` : error,
        },
      },
      { sent, refused, saved: draft.saved, hasAttachments: attachments.length > 0 },
    );
    announceRefused();
  };

  const settleAll = useEffectEvent(async (mailbox: MailRuntime | undefined) => {
    const session = captureSessionDataScope();
    if (!session) return;
    if (interrupted?.session !== session) interrupted = { session, messages: readInterrupted(session), settled: false };
    const current = interrupted;
    const messages = await current.messages;
    if (!mailbox || current.settled || !isSessionDataScopeCurrent(session)) return;
    // Whoever offers a message again holds it from here, so its text and files go when that one does.
    interrupted = { session, messages: Promise.resolve([]), settled: true };
    await Promise.all(messages.map((message) => settle(message, mailbox, session)));
  });

  useEffect(() => {
    settleAll(runtime).catch(() => log.warn("Interrupted sends could not be read"));
  }, [runtime]);
}
