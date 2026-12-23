import {
  getMailSenderTrustNotice,
  getMailSignatureVerificationLabel,
  MAIL_KEY_CONTINUITY_ENABLED,
  type MailSenderKeyTrustState,
} from "./mail-key-continuity";
import { isImportedExternalInvitationEvent } from "./invitation-encryption";
import { isSolaceMailAddress, normalizeEmailAddress } from "./mail-addresses";
import type { MessageEncryptionState } from "./mail-types";
import { getMailReadLimitNotice } from "./mail-mime-limits";
import { isVerifiedMailSignature, type PgpSignatureVerificationState } from "./mail-pgp-layers";
import { verifiedSenderLogoDomain, type SenderLogoFields } from "./sender-identity";

export interface EncryptableCalendarItem {
  encryptionState?: string | null;
  encryptedContent?: string | null;
  encryptedName?: string | null;
  externalId?: string | null;
  isSynced?: boolean | null;
  subscriptionId?: string | null;
}

export type CalendarEncryptionKind = "event" | "calendar" | "category";
export type EncryptionDisplayState = "encrypted" | "plaintext";

export const EVENT_ENCRYPTED_FIELDS = [
  "Title",
  "Description",
  "Location",
  "Color",
  "Category",
];
export const EVENT_READABLE_METADATA = [
  "Dates, times, timezone & all-day status",
  "Recurrence, reminders, participants & other metadata",
];
export const EVENT_INVITATION_ENCRYPTION_HINT =
  "Invitations share readable event details with the server and recipients.";
export const MAIL_READABLE_METADATA =
  "Sender, recipients, subject, date and routing headers remain readable.";
export const MAIL_ENCRYPTION_HINT =
  "Solace encrypts ordinary incoming mail after receipt. Drafts and Sent copies, including their attachments, are encrypted on your device before storage. Mail sent only to Solace accounts is encrypted before delivery. Sender, recipients, subject and routing headers remain readable.";
/** Compose shows this while "Sign messages with my key" is on. */
export const COMPOSE_SIGNED_LABEL = "Signed with your key";
export const COMPOSE_SIGNED_DESCRIPTION =
  "Mail to people outside Solace carries a PGP signature and your public key. Mail to Solace accounts is always signed inside its encryption.";

export function resolveEncryptionState(
  item: EncryptableCalendarItem,
): EncryptionDisplayState {
  if (item.encryptionState) {
    return item.encryptionState === "encrypted" ? "encrypted" : "plaintext";
  }
  return item.encryptedContent?.trim() || item.encryptedName?.trim()
    ? "encrypted"
    : "plaintext";
}

export function getCalendarEncryptionNotice(
  item: EncryptableCalendarItem,
  kind: CalendarEncryptionKind = "event",
) {
  const state = resolveEncryptionState(item);
  const fields =
    kind === "event"
      ? EVENT_ENCRYPTED_FIELDS
      : [`${kind === "calendar" ? "Calendar" : "Category"} name`];
  const metadata =
    kind === "event"
      ? EVENT_READABLE_METADATA
      : [
          "Color, settings & other metadata",
          ...(kind === "calendar" ? ["Ownership & sharing"] : []),
        ];
  const externalInvitation =
    kind === "event" &&
    isImportedExternalInvitationEvent({
      ...item,
      isSynced: Boolean(item.isSynced),
    });
  const description =
    state === "encrypted"
      ? kind === "event"
        ? "Title, description and location are encrypted on your device."
        : `The ${kind} name is encrypted on your device.`
      : kind === "event"
        ? "Event details are readable to the server."
        : `The ${kind} name is readable to the server.`;

  return {
    state,
    label:
      state === "encrypted"
        ? kind === "event"
          ? "End-to-end encrypted"
          : "Name encrypted"
        : "Not encrypted",
    shortLabel: state === "encrypted" ? "Encrypted" : "Plaintext",
    description,
    protectedFields: state === "encrypted" ? fields : [],
    visibleFields: state === "encrypted" ? metadata : [...fields, ...metadata],
    originWarning: externalInvitation
      ? state === "encrypted"
        ? "Encryption protects this calendar copy, not the original email or imported file."
        : "Encryption of this calendar copy does not protect the original invitation email."
      : kind === "event" && state === "encrypted"
        ? EVENT_INVITATION_ENCRYPTION_HINT
        : undefined,
  };
}

export type MailReadState = "pending" | "decrypted" | "read_limit" | "failed";
export type MailMessageContext = "received" | "draft" | "sent";

export function resolveMailReadState(input: {
  error: unknown;
  decrypted: boolean;
  isDecrypting?: boolean;
}): MailReadState {
  if (input.error !== null && input.error !== undefined) {
    const error =
      typeof input.error === "string" ? new Error(input.error) : input.error;
    return getMailReadLimitNotice(error) ? "read_limit" : "failed";
  }
  return input.decrypted && !input.isDecrypting ? "decrypted" : "pending";
}

