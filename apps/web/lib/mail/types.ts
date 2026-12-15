import {
  normalizeJmapHeaderValues,
  type MailVaultKdfParams,
  type JmapBodyStructure,
  type JmapEmailMessage,
  type JmapMailbox,
  type MailSenderKeyTrustState,
  type MailTrustObservedKey,
  type PgpSignatureVerificationState,
} from "@workspace/calendar-core";
import type { ParsedMailAttachment } from "@workspace/calendar-core/mail-mime-parser";
import type { MailVaultPreviousKey } from "@workspace/calendar-core/mail-key-rotation";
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

export type MailRealtimeEvent = {
  type: "mail.changed";
  accountId: string;
  changedTypes: string[];
  receivedAt: string;
  sync?: MailSyncResponse;
};

export type MailSyncThreadRecord = {
  id: string;
  emailIds: string[];
};

export type MailCalendarImportSummary = {
  messagesScanned: number;
  icsPartsFound: number;
  eventsCreated: number;
  eventsUpdated: number;
  eventsDeleted: number;
  errors: string[];
};

export type MailSyncCollection<T> = {
  oldState: string | null;
  newState: string;
  created: string[];
  updated: string[];
  destroyed: string[];
  records: T[];
};

export type MailSyncResponse = {
  accountId: string;
  initialized: boolean;
  changedTypes: string[];
  email: MailSyncCollection<JmapEmailMessage>;
  mailbox: MailSyncCollection<JmapMailbox>;
  thread: MailSyncCollection<MailSyncThreadRecord>;
  calendarImport?: MailCalendarImportSummary;
};

const mailAddressSchema = z.object({
  email: z.string(),
  name: z.string().nullable().optional(),
});

const jmapBodyPartRefSchema = z.object({
  partId: z.string().optional(),
});

const jmapBodyValueSchema = z.object({
  value: z.string().optional(),
  isTruncated: z.boolean().optional(),
});

/** JMAP may send explicit null for absent optional fields. */
function jmapOptional<T extends z.ZodTypeAny>(schema: T) {
  return z.preprocess((value) => (value === null ? undefined : value), schema);
}

const jmapHeaderValuesSchema = jmapOptional(
  z.preprocess(
    (value) => {
      const normalized = normalizeJmapHeaderValues(value);
      return normalized.length > 0 ? normalized : undefined;
    },
    z.array(z.string()).optional(),
  ),
);

const jmapBodyStructureSchema: z.ZodType<JmapBodyStructure, unknown> = z.lazy(() =>
  z.object({
    type: jmapOptional(z.string().optional()),
    blobId: jmapOptional(z.string().optional()),
    name: jmapOptional(z.string().optional()),
    subParts: jmapOptional(z.array(jmapBodyStructureSchema).optional()),
  }),
);

const jmapAttachmentSchema = z.object({
  blobId: z.string().nullable().optional(),
  name: z.string().nullable().optional(),
  type: z.string().nullable().optional(),
  size: z.number().nullable().optional(),
  disposition: z.string().nullable().optional(),
  cid: z.string().nullable().optional(),
});

const jmapEmailMessageSchema = z.object({
  id: z.string(),
  blobId: z.string().optional(),
  threadId: z.string().optional(),
  messageId: z.array(z.string()).optional(),
  inReplyTo: z.array(z.string()).optional(),
  references: z.array(z.string()).optional(),
  mailboxIds: z.record(z.string(), z.boolean()).optional(),
  subject: z.string().nullable().optional(),
  from: jmapOptional(z.array(mailAddressSchema).optional()),
  to: jmapOptional(z.array(mailAddressSchema).optional()),
  cc: jmapOptional(z.array(mailAddressSchema).optional()),
  bcc: jmapOptional(z.array(mailAddressSchema).optional()),
  receivedAt: z.string().optional(),
  keywords: z.record(z.string(), z.boolean()).optional(),
  preview: z.string().nullable().optional(),
  hasAttachment: z.boolean().optional(),
  "header:Content-Type:asText": jmapOptional(z.string().optional()),
  size: z.number().optional(),
  bodyStructure: jmapBodyStructureSchema.optional(),
  bodyValues: z.record(z.string(), jmapBodyValueSchema).optional(),
  textBody: z.array(jmapBodyPartRefSchema).optional(),
  htmlBody: z.array(jmapBodyPartRefSchema).optional(),
  attachments: z.array(jmapAttachmentSchema).optional(),
  replyTo: jmapOptional(z.array(mailAddressSchema).optional()),
  "header:Delivered-To:asAddresses:all": jmapOptional(
    z.array(z.array(mailAddressSchema).nullable()).optional(),
  ),
  "header:X-Solace-SimpleLogin:asText": jmapOptional(z.string().optional()),
  "header:X-SimpleLogin-Envelope-To:asAddresses": jmapOptional(
    z.array(mailAddressSchema).optional(),
  ),
  "header:X-SimpleLogin-Unsub-Behaviour:asText": jmapOptional(z.string().optional()),
  "header:List-Unsubscribe:asURLs": jmapOptional(z.array(z.string()).optional()),
  "header:List-Unsubscribe-Post:asText": jmapOptional(z.string().optional()),
  "header:Authentication-Results:asText:all": jmapHeaderValuesSchema.optional(),
  "header:Received": jmapHeaderValuesSchema.optional(),
  "header:DKIM-Signature": jmapHeaderValuesSchema.optional(),
});

