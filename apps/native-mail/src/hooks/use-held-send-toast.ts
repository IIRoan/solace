import { getPrimaryMailboxId } from "@/lib/mail/mail-helpers";
import { useQueryClient } from "@tanstack/react-query";
import {
  CANCELED_SEND_IN_SENT_NOTICE,
  formatScheduledSendTime,
  type MailSendHold,
  type SentJmapMessage,
} from "@workspace/calendar-core";
import { useUserTimeFormat } from "@workspace/native-core/hooks/use-user-time-format";
import { useUserTimezone } from "@workspace/native-core/hooks/use-user-timezone";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import {
  captureSessionDataScope,
  isSessionDataScopeCurrent,
} from "@workspace/native-core/lib/session-data-lifecycle";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import type { ComposeRequest } from "@/lib/mail/compose-request";
import type { MailRuntime } from "@/lib/mail/mail-runtime";
import { holdOutgoingMessage } from "@/lib/mail/outgoing-messages";
import { useMailListSettings } from "./use-mail-list-settings";

/** What was sent, over its copy in Drafts if there is one. */
type ReopenCompose = (draftId: string | null) => ComposeRequest;

/** The send is canceled but its copy stayed in Sent; Retry moves it to Drafts again. */
export function useCopyInSentToast() {
  const { toast } = useToast();
  const announce = (moveToDrafts: () => Promise<void>) => {
    const session = captureSessionDataScope();
    const inSession = (act: () => void) => () => {
      if (isSessionDataScopeCurrent(session)) act();
    };
    const retry = inSession(() => {
      moveToDrafts().then(
        inSession(() => toast("Moved to Drafts.", "success")),
        inSession(() => announce(moveToDrafts)),
      );
    });
    toast(CANCELED_SEND_IN_SENT_NOTICE, "error", { action: { label: "Retry", onPress: retry } });
  };
  return announce;
}

/** "Sending…" or "Scheduled for …" with Undo: cancels the hold and reopens compose from the form that was sent. */
export function useHeldSendToast(
  runtime: MailRuntime | undefined,
  openCompose: (request: ComposeRequest) => void,
) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const timezone = useUserTimezone();
  const timeFormat = useUserTimeFormat();
  const { settings } = useMailListSettings();
  const announceCopyInSent = useCopyInSentToast();

  const undo = async (receipt: SentJmapMessage, reopen: ReopenCompose, isSessionCurrent: () => boolean) => {
    if (!isSessionCurrent()) return;
    const draftsMailboxId = getPrimaryMailboxId(runtime?.mailboxes ?? [], "drafts");
    if (!runtime || !draftsMailboxId) throw new Error("Your mailbox is not connected.");
    const { submissionId } = receipt;
    const copyEmailId = receipt.emailId || (await runtime.client.findScheduledCopy(runtime.session, submissionId));
    const result = await runtime.client.cancelHeldSubmission(runtime.session, { submissionId, copyEmailId, draftsMailboxId });
    await queryClient.invalidateQueries({ queryKey: QUERY_KEYS.mailScheduledSends() });
    if (!isSessionCurrent()) return;
    if (result === "sent") {
      toast("Too late to undo. The message was sent.", "info");
      return;
    }
    if (result === "canceledInSent") {
      announceCopyInSent(() =>
        runtime.client.moveCanceledSendToDrafts(runtime.session, { copyEmailId, draftsMailboxId }),
      );
    }
    // Counted until compose shows it, which waits while another message is being written.
    const request = reopen(copyEmailId || null);
    holdOutgoingMessage(queryClient, `undone:${submissionId}`, request);
    openCompose(request);
  };

  return ({ hold, receipt, reopen }: { hold: MailSendHold; receipt: SentJmapMessage; reopen: ReopenCompose }) => {
    const session = captureSessionDataScope();
    const isSessionCurrent = () => isSessionDataScopeCurrent(session);
    const action = {
      label: "Undo",
      onPress: () => {
        undo(receipt, reopen, isSessionCurrent).catch(() => {
          if (isSessionCurrent()) toast("Could not cancel the send.", "error");
        });
      },
    };
    if ("forSeconds" in hold) {
      toast("Sending…", "success", { duration: hold.forSeconds * 1000, action });
      return;
    }
    queryClient.invalidateQueries({ queryKey: QUERY_KEYS.mailScheduledSends() }).catch(() => undefined);
    toast(`Scheduled for ${formatScheduledSendTime(hold.until, timezone, timeFormat)}`, "success", {
      duration: settings.undoToastDurationMs,
      action,
    });
  };
}