export function resolveMailMessageContext(
  message: {
    keywords?: Record<string, boolean> | null;
    mailboxIds?: Record<string, boolean> | null;
  },
  mailboxes: readonly { id: string; role?: string | null }[],
): MailMessageContext {
  if (message.keywords?.$draft) return "draft";
  return mailboxes.some(
    (mailbox) => mailbox.role === "sent" && message.mailboxIds?.[mailbox.id],
  )
    ? "sent"
    : "received";
}

export const AUTO_SUBMITTED_JMAP_PROPERTY = "header:Auto-Submitted:asText";

/** What tells mail Solace leaves unsigned from mail that should have carried a signature. */
export type UnsignedMailFields = SenderLogoFields & {
  to?: readonly { email?: string | null }[] | null;
  cc?: readonly { email?: string | null }[] | null;
  [AUTO_SUBMITTED_JMAP_PROPERTY]?: string | null;
};

export type MailSecurityNoticeInput = {
  messageState: MessageEncryptionState;
  accountEncryptedAtRest: boolean;
  signatureVerificationState?: PgpSignatureVerificationState;
  readState: MailReadState;
  messageContext?: MailMessageContext;
  senderKeyTrustState?: MailSenderKeyTrustState;
  message?: UnsignedMailFields | null;
};

export type MailSignatureNoticeInput = Partial<
  Pick<MailSecurityNoticeInput, "readState" | "signatureVerificationState" | "senderKeyTrustState" | "message">
>;

/** Null for outside senders. Headers can be forged, so every reason says the sender is not confirmed. */
function getUnsignedSolaceMailNotice(message: UnsignedMailFields | null | undefined) {
  if (!message?.from?.some((sender) => isSolaceMailAddress(sender.email))) return null;
  const verifiedDomain = verifiedSenderLogoDomain(message);
  const systemMail = verifiedDomain !== null &&
    normalizeEmailAddress(message.from[0]?.email ?? "") === `noreply@${verifiedDomain}`;
  const autoSubmitted = message[AUTO_SUBMITTED_JMAP_PROPERTY]?.trim();
  if (systemMail || (autoSubmitted && !/^no\b/i.test(autoSubmitted)))
    return {
      label: "Automatic message, not signed",
      caption: "Automatic message, not signed",
      description: "Auto-replies and notices from Solace are not signed, so the sender is not confirmed.",
      tone: "plain" as const,
      confirmed: false,
    };
  const sentOutside = [...(message.to ?? []), ...(message.cc ?? [])].some(
    (recipient) => !isSolaceMailAddress(recipient.email),
  );
  if (verifiedDomain && sentOutside)
    return {
      label: "Unsigned message",
      caption: "Unsigned",
      description: "This message also went to someone outside Solace. Such mail is only signed when the sender turns signing on, so the sender is not confirmed.",
      tone: "plain" as const,
      confirmed: false,
    };
  return {
    label: "Not signed",
    caption: null,
    description: "This message has no signature, so the sender is not confirmed. Solace signs mail when every recipient, including Bcc, has a Solace account.",
    tone: "warning" as const,
    confirmed: false,
  };
}

/** A signature authenticates the signed content separately from delivery and mailbox encryption. */
export function getMailSignatureNotice(input: MailSignatureNoticeInput) {
  const { signatureVerificationState: signature, senderKeyTrustState: trust } = input;
  if (input.readState !== "decrypted" || !signature) return null;
  if (signature === "not_signed") {
    const unsigned = getUnsignedSolaceMailNotice(input.message);
    if (unsigned) return unsigned;
    if (trust?.kind !== "pinned") return null;
    return {
      label: "Saved key · Unsigned message",
      caption: "Unsigned",
      description: "You saved a public key for this address. This message has no PGP signature to check against it.",
      tone: "plain" as const,
      confirmed: false,
    };
  }
  const notice = getMailSenderTrustNotice(trust, signature);
  const warning = notice?.tone === "warning" || signature === "failed" || signature === "unverified";
  const confirmed = signature === "verified" && (trust?.kind === "self" || trust?.kind === "pinned");
  const detail = getMailSignatureVerificationLabel(signature, trust);
  const explanation = signature === "attached_key"
    ? "The signature matches the attached public key. Confirm who owns the key before trusting it."
    : [detail, notice?.description].filter(Boolean).join(". ");
  return {
    label: confirmed ? "PGP-signed message"
      : signature === "attached_key" ? "PGP-signed message · Unconfirmed key"
      : signature === "failed" ? "PGP signature check failed"
      : signature === "unverified" ? "PGP signature not verified"
      : "PGP-signed message · " + (notice?.tone === "warning" ? notice.label : detail),
    caption: confirmed ? "PGP verified" : null,
    description: explanation,
    tone: warning ? "warning" as const : "plain" as const,
    confirmed,
  };
}

export function mailSignerPrompt(signature: PgpSignatureVerificationState | undefined) {
  if (signature === "failed")
    return "This signature matches the attached key, but it does not match your saved key. Review the change with the sender.";
  return signature === "attached_key"
    ? "The signature matches the attached public key. Save this key for future messages?"
    : "This message is unsigned. Save the attached public key to check future signatures?";
}

