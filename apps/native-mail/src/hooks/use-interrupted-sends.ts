import { useEffect, useEffectEvent, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  discardMailSendAttempt,
  EARLIER_VERSION,
  EARLIER_VERSION_SCHEDULED,
  getCurrentMailComposeDraftId,
  isMailSendHeld,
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
  takeUnreadableNotice,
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
import { runUnsavedMailWork } from "@/lib/mail/unsaved-mail-work";
import { waitForVaultUnlock } from "@/lib/mail/vault-unlock-gate";
import { useMailCompose } from "@/providers/MailComposeProvider";
import { earlierVersionNotice, MAY_BE_SENT, useFailedSend } from "./use-failed-send";
import { useHeldSendToast } from "./use-held-send-toast";

const log = createLogger("native-interrupted-sends");
/** Without a connection a device never unlocks, and the user should still hear about the message. */
const UNLOCK_WAIT_MS = 10_000;
const NEVER_SUBMITTED = "Solace closed before this message was sent. Press Send to send it now.";
const MAYBE_SUBMITTED = "Solace closed while this message was being sent, so it may have gone out. Check Sent before you send it again.";
const ATTACHMENTS_LOST = "Some attachments couldn't be read on this device, so add them again.";
const OUTDATED = "This device couldn't store your last changes, so check the text and attachments before you send it.";
const UNREADABLE = "A message was still being sent when Solace closed, and this device can't read its copy. It may have gone out, so check Sent.";

function interruption({ attempt, edited, mayBeOut, earlierVersion }: OutgoingCopy, receipt: SentJmapMessage | null) {
  if (mayBeOut) return { sent: MAY_BE_SENT, error: MAYBE_SUBMITTED };
  const earlier = edited && receipt ? receipt : earlierVersion;
  if (earlier) {
    // It went out meanwhile once that time has passed.
    const until = earlier.scheduledFor;
    const waits = until ? isMailSendHeld({ until }, Date.now()) : false;
    return { sent: earlierVersionNotice(waits), error: waits ? EARLIER_VERSION_SCHEDULED : EARLIER_VERSION };
  }
  return attempt ? { sent: MAY_BE_SENT, error: UNKNOWN_SUBMISSION } : { sent: null, error: NEVER_SUBMITTED };
}

/** The server refuses every question before the unlock. */
function isUnlockedInTime(): Promise<boolean> {
  return Promise.race([waitForVaultUnlock().then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), UNLOCK_WAIT_MS))]);
}

/** Takes up what was being sent when the app ended: asks the server once per launch, and offers what it cannot confirm again. */
export function useInterruptedSends(runtime: MailRuntime | undefined) {
  const { openCompose } = useMailCompose();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const holdFailedSend = useFailedSend(openCompose);
  const heldSendToast = useHeldSendToast(runtime, openCompose);
  // The account's time zone can still load while a message waits to be settled.
  const announceHeldSend = useEffectEvent((held: Parameters<typeof heldSendToast>[0]) => heldSendToast(held));
  const waiting = useSyncExternalStore(subscribeInterruptedSends, waitingInterruptedSends);

  const settle = useEffectEvent(async (message: OutgoingCopy, mailbox: MailRuntime, session: SessionDataScope) => {
    const { sendScope, attempt, edited, draft, fields, attachments } = message;
    const isCurrent = () => isSessionDataScopeCurrent(session);
    if (onlyDraftLeft(message)) await waitForVaultUnlock();
    const canAsk = !attempt || Boolean(attempt.acknowledged) || await isUnlockedInTime();
    if (!isCurrent()) return;
    const answer = attempt
      ? await mailbox.client
          .confirmSend(mailbox.session, attempt, {
            sendScope,
            isCurrent: () => canAsk && isCurrent(),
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
    const reopen = (restored: { draftId: string | null; draftSaved?: boolean; sendScope?: string; error?: string }): ComposeRequest => {
      // Only that draft has the newest text; what this device kept is older and may even name other recipients.
      const newest = message.outdated && restored.draftSaved !== false ? restored.draftId : null;
      return {
        ...(newest ? { mode: "draft", messageId: newest } : { mode: message.mode ?? undefined, messageId: message.messageId ?? undefined }),
        restore: {
          fields: newest ? null : fields,
          attachments,
          identityId: newest ? null : message.identityId,
          replyContext: message.replyContext,
          answersMasked: message.answersMasked,
          sendAt: message.sendAt,
          ...restored,
          error: [restored.error, message.outdated ? OUTDATED : lost].filter(Boolean).join(" ") || undefined,
        },
      };
    };
    if (receipt && attempt && !edited) {
      markOutgoingSent(sendScope);
      discardMailSendAttempt(sendScope);
      if (!onlyDraftLeft(message)) {
        if (receipt.scheduledFor) announceHeldSend({ hold: { until: receipt.scheduledFor }, receipt, reopen: (draftId) => reopen({ draftId }) });
        else toast("Your message was sent.");
        announceRefused();
      }
      await noteOutgoingAccepted(sendScope, attempt, receipt);
      return;
    }
    if (onlyDraftLeft(message)) return;
    if (refused) noteOutgoingRefused(sendScope).catch(() => undefined);
    else if (receipt) noteOutgoingAttempt(sendScope, { scheduledFor: receipt.scheduledFor ?? null }).catch(() => undefined);
    const { sent, error } = refused ? { sent: null, error: refused } : interruption(message, receipt);
    holdFailedSend(
      sendScope,
      reopen({ draftId: draft.draftId, draftSaved: draft.saved, sendScope, error }),
      { sent, refused, saved: draft.saved, hasAttachments: attachments.length > 0 || message.attachmentsLost },
    );
    announceRefused();
  });

  const settleAll = useEffectEvent(async (mailbox: MailRuntime | undefined) => {
    const session = captureSessionDataScope();
    if (!session) return;
    await claimInterruptedSends();
    if (!isSessionDataScopeCurrent(session)) return;
    if (takeUnreadableNotice()) toast(UNREADABLE, "error", { duration: null });
    if (!mailbox) return;
    await Promise.all(takeInterruptedSends().map((message) => {
      const settled = openOutgoingMessage(message).then((copy) => settle(copy, mailbox, session));
      // Signing out deletes the only copy, so it warns until the user or the server has the message.
      if (!onlyDraftLeft(message)) runUnsavedMailWork(queryClient, () => settled).catch(() => undefined);
      return settled;
    }));
  });

  useEffect(() => {
    settleAll(runtime).catch(() => log.warn("Interrupted sends could not be read"));
  }, [runtime, waiting]);
}
