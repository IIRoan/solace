import { CLIENT_ENTITY_ID_PATTERN } from "./content-encryption";
import { isApiError } from "./api-error";
import * as z from "./zod";
import { CRYPTO_POLICY } from "./crypto-policy";
import {
  isValidEmailAddress,
  normalizeEmailAddress,
  solaceMailboxAddress,
  parseRecipientString,
} from "./mail-addresses";
import {
  isVerifiedMailSignature,
  type PgpSignatureVerificationState,
} from "./mail-pgp-layers";

export const MAIL_KEY_CONTINUITY_ENABLED = true;
export const MAIL_TRUST_MAX_RECORDS = 256;
/** Earlier keys a pin keeps after a rotation, so mail signed before it still verifies. */
export const MAIL_TRUST_MAX_PREVIOUS_KEYS = 8;
export const MAIL_TRUST_MAX_PLAINTEXT_BYTES = 1_048_576;
export const MAIL_TRUST_MAX_CIPHERTEXT_LENGTH = 1_400_000;
export const mailTrustQueryKeys = {
  account: (accountId: string) => ["mail-trust", accountId] as const,
  record: (accountId: string, recordId: string) =>
    ["mail-trust-record", accountId, recordId] as const,
};

const fingerprintSchema = z.string().regex(/^(?:[A-F0-9]{40}|[A-F0-9]{64})$/);
const publicKeyArmoredSchema = z
  .string()
  .min(1)
  .max(CRYPTO_POLICY.openPgp.maxPublicKeyChars);
const previousKeySchema = z
  .object({
    fingerprint: fingerprintSchema,
    publicKeyArmored: publicKeyArmoredSchema,
  })
  .strict();
export const mailTrustPinSchema = z
  .object({
    email: z
      .string()
      .min(3)
      .max(320)
      .refine(
        (value) =>
          isValidEmailAddress(value) && value === normalizeEmailAddress(value),
      ),
    fingerprint: fingerprintSchema,
    publicKeyArmored: publicKeyArmoredSchema,
    revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    firstSeen: z.string().datetime(),
    previous: z
      .array(previousKeySchema)
      .max(MAIL_TRUST_MAX_PREVIOUS_KEYS)
      .optional(),
  })
  .strict();
export const mailTrustSignerSchema = mailTrustPinSchema.pick({
  email: true, fingerprint: true, publicKeyArmored: true,
});

const trustRefSchema = mailTrustPinSchema.pick({ email: true, fingerprint: true })
  .extend({ recordId: z.string().regex(CLIENT_ENTITY_ID_PATTERN) });

export const mailTrustIndexSchema = z.object({
  version: z.literal(3),
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1),
  pins: z.array(trustRefSchema).max(MAIL_TRUST_MAX_RECORDS),
  externalSigners: z.array(trustRefSchema).max(MAIL_TRUST_MAX_RECORDS),
}).strict().refine(({ pins, externalSigners }) => {
  const all = [...pins, ...externalSigners];
  return new Set(all.map((ref) => ref.recordId)).size === all.length &&
    new Set(all.map((ref) => ref.email)).size === all.length;
});

export type MailTrustIndex = z.infer<typeof mailTrustIndexSchema>;
export type MailTrustReference = z.infer<typeof trustRefSchema>;

/** Earlier accounts kept the keys inside the directory. The next key change splits them into records on the device. */
export const mailTrustStateSchema = z
  .object({
    version: z.literal([1, 2]),
    revision: z
      .number()
      .int()
      .min(0)
      .max(Number.MAX_SAFE_INTEGER - 1),
    pins: z.array(mailTrustPinSchema).max(MAIL_TRUST_MAX_RECORDS),
    // Outside signing keys never authorize encryption or change the protected-send policy.
    externalSigners: z.array(mailTrustSignerSchema).max(MAIL_TRUST_MAX_RECORDS).optional(),
  })
  .strict()
  .refine((state) => (state.version === 2) === (state.externalSigners !== undefined))
  .refine(
    (state) => {
      const emails = [...state.pins, ...(state.externalSigners ?? [])].map((pin) => pin.email);
      return new Set(emails).size === emails.length;
    },
  );

export type MailTrustState = z.infer<typeof mailTrustStateSchema>;
export type MailTrustPin = z.infer<typeof mailTrustPinSchema>;
export type MailTrustObservedKey = Pick<
  MailTrustPin,
  "publicKeyArmored" | "fingerprint"
