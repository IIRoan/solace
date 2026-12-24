import { isSolaceMailAddress, normalizeEmailAddress, solaceMailboxAddress } from "./mail-addresses";
import { getOriginalRecipient, getSimpleLoginForward, type MailSimpleLoginFields } from "./mail-simplelogin";
import { parseSubAddress } from "./mail-sub-addressing";

const TAG_SEPARATOR = "+";
const MAX_LOCAL_PART_LENGTH = 64;
const RECEIVED_TAG = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const TYPED_TAG = /^[a-z0-9]+(?:[._-]+[a-z0-9]+)*$/;

type SenderIdentity = { id: string; email: string };

/** The identity behind a sender; JMAP ids never contain "+", so `<identity id>+<tag>` names one of its plus addresses. */
export function senderIdentityId(senderId: string): string {
  return senderId.split(TAG_SEPARATOR, 1)[0] ?? senderId;
}

export function isPlusSender(senderId: string): boolean {
  return senderId.includes(TAG_SEPARATOR);
}

function plusAddress(email: string, tag: string): string | null {
  const { localPart, domain } = parseSubAddress(normalizeEmailAddress(email));
  if (!localPart || !domain || localPart.includes(TAG_SEPARATOR) || !RECEIVED_TAG.test(tag)) return null;
  const local = `${localPart}${TAG_SEPARATOR}${tag}`;
  return local.length > MAX_LOCAL_PART_LENGTH ? null : `${local}@${domain}`;
}

/** The one rule for who mail goes out as: an identity, or a plus address derived from it, so an address the account does not own has no sender. */
export function findMailSender<T extends SenderIdentity>(
  identities: readonly T[],
  senderId: string | null | undefined,
): T | null {
  if (!senderId) return null;
  const identityId = senderIdentityId(senderId);
  const identity = identities.find((entry) => entry.id === identityId) ?? null;
  if (!identity || !isPlusSender(senderId)) return identity;
  const email = plusAddress(identity.email, senderId.slice(identityId.length + 1));
  return email ? { ...identity, id: senderId, email } : null;
}

/** The sender for an address, or null when this account can't send from it. */
export function findMailSenderByAddress<T extends SenderIdentity>(
  identities: readonly T[],
  address: string | null | undefined,
): T | null {
  const email = normalizeEmailAddress(address ?? "");
  if (!email) return null;
  const exact = identities.find((entry) => normalizeEmailAddress(entry.email) === email);
  if (exact) return exact;
  const { baseUser, tag, domain } = parseSubAddress(email);
  if (!tag) return null;
  const base = identities.find((entry) => normalizeEmailAddress(entry.email) === `${baseUser}@${domain}`);
  return base ? findMailSender(identities, `${base.id}${TAG_SEPARATOR}${tag}`) : null;
}

type AddressedMessage = MailSimpleLoginFields & Partial<Record<"from" | "to" | "cc", { email?: string | null }[] | null>>;

/** The account's own senders a message was written to, once each. */
export function addressedMailSenders<T extends SenderIdentity>(
  identities: readonly T[],
  message: AddressedMessage | null | undefined,
): T[] {
  const senders = new Map<string, T>();
  for (const { email } of [...(message?.to ?? []), ...(message?.cc ?? [])]) {
    const sender = findMailSenderByAddress(identities, email);
    if (sender) senders.set(sender.id, sender);
  }
  return [...senders.values()];
}

/** What the From picker lists: every identity, then the plus addresses this message involves and the chosen one. */
export function listMailSenders<T extends SenderIdentity>(
  identities: readonly T[],
  selectedId: string | null | undefined,
  message?: AddressedMessage | null,
): T[] {
  const own = findMailSenderByAddress(identities, message?.from?.[0]?.email);
  // A Bcc or a list can leave out the plus address it was sent to, so that one is offered and never picked by itself.
  const original = message && !getSimpleLoginForward(message) ? getOriginalRecipient(message) : null;
  const candidates = [
    ...identities,
    ...addressedMailSenders(identities, message),
    findMailSenderByAddress(identities, original),
    own,
    findMailSender(identities, selectedId),
  ];
  return [
    ...new Map(candidates.flatMap((sender) => (sender ? [[sender.id, sender] as const] : []))).values(),
  ];
}

export const PLUS_SENDER_LABELS = {
  title: "Use a plus address",
  placeholder: "shop",
  use: "Use",
  help: "Replies to a plus address still reach your inbox.",
} as const;

export type PlusSenderInput = { senderId: string; error?: never } | { senderId?: never; error: string };

/** The identity plus addresses are made from, which is never itself a plus address. */
export function plusSenderBase<T extends SenderIdentity>(
  identities: readonly T[],
  selectedId: string | null | undefined,
): T | null {
  const canCarryTag = (identity: T | undefined) =>
    identity && !parseSubAddress(identity.email).localPart.includes(TAG_SEPARATOR) ? identity : null;
  const selected = identities.find((entry) => entry.id === senderIdentityId(selectedId ?? ""));
  return canCarryTag(selected) ?? identities.find((entry) => canCarryTag(entry)) ?? null;
}

/** Reads what the user typed after the "+", with the inline error to show beside the field. */
export function parsePlusSenderInput(identity: SenderIdentity, value: string): PlusSenderInput {
  const tag = value.trim().toLowerCase();
  if (!tag) return { error: "Type a word to add after the plus." };
  if (!TYPED_TAG.test(tag)) return { error: "Use letters and numbers, with dots, dashes or underscores between them." };
  return plusAddress(identity.email, tag)
    ? { senderId: `${identity.id}${TAG_SEPARATOR}${tag}` }
    : { error: "That makes the address too long." };
}

/** The code always holds a digit, so names such as mark.stone never match, and sign-up refuses mailboxes of this shape. */
const SHORT_MASKED_LOCAL_PART = /^(?=[a-z]*\d)[a-hjkmnp-z2-9]{4}\.[a-z0-9_]+$/;
const LONG_MASKED_LOCAL_PART = /^[a-z0-9_]+\.([a-z0-9]{1,25})$/;

/** Tells a masked address from an ordinary one without asking the server. */
export function isMaskedMailAddress(address: string | null | undefined): boolean {
  const email = normalizeEmailAddress(address ?? "");
  if (!isSolaceMailAddress(email)) return false;
  const { localPart } = parseSubAddress(solaceMailboxAddress(email));
  return SHORT_MASKED_LOCAL_PART.test(localPart) || hasMaskedChecksum(localPart);
}

/** Stalwart's own masked addresses, which some accounts made before the short ones, carry a checksum. */
function hasMaskedChecksum(localPart: string): boolean {
  const encoded = LONG_MASKED_LOCAL_PART.exec(localPart)?.[1];
  if (!encoded) return false;
  let value = BigInt(0);
  for (const digit of encoded) value = value * BigInt(36) + BigInt(parseInt(digit, 36));
  const word = (index: number) => (value >> BigInt(32 * index)) & BigInt(0xffffffff);
  return value >> BigInt(128) === BigInt(0) && value >> BigInt(64) > BigInt(0) && word(0) === (word(1) ^ word(2) ^ word(3));
}
