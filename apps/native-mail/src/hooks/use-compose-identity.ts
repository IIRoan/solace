import { useState } from "react";
import {
  findMailSender,
  findMailSenderByAddress,
  resolveMessageForwardFrom,
  resolveMessageReplyFrom,
} from "@workspace/calendar-core";
import type { ComposeMode } from "@/lib/mail/compose-request";
import type { MailRuntime } from "@/lib/mail/mail-runtime";
import type { JmapEmailMessage, JmapIdentity } from "@/lib/mail/types";
import { resolveComposeContext } from "@/lib/mail/use-mail";

const NO_IDENTITIES: JmapIdentity[] = [];

type ComposeIdentityInput = {
  runtime: MailRuntime | undefined;
  sourceMessage: JmapEmailMessage | null;
  mode: ComposeMode | undefined;
  autoSelectReplyIdentity: boolean;
  /** The sender a reopened message was written from. */
  initialIdentityId?: string | null;
};

/** The sender the opened message asks for: the one a draft was saved with, or the address a reply or forward was received at. */
function messageSenderId(
  identities: JmapIdentity[],
  message: JmapEmailMessage | null,
  mode: ComposeMode | undefined,
  autoSelectReplyIdentity: boolean,
): string | null {
  if (!message || !mode) return null;
  if (mode === "draft") return findMailSenderByAddress(identities, message.from?.[0]?.email)?.id ?? null;
  if (!autoSelectReplyIdentity) return null;
  const from =
    mode === "forward" ? resolveMessageForwardFrom(identities, message) : resolveMessageReplyFrom(identities, message);
  return from?.identityId ?? null;
}

export function useComposeIdentity({
  runtime,
  sourceMessage,
  mode,
  autoSelectReplyIdentity,
  initialIdentityId = null,
}: ComposeIdentityInput) {
  const [pickedIdentityId, setPickedIdentityId] = useState<string | null>(initialIdentityId);
  const [changed, setChanged] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const identities = runtime?.pickerIdentities ?? NO_IDENTITIES;
  const suggestedIdentityId =
    messageSenderId(identities, sourceMessage, mode, autoSelectReplyIdentity) ?? identities[0]?.id ?? null;
  // An explicit pick wins, then the sender the opened message asks for, then the first identity.
  const selectedIdentityId = pickedIdentityId ?? suggestedIdentityId;
  const selectedIdentity = findMailSender(identities, selectedIdentityId) ?? identities[0] ?? null;
  const composeContext = resolveComposeContext(
    runtime,
    selectedIdentityId ?? undefined,
  );

  const pick = (id: string) => {
    if (id !== selectedIdentityId) setChanged(true);
    setPickedIdentityId(id);
    setPickerOpen(false);
  };

  return {
    identities,
    selectedIdentityId,
    selectedIdentity,
    /** The user switched the sender, even if back again: an autosave in between stored the other one. */
    changed,
    composeContext,
    pickerOpen,
    setPickerOpen,
    pick,
  };
}
