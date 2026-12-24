import {
  isValidEmailAddress,
  resolveReplyAllRecipients,
  resolveReplyRecipients,
  solaceMailboxAddress,
  type ReplyAllRecipients,
} from "./mail-addresses";
import {
  addressedMailSenders,
  findMailSender,
  findMailSenderByAddress,
  isMaskedMailAddress,
  isPlusSender,
} from "./mail-sender";
import {
  getDeliveredToAddresses,
  getOriginalRecipient,
  getSimpleLoginForward,
  getSimpleLoginReplyNotice,
  isSimpleLoginReverseAlias,
  type MailSimpleLoginFields,
} from "./mail-simplelogin";
import type { MailUnsubscribeTarget } from "./mail-unsubscribe";

type ReplyIdentity = {
  id: string;
  email: string;
};

type ReplyRecipient = {
  email?: string | null;
  name?: string | null;
};

type ReplyRecipients = {
  /** Topmost first; the mailbox Stalwart actually delivered to. */
  deliveredTo?: ReplyRecipient[];
  to?: ReplyRecipient[];
  cc?: ReplyRecipient[];
  bcc?: ReplyRecipient[];
};

function normalizeEmailAddress(email: string): string {
  return email.trim().toLowerCase();
}

function normalizeBaseEmailAddress(email: string): string {
  const normalized = normalizeEmailAddress(email);
  const atIndex = normalized.indexOf("@");

  if (atIndex <= 0) {
    return normalized;
  }

  const localPart = normalized.slice(0, atIndex);
  const domain = normalized.slice(atIndex + 1);
  const plusIndex = localPart.indexOf("+");

  return `${plusIndex >= 0 ? localPart.slice(0, plusIndex) : localPart}@${domain}`;
}

export type ReplyFromResolution = { identityId: string };

/** The identity a message reached: the mailbox it was delivered to, then its To, Cc and Bcc. */
export function resolveReplyFrom(
  identities: readonly ReplyIdentity[],
  recipients?: ReplyRecipients,
): ReplyFromResolution | null {
  if (identities.length === 0 || !recipients) {
    return null;
  }

  // SimpleLogin only accepts replies from the mailbox it forwarded to, which To (the alias) never names.
  for (const delivered of recipients.deliveredTo ?? []) {
    const email = delivered.email?.trim();
    if (!email) continue;
    const identity =
      identities.find(
        (entry) => normalizeEmailAddress(entry.email) === normalizeEmailAddress(email),
      ) ??
      identities.find(
        (entry) =>
          normalizeBaseEmailAddress(entry.email) === normalizeBaseEmailAddress(email),
      );
    if (identity) {
      return { identityId: identity.id };
    }
  }

  const received = [
    ...(recipients.to ?? []),
    ...(recipients.cc ?? []),
    ...(recipients.bcc ?? []),
  ].flatMap((recipient) => recipient.email?.trim() || []);
  const matching = (normalize: (email: string) => string) => {
    const addresses = new Set(received.map(normalize));
    return identities.find((identity) => addresses.has(normalize(identity.email)));
  };

  const identity = matching(normalizeEmailAddress) ?? matching(normalizeBaseEmailAddress);
  return identity ? { identityId: identity.id } : null;
}

type ReplySourceMessage = MailSimpleLoginFields & {
  from?: ReplyRecipient[] | null;
  to?: ReplyRecipient[] | null;
  cc?: ReplyRecipient[] | null;
  bcc?: ReplyRecipient[] | null;
};

/** Who a reply goes out as. Only the one plus address the sender wrote to, or the sender of the user's own message, replaces the receiving identity; a SimpleLogin forward never does. */
export function resolveMessageReplyFrom(
  identities: readonly ReplyIdentity[],
  message: ReplySourceMessage,
): ReplyFromResolution | null {
  const receiving = resolveMessageForwardFrom(identities, message);
  if (getSimpleLoginForward(message)) return receiving;
  const own = message.from?.length === 1 ? findMailSenderByAddress(identities, message.from[0]?.email) : null;
  if (own) return { identityId: own.id };
  const [addressed, ...others] = addressedMailSenders(identities, message);
  return addressed && others.length === 0 && isPlusSender(addressed.id)
    ? { identityId: addressed.id }
    : receiving;
}

/** Who a forward goes out as: the identity the message reached, because its new recipients never saw the plus address. */
export function resolveMessageForwardFrom(
  identities: readonly ReplyIdentity[],
  message: ReplySourceMessage,
): ReplyFromResolution | null {
  return resolveReplyFrom(identities, {
    deliveredTo: getDeliveredToAddresses(message),
    to: message.to ?? undefined,
    cc: message.cc ?? undefined,
    bcc: message.bcc ?? undefined,
  });
}

