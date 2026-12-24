import { useEffect, useEffectEvent, useSyncExternalStore } from "react";
import {
  discardMailSendAttempt,
  EARLIER_VERSION,
  EARLIER_VERSION_SCHEDULED,
  getCurrentMailComposeDraftId,
  MailRecipientsRefusedError,
  refusedRecipientsNotice,
  UNKNOWN_SUBMISSION,
  type SentJmapMessage,
} from "@workspace/calendar-core";
import { createLogger } from "@workspace/logger";
import {
  captureSessionDataScope,
  isSessionDataScopeCurrent,
  type SessionDataScope,
} from "@workspace/native-core/lib/session-data-lifecycle";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import type { ComposeRequest } from "@/lib/mail/compose-request";
import {
  claimInterruptedSends,
  onlyDraftLeft,
  subscribeInterruptedSends,
  takeInterruptedSends,
  waitingInterruptedSends,
} from "@/lib/mail/interrupted-sends";
import type { MailRuntime } from "@/lib/mail/mail-runtime";
import {
  noteOutgoingAccepted,
  noteOutgoingAttempt,
  noteOutgoingRefused,
  openOutgoingMessage,
  removeOutgoingMessage,
  type OutgoingCopy,
} from "@/lib/mail/outgoing-message-store";
import { forgetOutgoingMessage, markOutgoingSent } from "@/lib/mail/outgoing-messages";
import { useMailCompose } from "@/providers/MailComposeProvider";
import { earlierVersionNotice, MAY_BE_SENT, useFailedSend } from "./use-failed-send";
import { useHeldSendToast } from "./use-held-send-toast";

const log = createLogger("native-interrupted-sends");
const NEVER_SUBMITTED = "Solace closed before this message was sent. Press Send to send it now.";
const MAYBE_SUBMITTED = "Solace closed while this message was being sent, so it may have gone out. Check Sent before you send it again.";
const ATTACHMENTS_LOST = "Some attachments are no longer on this device, so add them again.";

function interruption({ attempt, edited, mayBeOut }: OutgoingCopy, receipt: SentJmapMessage | null) {
  if (mayBeOut) return { sent: MAY_BE_SENT, error: MAYBE_SUBMITTED };
  if (edited && (receipt || !attempt))
    return { sent: earlierVersionNotice(receipt?.scheduledFor), error: receipt?.scheduledFor ? EARLIER_VERSION_SCHEDULED : EARLIER_VERSION };
  return attempt ? { sent: MAY_BE_SENT, error: UNKNOWN_SUBMISSION } : { sent: null, error: NEVER_SUBMITTED };
}

/** Takes up what was being sent when the app ended: asks the server once per launch, and offers what it cannot confirm again. */
export function useInterruptedSends(runtime: MailRuntime | undefined) {
  const { openCompose } = useMailCompose();
  const { toast } = useToast();
  const holdFailedSend = useFailedSend(openCompose);
  const announceHeldSend = useHeldSendToast(runtime, openCompose);
  const waiting = useSyncExternalStore(subscribeInterruptedSends, waitingInterruptedSends);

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
    const lost = message.attachmentsLost ? ATTACHMENTS_LOST : "";
    const reopen = (restored: { draftId: string | null; draftSaved?: boolean; sendScope?: string; error?: string }): ComposeRequest => ({
      mode: message.mode ?? undefined,
      messageId: message.messageId ?? undefined,
      restore: {
        fields,
        attachments,
        identityId: message.identityId,
        replyContext: message.replyContext,
        answersMasked: message.answersMasked,
        sendAt: message.sendAt,
        ...restored,
        error: [restored.error, lost].filter(Boolean).join(" ") || undefined,
      },
    });
    if (receipt && !edited) {
      markOutgoingSent(sendScope);
      discardMailSendAttempt(sendScope);
      if (!onlyDraftLeft(message)) {
        if (receipt.scheduledFor) announceHeldSend({ hold: { until: receipt.scheduledFor }, receipt, reopen: reopen({ draftId: receipt.emailId }) });
        else toast("Your message was sent.");
        announceRefused();
      }
      await noteOutgoingAccepted(sendScope, receipt);
      return;
    }
    if (onlyDraftLeft(message)) return;
    if (answer) (refused ? noteOutgoingRefused : noteOutgoingAttempt)(sendScope).catch(() => undefined);
    const { sent, error } = refused ? { sent: null, error: refused } : interruption(message, receipt);
    holdFailedSend(
      sendScope,
      reopen({ draftId: draft.draftId, draftSaved: draft.saved, sendScope, error }),
      { sent, refused, saved: draft.saved, hasAttachments: attachments.length > 0 },
    );
    announceRefused();
  };

  const settleAll = useEffectEvent(async (mailbox: MailRuntime | undefined) => {
    const session = captureSessionDataScope();
    if (!session) return;
    await claimInterruptedSends();
    if (!mailbox || !isSessionDataScopeCurrent(session)) return;
    await Promise.all(takeInterruptedSends().map(async (message) => settle(await openOutgoingMessage(message), mailbox, session)));
  });

  useEffect(() => {
    settleAll(runtime).catch(() => log.warn("Interrupted sends could not be read"));
  }, [runtime, waiting]);
}