export function getMailSecurityNotice(input: MailSecurityNoticeInput): {
  label: string;
  description: string;
  tone: "encrypted" | "warning" | "plain";
} {
  if (input.readState === "read_limit") {
    return {
      label: "Reading limit reached",
      description:
        "This message exceeds the size or complexity limits for this reader.",
      tone: "plain",
    };
  }
  if (input.readState === "failed") {
    return {
      label: "Decryption failed",
      description: "This device could not decrypt the detected PGP payload.",
      tone: "warning",
    };
  }

  if (input.messageState === "plain" || input.messageState === "unknown_encrypted") {
    const signed = getMailSignatureNotice(input);
    if (signed && (input.signatureVerificationState !== "not_signed" || signed.tone === "warning")) return signed;
  }
  const pgp =
    input.messageState === "inline_pgp" ||
    input.messageState === "pgp_mime" ||
    input.messageState === "internal_e2ee";
  if (pgp) {
    if (input.readState !== "decrypted") {
      return {
        label: "PGP content detected",
        description: "This device has not finished opening the PGP payload.",
        tone: "plain",
      };
    }
    const protection =
      input.messageState === "pgp_mime"
        ? "The body and attachments inside the encrypted MIME payload are protected."
        : "The PGP message content was decrypted on this device. Content and attachments outside that payload are not protected by it.";
    const storage =
      input.messageContext === "draft"
        ? "Solace encrypts drafts on your device before saving them."
        : input.messageContext === "sent"
          ? "Solace encrypts Sent copies on your device before saving them."
          : input.accountEncryptedAtRest
            ? "Solace encrypts ordinary incoming mail after receipt."
            : "";
    const trust =
      input.senderKeyTrustState ??
      (MAIL_KEY_CONTINUITY_ENABLED &&
      isVerifiedMailSignature(input.signatureVerificationState)
        ? { kind: "unavailable" as const, reason: "history" as const }
        : undefined);
    const trustNotice = getMailSenderTrustNotice(
      trust,
      input.signatureVerificationState,
    );
    const signatureLabel = getMailSignatureVerificationLabel(
      input.signatureVerificationState ?? "not_signed",
      trust,
    );
    const previousKeyNotice = input.signatureVerificationState === "verified_previous"
      ? "The signing date does not prove this message was sent before key rotation. "
      : "";
    if (trustNotice?.tone === "warning")
      return {
        label: `PGP encrypted: ${trustNotice.label.toLowerCase()}`,
        description:
          `${protection} ${signatureLabel ? `${signatureLabel}. ` : ""}${previousKeyNotice}${trustNotice.description} ${storage}`.trim(),
        tone: "warning",
      };
    const unsigned = input.signatureVerificationState === "not_signed"
      ? getUnsignedSolaceMailNotice(input.message)
      : null;
    if (unsigned?.tone === "warning") {
      return {
        label: "Encrypted, not signed",
        description: `${protection} ${unsigned.description} ${storage}`.trim(),
        tone: "warning",
      };
    }
    if (input.signatureVerificationState === "failed") {
      return {
        label: "PGP encrypted, signature check failed",
        description:
          `${protection} The sender signature failed verification. ${storage}`.trim(),
        tone: "warning",
      };
    }
    if (input.signatureVerificationState === "unverified") {
      return {
        label: "PGP encrypted, signature not verified",
        description:
          `${protection} This device could not verify the sender signature. ${storage}`.trim(),
        tone: "warning",
      };
    }
    if (input.signatureVerificationState === "attached_key") {
      return {
        label: "PGP encrypted, signed with an unconfirmed key",
        description:
          `${protection} The signature matches a key attached to this message for the sender's address. That proves the sender holds that key, not who owns it. ${storage}`.trim(),
        tone: "plain",
      };
    }
    if (input.signatureVerificationState === "verified_previous") {
      return {
        label: `PGP encrypted: ${signatureLabel?.toLowerCase()}`,
        description:
          `${protection} ${signatureLabel}. ${previousKeyNotice}${trustNotice ? `${trustNotice.description} ` : ""}${storage}`.trim(),
        tone: "plain",
      };
    }
    const verified = input.signatureVerificationState === "verified";
    return {
      label:
        verified && trust
          ? `PGP encrypted: ${signatureLabel?.toLowerCase()}`
          : verified
            ? "PGP encrypted & verified"
            : "PGP encrypted",
      description:
        `${protection} ${verified ? "Signature verified with the sender key on this device. " : ""}${trustNotice ? `${trustNotice.description} ` : ""}${storage}`.trim(),
      tone: "encrypted",
    };
  }

  if (input.messageState === "unknown_encrypted") {
    return {
      label: "Encryption unconfirmed",
      description:
        "An attachment matches a PGP file type or filename. This does not establish encryption of the message body.",
      tone: "warning",
    };
  }

  if (input.accountEncryptedAtRest) {
    return {
      label: "Mailbox encryption enabled",
      description:
        "Solace encrypts ordinary incoming mail after receipt. No encrypted message body was detected in this message.",
      tone: "plain",
    };
  }

  return {
    label: "No message encryption detected",
    description:
      "No encrypted message body was detected. This indicator does not describe transport encryption.",
    tone: "plain",
  };
}