/** Who unsubscribe mail goes out as: the exact address the list wrote to when it can send, since a list matches on it, else the reply sender. */
export function resolveMailCommandFrom(
  identities: readonly ReplyIdentity[],
  message: ReplySourceMessage,
): ReplyFromResolution | null {
  const listed = getSimpleLoginForward(message)
    ? null
    : findMailSenderByAddress(identities, getOriginalRecipient(message));
  return listed ? { identityId: listed.id } : resolveMessageReplyFrom(identities, message);
}

/** The masked address a message was delivered to; without the server's note, only when it names no address of this account that can answer. */
function deliveredMaskedAddress(
  identities: readonly { email: string }[],
  message: ReplySourceMessage,
): string | null {
  const own = new Set(identities.map((identity) => solaceMailboxAddress(identity.email)));
  const sentByUser = message.from?.some(({ email }) => own.has(solaceMailboxAddress(email ?? "")));
  if (sentByUser) return null;
  // To and Cc can name someone else's masked address, or leave out the one a Bcc or a list used.
  const original = getOriginalRecipient(message);
  const reached = original || getDeliveredToAddresses(message)[0]?.email?.trim().toLowerCase();
  if (isMaskedMailAddress(reached)) return reached ?? null;
  if (original !== undefined) return null;
  const recipients = [...(message.to ?? []), ...(message.cc ?? [])].flatMap(
    (recipient) => recipient.email?.trim().toLowerCase() || [],
  );
  if (recipients.some((email) => own.has(solaceMailboxAddress(email)))) return null;
  return recipients.find(isMaskedMailAddress) ?? null;
}

/** The masked address a reply would leave behind; none for a SimpleLogin forward, whose replies go out through the alias. */
export function receivedMaskedAddress(
  identities: readonly { email: string }[],
  message: ReplySourceMessage,
): string | null {
  return getSimpleLoginForward(message) ? null : deliveredMaskedAddress(identities, message);
}

/** The address to name before unsubscribing: mail goes out from a real one, while a one-click request is about the one that is on the list. */
export function unsubscribeAddress(
  identities: readonly ReplyIdentity[],
  message: ReplySourceMessage,
  target: MailUnsubscribeTarget,
): string | null {
  return (
    (target.type === "one-click" ? receivedMaskedAddress(identities, message) : null) ??
    findMailSender(identities, resolveMailCommandFrom(identities, message)?.identityId)?.email ??
    null
  );
}

/** Marks a saved reply to mail from a masked address, so reopening it warns again; it tells the server nothing beyond the delivery it made. */
export const MASKED_REPLY_KEYWORD = "$solace-masked-reply";

/** Whether a reply to this message, or this saved reply, leaves a masked address for a real one. */
export function answersMaskedAddress(
  identities: readonly { email: string }[],
  message: (ReplySourceMessage & { keywords?: Record<string, boolean> }) | null | undefined,
): boolean {
  if (!message) return false;
  if (message.keywords?.[MASKED_REPLY_KEYWORD]) return true;
  return !message.keywords?.$draft && receivedMaskedAddress(identities, message) !== null;
}

function withOthers(first: string, others: number): string {
  return others > 0 ? `${first} and ${others} ${others === 1 ? "other" : "others"}` : first;
}

/** Said before sending whenever people will see another address than the one the user expects to write from; null when they won't. */
export function getSenderNotice(input: {
  identities: readonly ReplyIdentity[];
  fromEmail: string | null | undefined;
  /** Everyone this goes to, as To, Cc and Bcc hold them now. */
  recipients: readonly string[];
  /** The message being answered. */
  message?: ReplySourceMessage | null;
  /** The From of a reopened draft. */
  draftFrom?: string | null;
  /** The reopened draft answers mail from a masked address. */
  draftAnswersMasked?: boolean;
}): string | null {
  const { identities, fromEmail, recipients, message, draftFrom, draftAnswersMasked } = input;
  if (!fromEmail || identities.length === 0) return null;
  // Reply-To or an edited To can send the answer to someone other than the sender, so no name is given here.
  if (message && receivedMaskedAddress(identities, message)) {
    return `You got this at a masked address, which can't send. The recipient will see ${fromEmail}.`;
  }
  if (draftAnswersMasked) {
    return `This answers mail you got at a masked address, which can't send. The recipient will see ${fromEmail}.`;
  }
  const forward = message ? getSimpleLoginForward(message) : null;
  // SimpleLogin hides the user's address only from the people it relays to.
  if (forward || recipients.some(isSimpleLoginReverseAlias)) {
    const own = new Set(identities.map(({ email }) => solaceMailboxAddress(email)));
    const [first, ...others] = recipients.filter(
      (email) => isValidEmailAddress(email) && !isSimpleLoginReverseAlias(email) && !own.has(solaceMailboxAddress(email)),
    );
    const reason = forward
      ? `You got this through ${forward.alias ? `your alias ${forward.alias}` : "a SimpleLogin alias"}.`
      : "This goes only partly through SimpleLogin.";
    if (first) return `${reason} ${withOthers(first, others.length)} will see ${fromEmail}.`;
  }
  return draftFrom?.trim() && !findMailSenderByAddress(identities, draftFrom)
    ? `You can't send from ${draftFrom.trim()}. This goes out from ${fromEmail}.`
    : null;
}

