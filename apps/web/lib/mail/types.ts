import {
  type MailVaultKdfParams,
  type MailSenderKeyTrustState,
  type MailTrustObservedKey,
  type PgpSignatureVerificationState,
} from "@workspace/calendar-core";
import type { ParsedMailAttachment } from "@workspace/calendar-core/mail-mime-parser";
import * as z from "@workspace/calendar-core/zod";

export type {
  JmapAttachment,
  JmapBodyPartRef,
  JmapBodyStructure,
  JmapBodyValue,
  JmapEmailChanges,
  JmapEmailMessage,
  JmapIdentity,
  JmapMailbox,
  JmapSession,
  MailAddress,
  MailAttachment,
  MailAttachmentContent,
  MailDemoConfig,
  MailOAuthConfig,
  MailSignup as MailSignupResponse,
  MailVaultBackup as MailVaultBackupRecord,
  MailVaultKdfParams,
} from "@workspace/calendar-core";

/** Only what this app reads: the change itself is read over JMAP. */
const mailRealtimeEventSchema = z.object({
  accountId: z.string(),
  sync: z
    .object({
      calendarImport: z.object({ eventsCreated: z.number(), eventsUpdated: z.number(), eventsDeleted: z.number() }),
    })
    .optional(),
});

export function parseMailRealtimeEvent(value: unknown) {
  return mailRealtimeEventSchema.parse(value);
}

export type { MessageEncryptionState } from "@workspace/calendar-core";

export type { LabelDef, UserKeyVault } from "@workspace/calendar-core/mail-vault-envelope";

export type EncryptedMailVaultRecord = {
  encryptedVaultB64: string;
  kdf: "argon2id";
  kdfParams: MailVaultKdfParams;
};

export type GenerateKeyPairResult = {
  publicKeyArmored: string;
  privateKeyArmored: string;
  fingerprint: string;
};

export type MailSignatureVerificationState = PgpSignatureVerificationState;

export type MailDecryptResult = {
  attachedSenderKey?: MailTrustObservedKey;
  replacementSenderKey?: MailTrustObservedKey;
  /** The decoded text part, shortened to the read limit; null when the message has none or could not be parsed. */
  plaintext: string | null;
  html?: string | null;
  attachments?: ParsedMailAttachment[];
  /** The text or HTML is shorter than the message, so it must not be saved back as a draft. */
  truncated?: boolean;
  /** The start of the decrypted source, sent only when it could not be parsed. */
  sourceText?: string;
  sourceTruncated?: boolean;
  rawMimeFallback?: boolean;
  signatureVerificationLayers?: MailSignatureVerificationState[];
  senderKeyTrustState?: MailSenderKeyTrustState;
  hasVerifiedSignature: boolean;
  signatureVerificationState: MailSignatureVerificationState;
};
