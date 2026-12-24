import { Alert } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import type { ComposeRequest } from "@/lib/mail/compose-request";
import { discardOutgoingMessage } from "@/lib/mail/outgoing-message-store";
import { holdOutgoingMessage, waitingOutgoingRequest } from "@/lib/mail/outgoing-messages";

export const MAY_BE_SENT = {
  toast: "Couldn't confirm your message was sent.",
  title: "This message may have been sent",
  advice: "Check Sent before you send it again.",
};
const EARLIER_VERSION_SENT = {
  toast: "An earlier version was sent, without your last changes.",
  title: "An earlier version was sent",
  advice: "If you send this one too, recipients get both.",
};
const EARLIER_VERSION_SCHEDULED = {
  ...EARLIER_VERSION_SENT,
  toast: "An earlier version is scheduled, without your last changes.",
  title: "An earlier version is scheduled",
};

export function earlierVersionNotice(scheduledFor: string | undefined): typeof MAY_BE_SENT {
  return scheduledFor ? EARLIER_VERSION_SCHEDULED : EARLIER_VERSION_SENT;
}

type FailedSend = { sent: typeof MAY_BE_SENT | null; /** Why the server took it for nobody. */ refused?: string | null; saved: boolean; hasAttachments: boolean };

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

/** Keeps a message that was not sent, or may have been, in a toast that reopens it as it was. */
export function useFailedSend(onRestore: (request: ComposeRequest) => void) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  return (sendScope: string, request: ComposeRequest, failure: FailedSend) => {
    holdOutgoingMessage(queryClient, sendScope, request);
    // Nothing is left to do once it was opened, failed again under a newer toast or the account signed out.
    const ifWaiting = (act: () => void) => () => {
      if (waitingOutgoingRequest(sendScope) === request) act();
    };
    const open = ifWaiting(() => onRestore(request));
    const dismiss = ifWaiting(() => discardOutgoingMessage(sendScope));
    toast(failure.sent?.toast ?? failure.refused ?? "Couldn't send your message.", "error", {
      duration: null,
      action: { label: "Open", onPress: open },
      onDismiss: ifWaiting(() => confirmDismiss(failure, open, dismiss)),
    });
  };
}
