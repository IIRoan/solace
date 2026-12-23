import { useEffect, useEffectEvent } from "react";
import {
  discardMailSendAttempt,
  EARLIER_VERSION,
  getCurrentMailComposeDraftId,
  UNKNOWN_SUBMISSION,
} from "@workspace/calendar-core";
import { createLogger } from "@workspace/logger";
import {
  captureSessionDataScope,
  isSessionDataScopeCurrent,
  type SessionDataScope,
} from "@workspace/native-core/lib/session-data-lifecycle";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import type { MailRuntime } from "@/lib/mail/mail-runtime";
import {
  loadOutgoingMessages,
  noteOutgoingAccepted,
  removeOutgoingMessage,
  type OutgoingCopy,
} from "@/lib/mail/outgoing-message-store";
import { forgetOutgoingMessage, startOutgoingMessage } from "@/lib/mail/outgoing-messages";
import { useMailCompose } from "@/providers/MailComposeProvider";
import { EARLIER_VERSION_SENT, MAY_BE_SENT, useFailedSend } from "./use-failed-send";

const log = createLogger("native-interrupted-sends");
const NEVER_SUBMITTED = "Solace closed before this message was sent. Press Send to send it now.";
const ATTACHMENTS_LOST = "Some attachments are no longer on this device, so add them again.";

let settledSession: SessionDataScope | null = null;

function interruption({ attempt, edited }: OutgoingCopy, accepted: boolean) {
  if (!attempt) return { sent: null, error: NEVER_SUBMITTED };
  return accepted && edited
    ? { sent: EARLIER_VERSION_SENT, error: EARLIER_VERSION }
    : { sent: MAY_BE_SENT, error: UNKNOWN_SUBMISSION };
}

/** Takes up what was being sent when the app ended: asks the server once per launch, and offers what it cannot confirm again. */
export function useInterruptedSends(runtime: MailRuntime | undefined) {
  const { openCompose } = useMailCompose();
  const { toast } = useToast();
  const holdFailedSend = useFailedSend(openCompose);

  const settle = async (message: OutgoingCopy, mailbox: MailRuntime, session: SessionDataScope) => {
    const { sendScope, attempt, edited, draft, fields, attachments } = message;
    const isCurrent = () => isSessionDataScopeCurrent(session);
    // Only its draft is left of a message the server already took.
    const onlyDraftLeft = Boolean(attempt?.acknowledged) && !edited;
    if (!onlyDraftLeft) startOutgoingMessage(sendScope, draft.draftId ? [draft.draftId] : []);
    const receipt = attempt
      ? await mailbox.client
          .confirmSend(mailbox.session, attempt, {
            sendScope,
            isCurrent,
            isUiCurrent: () => false,
            getCurrentDraftId: getCurrentMailComposeDraftId,
            // After an edit the draft holds text that was never sent.
            previousDraftId: edited ? undefined : (draft.draftId ?? undefined),
            onFinished: () => {
              if (!edited) removeOutgoingMessage(sendScope).catch(() => undefined);
            },
          })
          .catch(() => null)
      : null;
    if (!isCurrent()) return;
    if (receipt && !edited) {
      forgetOutgoingMessage(sendScope);
      discardMailSendAttempt(sendScope);
      if (!onlyDraftLeft) toast("Your message was sent.");
      await noteOutgoingAccepted(sendScope, receipt);
      return;
    }
    const { sent, error } = interruption(message, receipt !== null);
    holdFailedSend(
      sendScope,
      {
        mode: message.mode ?? undefined,
        messageId: message.messageId ?? undefined,
        restore: {
          fields,
          attachments,
          identityId: message.identityId,
          sendAt: message.sendAt,
          draftId: draft.draftId,
          sendScope,
          error: message.attachmentsLost ? `${error} ${ATTACHMENTS_LOST}` : error,
        },
      },
      { sent, saved: draft.saved, hasAttachments: attachments.length > 0 },
    );
  };

  const settleAll = useEffectEvent(async (mailbox: MailRuntime) => {
    const session = captureSessionDataScope();
    if (!session || settledSession === session) return;
    settledSession = session;
    const messages = await loadOutgoingMessages();
    if (!isSessionDataScopeCurrent(session)) return;
    await Promise.all(messages.map((message) => settle(message, mailbox, session)));
  });

  useEffect(() => {
    if (runtime) settleAll(runtime).catch(() => log.warn("Interrupted sends could not be read"));
  }, [runtime]);
}