/** Said beside an invitation's answers when declining, which the API sends to the organiser as the signed-in account, would show that address instead of the masked one or the alias. */
export function getInvitationAnswerNotice(
  accountEmail: string | null | undefined,
  identities: readonly { email: string }[],
  message: ReplySourceMessage | null | undefined,
): string | null {
  const email = accountEmail?.trim().toLowerCase();
  if (!message || !email) return null;
  const alias = getSimpleLoginForward(message)?.alias;
  const reason = deliveredMaskedAddress([...identities, { email }], message)
    ? "You got this at a masked address, which can't send."
    : alias
      ? `You got this through your alias ${alias}.`
      : null;
  return reason && `${reason} If you answer No, the organiser will see ${email}.`;
}

export type SimpleLoginComposeNotice = {
  /** Alias the recipient sees instead of the user's address. */
  via: { alias: string; detail: string } | null;
  /** Identity SimpleLogin accepts the reply from, set when the chosen From differs. */
  requiredFrom: { identityId: string; email: string; detail: string } | null;
};

/** Compose notice for replies to a verified SimpleLogin forward; both parts null otherwise. */
export function getSimpleLoginComposeNotice(input: {
  message: ReplySourceMessage;
  identities: readonly ReplyIdentity[];
  fromEmail: string | null | undefined;
  recipients: readonly string[];
}): SimpleLoginComposeNotice {
  const receivingId = resolveMessageReplyFrom(input.identities, input.message)?.identityId;
  const receiving = input.identities.find((identity) => identity.id === receivingId);
  const notice = getSimpleLoginReplyNotice({
    message: input.message,
    recipients: input.recipients,
    fromEmail: input.fromEmail,
    receivingEmail: receiving?.email,
  });
  return {
    via: notice.replyingThrough
      ? {
          alias: notice.replyingThrough.alias,
          detail: `${notice.replyingThrough.sender} sees this alias, not your address.`,
        }
      : null,
    requiredFrom:
      notice.requiredFrom && receiving
        ? {
            identityId: receiving.id,
            email: notice.requiredFrom,
            detail: `SimpleLogin only accepts replies from ${notice.requiredFrom}.`,
          }
        : null,
  };
}

/** Reply or reply-all recipients, never including the user's own addresses or the alias or masked address it arrived on. */
export function resolveMessageReplyRecipients(
  message: ReplySourceMessage,
  input: {
    mode: "reply" | "reply-all";
    fromEmail?: string | null;
    identities?: readonly { email: string }[];
  },
): ReplyAllRecipients {
  const receivedAt =
    getSimpleLoginForward(message)?.alias ?? receivedMaskedAddress(input.identities ?? [], message);
  const recipientsInput = {
    from: message.from,
    replyTo: message.replyTo,
    to: message.to,
    cc: message.cc,
    currentUserEmail: input.fromEmail,
    identityEmails: (input.identities ?? []).map((identity) => identity.email),
    excludeEmails: receivedAt ? [receivedAt] : [],
  };
  return input.mode === "reply-all"
    ? resolveReplyAllRecipients(recipientsInput)
    : { to: resolveReplyRecipients(recipientsInput), cc: [] };
}

/** Who a reply goes to, the first by name when the message gives one and the rest as a count; null when nobody else is on it. */
export function replyTargetName(
  message: ReplySourceMessage,
  input: { fromEmail?: string | null; identities?: readonly { email: string }[] },
): string | null {
  const [email, ...others] = resolveMessageReplyRecipients(message, { mode: "reply", ...input }).to;
  if (!email) return null;
  const named = [message.replyTo, message.from, message.to, message.cc]
    .flatMap((list) => list ?? [])
    .find((address) => address.email?.toLowerCase() === email && address.name?.trim());
  const name = named?.name?.trim() || email;
  return withOthers(name, others.length);
}
