import {
  findMailSender,
  getSimpleLoginForward,
  isPlusSender,
  replyTargetName,
  resolveMessageReplyFrom,
  resolveMessageReplyRecipients,
} from "@workspace/calendar-core";
import type { JmapEmailMessage, JmapIdentity } from "@/lib/mail/types";

/** Who a quick reply goes to and comes from; the reply bar names it and the send uses it, so neither may add anyone. */
export function resolveQuickReply(
  message: JmapEmailMessage,
  { identities, accountEmail, autoSelectReplyIdentity }: {
    identities: JmapIdentity[];
    accountEmail: string | null | undefined;
    autoSelectReplyIdentity: boolean;
  },
) {
  const forward = getSimpleLoginForward(message);
  const receiving = findMailSender(identities, resolveMessageReplyFrom(identities, message)?.identityId);
  // SimpleLogin refuses a reply from any other mailbox, and its recipient sees the alias whichever is used.
  const sender = (autoSelectReplyIdentity || forward ? receiving : null) ?? identities[0] ?? null;
  const elsewhere = sender && (isPlusSender(sender.id) || (receiving && receiving.id !== sender.id));
  const addressing = { fromEmail: accountEmail, identities };
  return {
    sender,
    to: resolveMessageReplyRecipients(message, { mode: "reply", ...addressing }).to,
    /** Null when nobody else is on the message, so only the composer can answer it. */
    toName: replyTargetName(message, addressing),
    /** The address the recipient sees, when the user may expect another one. */
    seenAs: forward?.alias ?? (elsewhere ? sender.email : null),
  };
}