>;
/** An offered key, and whether the key it replaces certified it for the pinned address. */
export type MailTrustInspectedKey = MailTrustObservedKey & {
  certifiedByKnown?: boolean;
};
export type MailTrustProblem = {
  kind:
    | "trust_signer"
    | "changed"
    | "unavailable"
    | "missing"
    | "rollback"
    | "capacity"
    | "update_required"
    | "review_changed"
    | "reset_complete";
  email?: string;
  oldFingerprint?: string;
  newFingerprint?: string;
  expectedEncryptedTrust?: string | null;
  resetAllowed?: boolean;
  removablePins?: Pick<MailTrustPin, "email" | "fingerprint">[];
};
export type MailTrustReviewAction =
  | "cancel"
  | "retry"
  | "approve"
  | "reset"
  | { kind: "remove"; email: string; fingerprint: string };

export class MailTrustBlockedError extends Error {
  constructor(public readonly problem: MailTrustProblem) {
    super(mailTrustProblemMessage(problem));
    this.name = "MailTrustBlockedError";
  }
}

export function mailTrustProblemMessage(problem: MailTrustProblem): string {
  switch (problem.kind) {
    case "trust_signer":
      if (problem.oldFingerprint)
        return problem.oldFingerprint === problem.newFingerprint
          ? "The attached certificate updates the saved key. Confirm the fingerprint with the sender before updating it."
          : "This message does not match the saved key. Confirm the new fingerprint with the sender through another trusted channel before replacing it.";
      return "Check this fingerprint with the sender by phone or through another trusted channel before saving.";
    case "changed":
      return "This recipient's saved encryption key changed. Compare the fingerprints before approving the replacement.";
    case "missing":
      return "Your saved encryption-key history is missing. Sending is paused until it is restored or you deliberately reset it.";
    case "rollback":
      return "Your saved encryption-key history is older than this device last saw. Sending is paused. Retry to fetch current history, restore it, or deliberately reset it if it cannot be recovered.";
    case "capacity":
      return "Your saved encryption-key history is full. Existing keys were kept and this message was not sent.";
    case "update_required":
      return "Your encryption-key history uses a newer format. Update Solace before sending; your saved keys were kept.";
    case "reset_complete":
      return "Saved encryption-key history was reset. Review the recipients and send again to establish new keys.";
    case "review_changed":
      return "The encryption key or saved history changed while you reviewed it. Review the current values again.";
    default:
      return "Your saved encryption keys could not be checked. Sending is paused. Retry when the key history is available.";
  }
}

/** Never echo a server response or an OpenPGP exception into the reader. */
export function mailSignerReviewError(error: unknown): string {
  if (error instanceof MailTrustBlockedError) {
    switch (error.problem.kind) {
      case "review_changed":
        return mailTrustProblemMessage(error.problem);
      case "capacity":
        return "Your saved key history is full. The key was not saved.";
      case "update_required":
        return "Update Solace before saving this key.";
      default:
        return "Solace couldn’t check your saved keys. Reopen the message to review the key again.";
    }
  }
  if (isApiError(error) && error.statusCode === 400)
    return "The mail server rejected the key update. The key was not saved.";
  return "Solace couldn’t confirm the save. Reopen the message to check the key before trying again.";
}

export function normalizeMailTrustAddress(value: string): string {
  const email = solaceMailboxAddress(parseRecipientString(value).email);
  if (!isValidEmailAddress(email))
    throw new MailTrustBlockedError({ kind: "unavailable" });
  return email;
}

export function parseMailTrustState(value: unknown): MailTrustState {
  if (
    value &&
    typeof value === "object" &&
    "version" in value &&
    typeof value.version === "number" &&
    value.version > 2
  ) {
    throw new MailTrustBlockedError({ kind: "update_required" });
  }
  const parsed = mailTrustStateSchema.safeParse(value);
  if (!parsed.success) throw new MailTrustBlockedError({ kind: "unavailable" });
  if (
    new TextEncoder().encode(JSON.stringify(parsed.data)).length >
    MAIL_TRUST_MAX_PLAINTEXT_BYTES
  ) {
    throw new MailTrustBlockedError({ kind: "capacity" });
  }
  return parsed.data;
}