const jmapMailboxSchema = z.object({
  id: z.string(),
  name: z.string(),
  role: z.string().nullable().optional(),
  parentId: z.string().nullable().optional(),
  sortOrder: z.number().optional(),
});

const mailSyncThreadRecordSchema = z.object({
  id: z.string(),
  emailIds: z.array(z.string()),
});

const mailCalendarImportSummarySchema = z.object({
  messagesScanned: z.number(),
  icsPartsFound: z.number(),
  eventsCreated: z.number(),
  eventsUpdated: z.number(),
  eventsDeleted: z.number(),
  errors: z.array(z.string()),
});

const mailSyncCollectionSchema = <T extends z.ZodTypeAny>(recordSchema: T) =>
  z.object({
    oldState: z.string().nullable(),
    newState: z.string(),
    created: z.array(z.string()),
    updated: z.array(z.string()),
    destroyed: z.array(z.string()),
    records: z.array(recordSchema),
  });

const mailSyncResponseSchema = z.object({
  accountId: z.string(),
  initialized: z.boolean(),
  changedTypes: z.array(z.string()),
  email: mailSyncCollectionSchema(jmapEmailMessageSchema),
  mailbox: mailSyncCollectionSchema(jmapMailboxSchema),
  thread: mailSyncCollectionSchema(mailSyncThreadRecordSchema),
  calendarImport: mailCalendarImportSummarySchema.optional(),
});

const mailRealtimeEventSchema = z.object({
  type: z.literal("mail.changed"),
  accountId: z.string(),
  changedTypes: z.array(z.string()),
  receivedAt: z.string(),
  sync: mailSyncResponseSchema.optional(),
});

export function parseMailRealtimeEvent(value: unknown): MailRealtimeEvent {
  return mailRealtimeEventSchema.parse(value) as MailRealtimeEvent;
}

/** The sync answer with its JMAP records checked; the shared client checks only the envelope. */
export function parseMailSyncResponse(value: unknown): MailSyncResponse {
  return mailSyncResponseSchema.parse(value) as MailSyncResponse;
}

export type { MessageEncryptionState } from "@workspace/calendar-core";

export type LabelDef = {
  id: string;
  name: string;
  color: string;
};

export type UserKeyVault = {
  userId: string;
  email: string;
  publicKeyArmored: string;
  publicKeyFingerprint: string;
  encryptedPrivateKeyArmored: string;
  kdf: "argon2id";
  kdfParams: MailVaultKdfParams;
  vaultVersion: number;
  createdAt: string;
  labels?: LabelDef[];
  /** Earlier mail keys, kept so mail sealed to them stays readable. */
  previousKeys?: MailVaultPreviousKey[];
};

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
  /** The start of the decrypted source, sent only when there is no text part to show. */
  sourceText?: string;
  sourceTruncated?: boolean;
  rawMimeFallback?: boolean;
  signatureVerificationLayers?: MailSignatureVerificationState[];
  senderKeyTrustState?: MailSenderKeyTrustState;
  hasVerifiedSignature: boolean;
  signatureVerificationState: MailSignatureVerificationState;
};
