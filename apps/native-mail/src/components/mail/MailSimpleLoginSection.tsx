import { Alert } from "react-native";
import * as Clipboard from "expo-clipboard";
import {
  getSimpleLoginForward,
  getSimpleLoginForwardNotice,
  resolveMessageReplyFrom,
  SIMPLELOGIN_DONE_KEYWORD,
  type SimpleLoginAction,
  type SimpleLoginActionMode,
} from "@workspace/calendar-core";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import type { JmapEmailMessage, JmapIdentity } from "../../lib/mail/types";
import { MailPageActions, MailPageButton, MailPageLine, MailPageSection, MailPageTile } from "./MailPage";

/** The alias a SimpleLogin forward came through, at the top of its mail's page. */
export function MailSimpleLoginSection({
  message,
  identities,
  pending,
  onRun,
}: {
  message: JmapEmailMessage;
  identities: JmapIdentity[];
  pending: boolean;
  onRun: (message: JmapEmailMessage, mode: SimpleLoginActionMode) => void;
}) {
  const { toast } = useToast();
  const forward = getSimpleLoginForward(message);
  if (!forward) return null;
  const { alias, label, detail } = getSimpleLoginForwardNotice(forward, message.from);
  // A mailto command only works from the mailbox SimpleLogin forwards to.
  const action =
    forward.action &&
    (forward.action.target.type !== "mailto" || resolveMessageReplyFrom(identities, message))
      ? forward.action
      : null;
  const done = action !== null && message.keywords?.[SIMPLELOGIN_DONE_KEYWORD] === true;
  const undo = done ? action.undo : null;

  const copyAlias = async (value: string) => {
    try {
      await Clipboard.setStringAsync(value);
      toast("Alias copied");
    } catch {
      toast("Could not copy alias", "error");
    }
  };

  return (
    <MailPageSection
      leading={<MailPageTile icon="at-sign" />}
      title={alias ?? label}
      lines={
        <MailPageLine>{action && pending ? action.pendingLabel : done ? `${action.doneLabel}.` : detail}</MailPageLine>
      }
    >
      {alias || undo || (action && !done) ? (
        <MailPageActions>
          {alias ? (
            <MailPageButton
              iconOnly
              icon="copy"
              label="Copy alias"
              accessibilityLabel={`Copy alias ${alias}`}
              onPress={() => void copyAlias(alias)}
            />
          ) : null}
          {undo ? (
            <MailPageButton icon="external-link" label={undo.label} onPress={() => confirmUndo(undo, () => onRun(message, "undo"))} />
          ) : action && !done ? (
            <MailPageButton
              label={action.label}
              loading={pending}
              onPress={() => confirmAction(action, () => onRun(message, "run"))}
            />
          ) : null}
        </MailPageActions>
      ) : null}
    </MailPageSection>
  );
}

function confirmUndo(undo: NonNullable<SimpleLoginAction["undo"]>, onConfirm: () => void) {
  Alert.alert(undo.confirmTitle, undo.confirmMessage, [
    { text: "Cancel", style: "cancel" },
    { text: undo.confirmLabel, onPress: onConfirm },
  ]);
}

function confirmAction(action: SimpleLoginAction, onConfirm: () => void) {
  Alert.alert(action.confirmTitle, action.confirmMessage, [
    { text: "Cancel", style: "cancel" },
    {
      text: action.label,
      style: action.kind === "unsubscribe" ? "default" : "destructive",
      onPress: onConfirm,
    },
  ]);
}