export function observeMailTrustPin(
  pin: MailTrustPin | undefined,
  emailInput: string,
  key: MailTrustObservedKey,
  now: string,
  approvedOldFingerprint?: string,
): MailTrustPin {
  const email = normalizeMailTrustAddress(emailInput);
  if (pin && pin.email !== email)
    throw new MailTrustBlockedError({ kind: "review_changed", email });
  if (
    pin &&
    pin.fingerprint !== key.fingerprint &&
    approvedOldFingerprint !== pin.fingerprint
  ) {
    throw new MailTrustBlockedError({
      kind: "changed",
      email,
      oldFingerprint: pin.fingerprint,
      newFingerprint: key.fingerprint,
    });
  }
  if (approvedOldFingerprint && pin?.fingerprint !== approvedOldFingerprint) {
    throw new MailTrustBlockedError({ kind: "review_changed", email });
  }
  if (
    pin?.fingerprint === key.fingerprint &&
    pin.publicKeyArmored === key.publicKeyArmored
  )
    return pin;
  const previous =
    pin && pin.fingerprint !== key.fingerprint
      ? [
          {
            fingerprint: pin.fingerprint,
            publicKeyArmored: pin.publicKeyArmored,
          },
          ...(pin.previous ?? []).filter(
            (earlier) => earlier.fingerprint !== key.fingerprint,
          ),
        ].slice(0, MAIL_TRUST_MAX_PREVIOUS_KEYS)
      : pin?.previous;
  const next: MailTrustPin = {
    email,
    fingerprint: key.fingerprint,
    publicKeyArmored: key.publicKeyArmored,
    revision: pin ? pin.revision + 1 : 1,
    firstSeen: pin?.firstSeen ?? now,
    ...(previous?.length ? { previous } : {}),
  };
  const parsed = mailTrustPinSchema.safeParse(next);
  if (!parsed.success) throw new MailTrustBlockedError({ kind: "unavailable", email });
  return parsed.data;
}

export function createMailTrustReviewBridge() {
  type Handler = (
    problem: MailTrustProblem | null,
  ) => Promise<MailTrustReviewAction>;
  let handler: Handler | null = null;
  return {
    subscribe(next: Handler) {
      if (handler) void handler(null).catch(() => undefined);
      handler = next;
      return () => {
        if (handler === next) handler = null;
      };
    },
    cancel() {
      if (handler) void handler(null).catch(() => undefined);
    },
    request(problem: MailTrustProblem): Promise<MailTrustReviewAction> {
      return handler ? handler(problem) : Promise.resolve("cancel");
    },
  };
}

export const MAIL_TRUST_RESET_WARNING =
  "This forgets every saved correspondent key. The next protected send will establish keys again. Compare fingerprints through another trusted channel first. This cannot recover previous history.";
const MAIL_SIGNER_TRUST_NOTICE =
  "Solace encrypts and syncs this key across your devices to check future signatures. Saving it does not encrypt your replies.";
export const MAIL_TRUST_IDENTITY_NOTICE =
  "Compare the offered fingerprint with your contact through a separate trusted channel. First use records the offered key without independently verifying identity. This device checks its highest saved history revision when local storage is available. A fresh device or cleared local storage cannot detect earlier server history.";
/** Group both sides of a comparison alike. The stored fingerprint stays unformatted. */
export function mailTrustReviewFingerprint(fingerprint: string): string {
  return fingerprint.match(/.{1,4}/g)?.join(" ") ?? fingerprint;
}

export function mailTrustReviewContent(problem: MailTrustProblem, confirmReset: boolean) {
  const { kind, email, oldFingerprint, newFingerprint } = problem;
  const signer = kind === "trust_signer";
  const action = !oldFingerprint ? "Save" : oldFingerprint === newFingerprint ? "Update" : "Replace";
  const facts: { label: string; value: string; fingerprint: boolean }[] = [];
  if (email)
    facts.push({ label: signer ? "Sender" : "Email address", value: email, fingerprint: false });
  if (oldFingerprint)
    facts.push({ label: "Saved fingerprint", value: oldFingerprint, fingerprint: true });
  if (newFingerprint)
    facts.push({ label: signer ? "Key fingerprint" : "Offered fingerprint", value: newFingerprint, fingerprint: true });
  return {
    title: confirmReset ? "Reset saved key history?" : signer ? `${action} public key?` : "Check encryption keys",
    description: confirmReset ? MAIL_TRUST_RESET_WARNING : mailTrustProblemMessage(problem),
    facts,
    notice: signer ? MAIL_SIGNER_TRUST_NOTICE : MAIL_TRUST_IDENTITY_NOTICE,
    approve: signer && email && newFingerprint ? `${action} key`
      : kind === "changed" && oldFingerprint && newFingerprint ? "Approve replacement" : null,
    retry: kind !== "update_required" && !signer,
    reset: problem.resetAllowed === true && problem.expectedEncryptedTrust !== undefined &&
      ["unavailable", "missing", "rollback", "capacity"].includes(kind),
  };
}

export type MailSenderKeyTrustState =
  | {
      kind:
        | "self"
        | "pinned"
        | "unpinned"
        | "missing"
        | "rollback"
        | "update_required"
        | "not_applicable";
    }
  | { kind: "unavailable"; reason: "history" | "directory" | "local" }
  | { kind: "key_changed"; oldFingerprint: string; newFingerprint: string };
