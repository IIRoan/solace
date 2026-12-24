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
  { identities, accountEmail }: { identities: JmapIdentity[]; accountEmail: string | null | undefined },
) {
  // The bar has no From to pick, so it answers from the address the message reached whatever the composer's setting says.
  const sender = findMailSender(identities, resolveMessageReplyFrom(identities, message)?.identityId) ?? identities[0] ?? null;
  const addressing = { fromEmail: accountEmail, identities };
  return {
    sender,
    to: resolveMessageReplyRecipients(message, { mode: "reply", ...addressing }).to,
    /** Null when nobody else is on the message, so only the composer can answer it. */
    toName: replyTargetName(message, addressing),
    /** The address the recipient sees, when the user may expect another one. */
    seenAs: getSimpleLoginForward(message)?.alias ?? (sender && isPlusSender(sender.id) ? sender.email : null),
  };
}