export type MailSenderVerification = {
  reviewAttachedKey?: (key: MailTrustObservedKey) => Promise<boolean>;
  reviewReplacement?: (key: MailTrustObservedKey) => Promise<boolean>;
  senderPublicKeyArmored?: string;
  senderKeyTrustState?: MailSenderKeyTrustState;
};

/** Warnings stay prominent; a new sender is ordinary information. */
export type MailSenderTrustNotice = {
  label: string;
  description: string;
  tone: "info" | "warning";
};

export function getMailSenderTrustNotice(
  state: MailSenderKeyTrustState | undefined,
  signature?: PgpSignatureVerificationState,
): MailSenderTrustNotice | null {
  const previousKey = signature === "verified_previous";
  switch (state?.kind) {
    case "key_changed":
      return {
        label: "Sender key changed",
        description: previousKey
          ? "The directory offers a different key. This message was checked against an older saved key. Reading does not approve the replacement."
          : "The directory offers a different key. This message was checked against the previously saved key. Reading does not approve the replacement.",
        tone: "warning",
      };
    case "unpinned":
      return {
        label: "New sender",
        description:
          "No key is saved for this sender yet. Solace saves one when you first send them protected mail and warns you if it later changes.",
        tone: "info",
      };
    case "rollback":
      return {
        label: "Sender key history is older",
        description:
          "Saved history is older than this device last saw. Retry or deliberately recover the saved history; reading does not approve a reset.",
        tone: "warning",
      };
    case "missing":
      return {
        label: "Sender key history missing",
        description:
          "Previously established history is missing. Sender-key continuity is unconfirmed.",
        tone: "warning",
      };
    case "update_required":
      return {
        label: "Update required to check sender key",
        description:
          "Saved key history has a newer format. Update Solace; reading does not reset it.",
        tone: "warning",
      };
    case "unavailable":
      if (state.reason === "local")
        return {
          label: "Local key-history protection unavailable",
          description: previousKey
            ? "The signature was checked with a previous saved key, but this device could not save or check its local history revision. After restarting, older server history cannot be checked against that unsaved revision."
            : "The signature was checked with the saved key, but this device could not save or check its local history revision. After restarting, older server history cannot be checked against that unsaved revision.",
          tone: "warning",
        };
      return state.reason === "directory"
        ? {
            label: "Sender key status unavailable",
            description: previousKey
              ? "The signature was checked with a previous saved key, but the current directory key could not be checked."
              : "The signature was checked with the saved key, but the current directory key could not be checked.",
            tone: "warning",
          }
        : {
            label: "Sender key history unavailable",
            description: signature === "not_signed"
              ? "This message is unsigned. Solace could not check the saved keys for this sender."
              : "Solace could not check this sender's saved keys. A previous signature check cannot confirm the current key.",
            tone: "warning",
          };
    default:
      return null;
  }
}
export function getMailSignatureVerificationLabel(
  signature: PgpSignatureVerificationState,
  trust: MailSenderKeyTrustState | undefined,
): string | null {
  if (signature === "failed")
    return trust?.kind === "key_changed"
      ? "Signature does not match saved key"
      : "Signature verification failed";
  if (signature === "unverified") return "Signature not verified";
  if (signature === "attached_key")
    return "Signed with a key attached to the message";
  if (!isVerifiedMailSignature(signature)) return null;
  const previous = signature === "verified_previous";
  if (trust?.kind === "self")
    return previous
      ? "Signed with your previous local key"
      : "Signed with your local key";
  if (trust?.kind === "key_changed")
    return previous
      ? "Signature matches an older saved key"
      : "Signature matches previous saved key";
  if (
    trust?.kind === "pinned" ||
    (trust?.kind === "unavailable" && trust.reason !== "history")
  )
    return previous
      ? "Signature matches previous saved key"
      : "Signature matches saved key";
  if (!previous && trust?.kind === "unpinned")
    return "Signature matches the sender's published key";
  if (trust || MAIL_KEY_CONTINUITY_ENABLED)
    return "Earlier signature check, key history unconfirmed";
  return previous ? "Signed with a previous key" : "Signature verified";
}

export const mailSenderKeyTrustStateSchema = z.union([
  z
    .object({
      kind: z.enum([
        "self",
        "pinned",
        "unpinned",
        "missing",
        "rollback",
        "update_required",
        "not_applicable",
      ]),
    })
    .strict(),
  z
    .object({
      kind: z.literal("unavailable"),
      reason: z.enum(["history", "directory", "local"]),
    })
    .strict(),
  z
    .object({
      kind: z.literal("key_changed"),
      oldFingerprint: fingerprintSchema,
      newFingerprint: fingerprintSchema,
    })
    .strict(),
]);
