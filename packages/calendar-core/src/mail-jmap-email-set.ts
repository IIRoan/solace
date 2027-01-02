import type { MailSendRecovery } from "./mail-send-recovery";
import * as z from "./zod";
import { bytesToHex } from "./byte-encoding";
import { buildPgpMimeMessage, buildSignedMailMessage, createMailMessageId } from "./mail-pgp-mime";
import {
  parseRecipientString,
  type ParsedMailAddress,
} from "./mail-addresses";
import {
  assertSuccessfulJmapResponses,
  findJmapResponseError,
  MailServerError,
} from "./mail-jmap-validation";
import {
  validateOutgoingJmapMessage,
  validateOutgoingMessageSize,
  validateJmapRequestSize,
  resolveMailboxSearchPageSize,
  type JmapMethodCallLike,
  type MailServerPolicy,
} from "./mail-server-policy";
import { MASKED_REPLY_KEYWORD } from "./mail-reply-identity";
import { isPlusSender } from "./mail-sender";
import {
  assertMailSendHold,
  isMailSendHeld,
  MAX_SEALED_HOLD_MS,
  scheduledSendKeyword,
  SCHEDULED_SEND_KEYWORD_PREFIX,
  type MailSendHold,
  type ScheduledMailSend,
} from "./mail-scheduled-send";

export type JmapEmailSetMethodCall = [
  "Email/set",
  Record<string, unknown>,
  string,
];

export type JmapAttachmentInput = {
  blobId: string;
  name: string;
  type: string;
  size: number;
  disposition?: "attachment" | "inline";
  cid?: string;
};

export type JmapPgpMimeCiphertext = {
  blobId: string;
  size: number;
};

/** Creation id of the self-encrypted Sent copy created next to a plaintext submission. */
export const SENT_COPY_CREATION_ID = "sent1";

type OutgoingEmailHeaders = {
  fromEmail: string;
  fromName?: string | null;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
};

function toJmapAddressList(addresses: string[]): ParsedMailAddress[] {
  return addresses.map((address) => parseRecipientString(address));
}

function buildEmailHeaders(
  input: OutgoingEmailHeaders,
): Record<string, unknown> {
  const fromName = input.fromName?.trim();
  return {
    from: [{ email: input.fromEmail, ...(fromName ? { name: fromName } : {}) }],
    to: toJmapAddressList(input.to),
    ...(input.cc?.length ? { cc: toJmapAddressList(input.cc) } : {}),
    ...(input.bcc?.length ? { bcc: toJmapAddressList(input.bcc) } : {}),
    subject: input.subject,
  };
}

function buildThreadHeaders(input: { inReplyTo?: string[]; references?: string[] }): Record<string, string[]> {
  return {
    ...(input.inReplyTo?.length ? { inReplyTo: input.inReplyTo } : {}),
    ...(input.references?.length ? { references: input.references } : {}),
  };
}

function normalizeJmapBodyValue(value: string): string {
  return value
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\n/g, "\r\n");
}

/** RFC 3156 PGP/MIME body: a version part and the armored ciphertext blob, the layout Stalwart's encryption at rest uses. */
function buildPgpMimeContentFields(
  ciphertext: JmapPgpMimeCiphertext,
): Record<string, unknown> {
  return {
    bodyStructure: {
      type: "multipart/encrypted",
      subParts: [
        { type: "application/pgp-encrypted", partId: "pgp-version" },
        {
          type: "application/octet-stream",
          blobId: ciphertext.blobId,
          size: ciphertext.size,
        },
      ],
    },
    bodyValues: { "pgp-version": { value: "Version: 1\r\n" } },
  };
}

/** JMAP Email/set body fields, using the convenience textBody/htmlBody/attachments properties for plaintext. */
function buildEmailContentFields(input: {
  textBody: string;
  htmlBody?: string;
  attachments?: JmapAttachmentInput[];
  pgpMimeCiphertext?: JmapPgpMimeCiphertext;
}): Record<string, unknown> {
  if (input.pgpMimeCiphertext) {
    return buildPgpMimeContentFields(input.pgpMimeCiphertext);
  }

  const trimmedHtml = input.htmlBody?.trim();
  const bodyValues = {
    text: { value: normalizeJmapBodyValue(input.textBody) },
    ...(trimmedHtml
      ? { html: { value: normalizeJmapBodyValue(trimmedHtml) } }
      : {}),
  };
  const inlineImages = trimmedHtml
    ? (input.attachments ?? []).filter((attachment) => attachment.disposition === "inline" && attachment.cid)
    : [];
  if (inlineImages.length > 0) {
    const toPart = (attachment: JmapAttachmentInput) => ({
      blobId: attachment.blobId,
      type: attachment.type,
      name: attachment.name,
      disposition: attachment.disposition ?? "attachment",
      ...(attachment.cid ? { cid: attachment.cid } : {}),
    });
    const files = (input.attachments ?? []).filter((attachment) => !inlineImages.includes(attachment));
    // The convenience properties would file inline images under multipart/mixed, where many readers list them as attachments.
    const alternative = {
      type: "multipart/alternative",
      subParts: [
        { partId: "text", type: "text/plain" },
        {
          type: "multipart/related",
          subParts: [{ partId: "html", type: "text/html" }, ...inlineImages.map(toPart)],
        },
      ],
    };
    return {
      bodyValues,
      bodyStructure: files.length
        ? { type: "multipart/mixed", subParts: [alternative, ...files.map(toPart)] }
        : alternative,
    };
  }
  return {
    bodyValues,
    textBody: [{ partId: "text", type: "text/plain" }],
    ...(trimmedHtml
      ? { htmlBody: [{ partId: "html", type: "text/html" }] }
      : {}),
    ...(input.attachments?.length
      ? {
          attachments: input.attachments.map((attachment) => ({
            blobId: attachment.blobId,
            type: attachment.type,
            name: attachment.name,
            disposition: attachment.disposition ?? "attachment",
            ...(attachment.cid ? { cid: attachment.cid } : {}),
          })),
        }
      : {}),
  };
}

export type OutgoingJmapMessage = OutgoingEmailHeaders & {
  draftsMailboxId: string;
  sentMailboxId?: string | null;
  textBody: string;
  htmlBody?: string;
  /** An identity's id, or a plus sender's from `findMailSender`. */
  identityId: string;
  attachments?: JmapAttachmentInput[];
  pgpMimeCiphertext?: JmapPgpMimeCiphertext;
  pgpMimeMessage?: string;
  /** RFC 3156 multipart/signed entity for outside recipients, imported as bytes beside its sealed Sent copy. */
  signedMimeMessage?: string;
  contentFingerprint?: string;
  messageId?: string;
  submissionToken?: string;
  recovery?: MailSendRecovery;
  isCurrent?: () => boolean;
  isUiCurrent?: () => boolean;
  getCurrentDraftId?: () => string | null;
  /** Self-encrypted copy stored in Sent when the submission itself is plaintext; null when it is already encrypted to the sender. */
  sentCopyCiphertext: JmapPgpMimeCiphertext | null;
  inReplyTo?: string[];
  references?: string[];
  /** Draft this message replaces; destroyed only once the submission is queued. */
  previousDraftId?: string;
  /** Awaited right before the submission leaves, so a device can record it first; see `readMailSendRecord`. */
  onSubmitting?: () => Promise<void>;
  /** The message was accepted and no copy of it is left in Drafts, which may take a few tries after the send resolved. */
  onFinished?: () => void;
  /** RFC 4865 hold: an undo window or a scheduled release. */
  hold?: MailSendHold;
  answersMasked?: boolean;
};

export type JmapDraft = OutgoingEmailHeaders & {
  draftsMailboxId: string;
  ciphertext: JmapPgpMimeCiphertext;
  inReplyTo?: string[];
  references?: string[];
  /** Copy this draft replaces; destroyed only once the new one is stored. */
  previousDraftId?: string;
  answersMasked?: boolean;
};

/** One JMAP request through a mail client's transport. */
export type JmapRequest = (
  using: string[],
  methodCalls: JmapMethodCallLike[],
) => Promise<{ methodResponses?: JmapMethodCallLike[] }>;

export type SentJmapMessage = {
  emailId: string;
  threadId: string | null;
  submissionId: string;
  /** Who the server refused while it queued the message for everyone else; no bounce tells the sender. */
  refusedRecipients?: string[];
  /** When it goes out, if it was found again while still waiting for its scheduled time. */
  scheduledFor?: string;
  /** A receipt found after reconnect must not restart the original Undo window. */
  undoUntil?: number;
};

export function remainingMailSendHold(hold: MailSendHold | undefined, receipt: SentJmapMessage, now: number): MailSendHold | undefined {
  if (!hold || "until" in hold || receipt.undoUntil === undefined) return hold;
  const forSeconds = Math.min(hold.forSeconds, (receipt.undoUntil - now) / 1000);
  return forSeconds > 0 ? { forSeconds } : undefined;
}

const MAIL_CAPABILITIES = [
  "urn:ietf:params:jmap:core",
  "urn:ietf:params:jmap:mail",
];
const SUBMISSION_CAPABILITIES = [...MAIL_CAPABILITIES, "urn:ietf:params:jmap:submission"];

function holdParameters(input: OutgoingJmapMessage): Record<string, string> {
  const hold = input.hold;
  if (!hold) return {};
  if ("forSeconds" in hold) {
    if (!Number.isInteger(hold.forSeconds) || hold.forSeconds < 1 || hold.forSeconds > 2_592_000) throw new Error("Invalid send time.");
    return { HOLDFOR: String(hold.forSeconds) };
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(hold.until) || !input.submissionToken) throw new Error("Invalid send time.");
  return { HOLDUNTIL: hold.until };
}

const PLUS_IDENTITY_CREATION_ID = "from1";

/** Stalwart accepts a plus address in the envelope only from an identity it verified, so one exists just for this request. */
function plusIdentityMethodCalls(input: OutgoingJmapMessage): { create: JmapMethodCallLike[]; destroy: JmapMethodCallLike[] } {
  if (!isPlusSender(input.identityId)) return { create: [], destroy: [] };
  return {
    create: [
      ["Identity/set", { create: { [PLUS_IDENTITY_CREATION_ID]: { email: input.fromEmail.trim(), name: input.fromName?.trim() ?? "" } } }, "i1"],
    ],
    destroy: [
      ["Identity/set", { "#destroy": { resultOf: "i1", name: "Identity/set", path: `/created/${PLUS_IDENTITY_CREATION_ID}/id` } }, "i2"],
    ],
  };
}

export function buildSendMessageMethodCalls(
  input: OutgoingJmapMessage,
  imported?: JmapPgpMimeCiphertext,
): JmapMethodCallLike[] {
  assertEncryptedMessageParts(input);
  if ((input.pgpMimeMessage || input.signedMimeMessage) && !imported) {
    throw new Error("Encrypted attachment mail must use the import transport.");
  }
  if (input.submissionToken && !/^[a-f0-9]{32}$/.test(input.submissionToken)) throw new Error("Invalid submission reference.");
  const holdParams = holdParameters(input);
  const heldKeywords = {
    ...(input.hold && "until" in input.hold && input.submissionToken
      ? { [scheduledSendKeyword(input.submissionToken)]: true }
      : {}),
    ...(input.hold && input.answersMasked ? { [MASKED_REPLY_KEYWORD]: true } : {}),
  };
  const mailFromParams = {
    ...(input.submissionToken ? { ENVID: input.submissionToken } : {}),
    ...holdParams,
  };
  const headers = buildEmailHeaders(input);
  const seenEnvelopeRecipients = new Set<string>();
  const envelopeRecipients: { email: string }[] = [];
  for (const address of toJmapAddressList([
    ...input.to,
    ...(input.cc ?? []),
    ...(input.bcc ?? []),
  ])) {
    if (seenEnvelopeRecipients.has(address.email)) continue;
    seenEnvelopeRecipients.add(address.email);
    envelopeRecipients.push({ email: address.email });
  }

  const threading = {
    ...(input.messageId || input.sentCopyCiphertext
      ? { messageId: [input.messageId ?? createMailMessageId(input.fromEmail)] }
      : {}),
    ...buildThreadHeaders(input),
  };
  const sealedDraftKeywords = input.sentCopyCiphertext ? {} : heldKeywords;
  const create: Record<string, unknown> = {
    draft1: {
      mailboxIds: { [input.draftsMailboxId]: true },
      keywords: { $seen: true, $draft: true, ...sealedDraftKeywords },
      ...threading,
      ...headers,
      ...buildEmailContentFields(input),
    },
  };

  const submissionParams: Record<string, unknown> = {
    create: {
      s1: {
        emailId: "#draft1",
        identityId: isPlusSender(input.identityId) ? `#${PLUS_IDENTITY_CREATION_ID}` : input.identityId,
        envelope: {
          mailFrom: { email: input.fromEmail.trim(), ...(Object.keys(mailFromParams).length ? { parameters: mailFromParams } : {}) },
          rcptTo: envelopeRecipients,
        },
      },
    },
  };

  if (input.sentCopyCiphertext) {
    // Stalwart queues its own copy of the bytes, so destroying the plaintext email never cancels delivery.
    submissionParams.onSuccessDestroyEmail = ["#s1"];
    if (input.sentMailboxId) {
      create[SENT_COPY_CREATION_ID] = {
        mailboxIds: { [input.sentMailboxId]: true },
        keywords: { $seen: true, ...heldKeywords },
        ...threading,
        ...headers,
        ...buildPgpMimeContentFields(input.sentCopyCiphertext),
      };
    }
  } else if (input.sentMailboxId) {
    submissionParams.onSuccessUpdateEmail = {
      "#s1": {
        [`mailboxIds/${input.sentMailboxId}`]: true,
        [`mailboxIds/${input.draftsMailboxId}`]: null,
        "keywords/$draft": null,
      },
    };
  }

  const plusIdentity = plusIdentityMethodCalls(input);
  return [
    ...plusIdentity.create,
    imported
      ? [
          "Email/import",
          {
            emails: {
              draft1: {
                blobId: imported.blobId,
                mailboxIds: { [input.draftsMailboxId]: true },
                keywords: { $seen: true, $draft: true, ...sealedDraftKeywords },
              },
            },
          },
          "c1",
        ]
      : ["Email/set", { create }, "c1"],
    // An imported signed message keeps its sealed Sent copy in the same request.
    ...(imported && create[SENT_COPY_CREATION_ID]
      ? [["Email/set", { create: { [SENT_COPY_CREATION_ID]: create[SENT_COPY_CREATION_ID] } }, "c3"] satisfies JmapMethodCallLike]
      : []),
    ["EmailSubmission/set", submissionParams, "c2"],
    ...plusIdentity.destroy,
  ];
}

/** A draft is the user's own writing, so it reads as seen whatever keywords an older save or another client left on it. */
export function withDraftsSeen<T extends { keywords?: Record<string, boolean> | null }>(emails: T[]): T[] {
  return emails.map((email) =>
    email.keywords?.$draft && !email.keywords.$seen
      ? { ...email, keywords: { ...email.keywords, $seen: true } }
      : email,
  );
}

/** Drafts are stored only as PGP/MIME encrypted to the account's own key; the headers stay readable. */
export function buildDraftMethodCalls(input: JmapDraft): JmapMethodCallLike[] {
  const create = {
    draft1: {
      mailboxIds: { [input.draftsMailboxId]: true },
      keywords: { $seen: true, $draft: true, ...(input.answersMasked ? { [MASKED_REPLY_KEYWORD]: true } : {}) },
      ...buildThreadHeaders(input),
      ...buildEmailHeaders(input),
      ...buildPgpMimeContentFields(input.ciphertext),
    },
  };
  return [["Email/set", { create }, "c1"]];
}

const createdEmailSchema = z.object({
  id: z.string().min(1),
  threadId: z.string().nullish(),
});
const sendEmailSetResultSchema = z.object({
  created: z
    .object({
      draft1: createdEmailSchema.optional(),
      [SENT_COPY_CREATION_ID]: createdEmailSchema.optional(),
    })
    .nullish(),
});
const submissionRefusalSchema = z.object({
  notCreated: z.object({ s1: z.record(z.string(), z.unknown()) }),
});

const plusIdentityRefusalSchema = z.object({
  notCreated: z.object({ [PLUS_IDENTITY_CREATION_ID]: z.record(z.string(), z.unknown()) }),
});

const draftUpdateSchema = z.object({ updated: z.record(z.string(), z.unknown()).nullish() });

const sendSubmissionResultSchema = z.object({
  created: z.object({ s1: z.object({ id: z.string().min(1), undoStatus: z.string().nullish() }) }),
});
const deliveryStatusSchema = z.record(z.string(), z.object({ delivered: z.string(), smtpReply: z.string().nullish() }));
const deliveryStatusResultSchema = z.object({ list: z.tuple([z.object({ deliveryStatus: deliveryStatusSchema })]) });
const importResultSchema = z.object({
  created: sendEmailSetResultSchema.shape.created,
});
const draftSetResultSchema = z.object({
  created: z.object({ draft1: createdEmailSchema }),
});
const destroyResultSchema = z.object({
  destroyed: z.array(z.string()).nullish(),
  notDestroyed: z.record(z.string(), z.object({ type: z.string() })).nullish(),
});

function resultOf(
  envelope: { methodResponses?: JmapMethodCallLike[] },
  name: string,
): unknown {
  return envelope.methodResponses?.find(([method]) => method === name)?.[1];
}

function assertEncryptedMessageParts(message: OutgoingJmapMessage): void {
  const encrypted =
    Boolean(message.pgpMimeMessage || message.pgpMimeCiphertext) ||
    message.textBody.trimStart().startsWith("-----BEGIN PGP MESSAGE-----");
  if (encrypted && (message.htmlBody?.trim() || message.attachments?.length)) {
    throw new Error(
      "Encrypted mail cannot include plaintext body parts or attachments.",
    );
  }
  if (
    (message.pgpMimeMessage || message.pgpMimeCiphertext) &&
    message.textBody.length > 0
  ) {
    throw new Error(
      "Encrypted mail cannot silently discard a plaintext text body.",
    );
  }
  if (
    message.pgpMimeMessage &&
    (message.pgpMimeCiphertext || message.sentCopyCiphertext)
  ) {
    throw new Error("Encrypted mail has conflicting storage formats.");
  }
  if (
    message.signedMimeMessage &&
    (message.textBody.length > 0 ||
      message.htmlBody?.trim() ||
      message.attachments?.length ||
      message.pgpMimeMessage ||
      message.pgpMimeCiphertext ||
      !message.sentCopyCiphertext)
  ) {
    throw new Error("Signed mail has conflicting body parts.");
  }
}

export type ScopedOutgoingJmapMessage = OutgoingJmapMessage & {
  sendScope: string;
};

export type MailSendAttempt = {
  messageId: string;
  fingerprint: string | null;
  accountId: string | null;
  mayHaveSubmitted: boolean;
  acknowledged: SentJmapMessage | null;
  inFlight: Promise<SentJmapMessage> | null;
  submissionToken: string;
  requestedAt: number | null;
  /** The submission was plaintext, so its copy in Sent is another message than the one submitted. */
  hasSentCopy: boolean;
  cancelled: boolean;
  retired: boolean;
  authorizedCommands: number;
};

export function createMailSendAttempt(fromEmail: string): MailSendAttempt {
  return {
    messageId: createMailMessageId(fromEmail),
    fingerprint: null,
    accountId: null,
    mayHaveSubmitted: false,
    acknowledged: null,
    inFlight: null,
    submissionToken: createMailSendSessionId(),
    requestedAt: null,
    hasSentCopy: false,
    cancelled: false,
    retired: false,
    authorizedCommands: 0,
  };
}

/** What finds a submission again after the app ended before its answer came. */
export const mailSendRecordSchema = z.strictObject({
  accountId: z.string().min(1).max(1024),
  messageId: z.string().min(1).max(300),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  submissionToken: z.string().regex(/^[a-f0-9]{32}$/),
  requestedAt: z.number().int().positive(),
  hasSentCopy: z.boolean(),
  acknowledged: z.strictObject({ emailId: z.string(), threadId: z.string().nullable(), submissionId: z.string(), refusedRecipients: z.array(z.string()).optional(), scheduledFor: z.string().optional(), undoUntil: z.number().optional() }).nullable(),
});
export type MailSendRecord = z.infer<typeof mailSendRecordSchema>;

/** Retry correlation stays in account-scoped process memory across client refreshes. */
export class MailSendAttemptStore {
  private readonly records = new Map<string, MailSendAttempt>();
  private readonly completed = new Set<string>();

  get(scope: string, fromEmail: string): MailSendAttempt {
    if (
      typeof scope !== "string" ||
      !scope ||
      scope.length > 300 ||
      /[\x00-\x1f\x7f]/.test(scope)
    ) {
      throw new Error("A compose session is required before sending.");
    }
    if (!isMailSendScopeOpen(scope) || this.completed.has(scope))
      throw new Error("This compose session has finished. Open a new message before sending.");
    const previous = this.records.get(scope);
    if (previous) return previous;
    const attempt = createMailSendAttempt(fromEmail);
    this.records.set(scope, attempt);
    return attempt;
  }

  discard(scope: string): void {
    const attempt = this.records.get(scope);
    if (attempt) attempt.retired = true;
    if (!attempt?.inFlight && !attempt?.authorizedCommands && !this.isUnanswered(scope)) this.records.delete(scope);
    this.completed.add(scope);
  }

  isUnanswered(scope: string): boolean {
    const attempt = this.records.get(scope);
    return Boolean(attempt?.mayHaveSubmitted && !attempt.acknowledged);
  }

  /** Null until the message may have been submitted. */
  read(scope: string): MailSendRecord | null {
    const attempt = this.records.get(scope);
    if (!attempt?.mayHaveSubmitted) return null;
    const { accountId, messageId, fingerprint, submissionToken, requestedAt, hasSentCopy, acknowledged } = attempt;
    if (!accountId || !fingerprint || requestedAt === null) return null;
    return { accountId, messageId, fingerprint, submissionToken, requestedAt, hasSentCopy, acknowledged };
  }

  /** Takes up a submission an earlier launch made; one this launch already knows stays as it is. */
  restore(scope: string, record: MailSendRecord): void {
    if (this.records.has(scope) || this.completed.has(scope)) return;
    this.records.set(scope, { ...createMailSendAttempt("restored@local.invalid"), ...record, mayHaveSubmitted: true });
  }

  cancelAll(): void {
    for (const attempt of this.records.values()) attempt.cancelled = true;
    this.records.clear();
  }

  complete(scope: string): void {
    if (!this.records.get(scope)?.acknowledged) return;
    this.records.delete(scope);
    this.completed.add(scope);
  }
}

const discardedSendScopes = new Set<string>();
const retiringSendScopes = new Map<string, object>();
const backgroundSendScopes = new Set<string>();
type MailSendScopeRegistration = { readScope: () => string | null; readDraftId?: () => string | null };
let currentDraftRegistration: MailSendScopeRegistration | null = null;
let mailSendOwner: string | null = null;
const accountSendAttempts = new Map<string, MailSendAttemptStore>();
const actionSendAttempts = new Map<string, Map<string, { scope: string; inFlight: Promise<void> | null; cancelled: boolean }>>();

export function createMailSendSessionId(): string {
  return createMailMessageId("session@local.invalid").split("@")[0] ?? "";
}

export function getMailSendAttemptStore(accountId: string): MailSendAttemptStore {
  if (!accountId || accountId.length > 1024 || /[\x00-\x1f\x7f]/.test(accountId))
    throw new Error("A mailbox account is required before sending.");
  const previous = accountSendAttempts.get(accountId);
  if (previous) return previous;
  const store = new MailSendAttemptStore();
  accountSendAttempts.set(accountId, store);
  return store;
}

export function completeMailSendAttempt(accountId: string | null, scope: string): void {
  if (accountId) accountSendAttempts.get(accountId)?.complete(scope);
}

/** The server may have queued this scope's message and never said so, whatever a later try failed on. */
export function hasUnansweredMailSend(scope: string): boolean {
  return [...accountSendAttempts.values()].some((store) => store.isUnanswered(scope));
}

/** The submission this scope made or may have made, to keep on the device until its outcome is known. */
export function readMailSendRecord(scope: string): MailSendRecord | null {
  for (const store of accountSendAttempts.values()) {
    const record = store.read(scope);
    if (record) return record;
  }
  return null;
}

export function createMailSendScopeLifetime() {
  let active: MailSendScopeRegistration | null = null;
  return {
    activate(readScope: () => string | null, readDraftId?: () => string | null): () => void {
      const lifetime = { readScope, readDraftId };
      if (readDraftId) currentDraftRegistration = lifetime;
      active = lifetime;
      const resumed = readScope();
      if (resumed) {
        retiringSendScopes.delete(resumed);
        backgroundSendScopes.delete(resumed);
      }
      return () => {
        if (currentDraftRegistration === lifetime) currentDraftRegistration = null;
        const scope = readScope();
        if (!scope || backgroundSendScopes.has(scope)) return;
        const retirement = {};
        retiringSendScopes.set(scope, retirement);
        queueMicrotask(() => {
          if (active === lifetime || active?.readScope() !== scope) discardMailSendAttempt(scope);
          if (retiringSendScopes.get(scope) === retirement) retiringSendScopes.delete(scope);
        });
      };
    },
  };
}

/** Keeps a send going after its editor closes; an editor that takes the scope up again owns it as before. */
export function continueMailSendInBackground(scope: string): void {
  backgroundSendScopes.add(scope);
}

export function getCurrentMailComposeDraftId(): string | null {
  const current = currentDraftRegistration;
  const scope = current?.readScope();
  return scope && isMailSendScopeOpen(scope) ? current?.readDraftId?.() ?? null : null;
}

export function isMailSendScopeOpen(scope: string): boolean {
  return !discardedSendScopes.has(scope) && !retiringSendScopes.has(scope);
}

export function discardMailSendAttempt(scope: string): void {
  discardedSendScopes.add(scope);
  backgroundSendScopes.delete(scope);
  for (const store of accountSendAttempts.values()) store.discard(scope);
}

export function bindMailSendOwner(ownerUserId: string | null): void {
  if (mailSendOwner === ownerUserId) return;
  clearMailSendAttempts();
  mailSendOwner = ownerUserId;
}

export function clearMailSendAttempts(): void {
  for (const store of accountSendAttempts.values()) store.cancelAll();
  for (const actions of actionSendAttempts.values()) for (const action of actions.values()) action.cancelled = true;
  accountSendAttempts.clear();
  actionSendAttempts.clear();
  discardedSendScopes.clear();
  retiringSendScopes.clear();
  backgroundSendScopes.clear();
  mailSendOwner = null;
  currentDraftRegistration = null;
}

/** A failed command retains its random scope until acceptance is known or the account signs out. */
export async function runMailSendAction(
  accountId: string,
  actionId: string,
  send: (scope: string, isCurrent: () => boolean) => Promise<unknown>,
): Promise<void> {
  let actions = actionSendAttempts.get(accountId);
  if (!actions) {
    actions = new Map();
    actionSendAttempts.set(accountId, actions);
  }
  let attempt = actions.get(actionId);
  if (!attempt) {
    attempt = { scope: `action:${createMailSendSessionId()}`, inFlight: null, cancelled: false };
    actions.set(actionId, attempt);
  }
  if (attempt.inFlight) return attempt.inFlight;
  const current = attempt;
  const sending = Promise.resolve().then(() => {
    if (current.cancelled) throw new Error("This mail action was closed before sending.");
    return send(current.scope, () => !current.cancelled);
  }).then(() => {
    completeMailSendAttempt(accountId, current.scope);
    if (actions.get(actionId) === current) actions.delete(actionId);
  }).catch((error: unknown) => {
    throw isUnconfirmedMailSend(error) ? new Error(UNKNOWN_SUBMISSION_WITHOUT_DRAFT) : error;
  });
  current.inFlight = sending;
  return sending.finally(() => { current.inFlight = null; });
}

/** Closing an editor retires new commands; an authorized command stays fenced by its vault and owner. */
export async function withMailSendCommand<T>(attempt: MailSendAttempt, run: () => Promise<T>): Promise<T> {
  if (attempt.retired || attempt.cancelled) throw new Error("This compose session has closed.");
  attempt.authorizedCommands += 1;
  return run().finally(() => { attempt.authorizedCommands -= 1; });
}

export class JmapHttpStatusError extends MailServerError {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "JmapHttpStatusError";
  }
}

type SendContext = {
  mailAccountId: string;
  submissionAccountId: string;
  policy: MailServerPolicy | null;
  request: JmapRequest;
  attempt: MailSendAttempt;
  uploadMessage?: (wireMessage: string) => Promise<JmapPgpMimeCiphertext>;
  onCleanupError: (error: unknown) => void;
};

export const UNKNOWN_SUBMISSION =
  "Solace couldn't confirm whether this message was sent. Press Send to check again; it won't go out twice. If that keeps failing, you can send it from Drafts, but it could then arrive twice.";
/** The same for a quick reply or a list command, which never had a draft; trying again keeps its scope. */
export const UNKNOWN_SUBMISSION_WITHOUT_DRAFT =
  "Solace couldn't confirm whether this was sent. Try again to check; it won't go out twice.";
export const EARLIER_VERSION =
  "An earlier version of this message was already sent. Your changes are kept; if you send them too, recipients get both.";

export const EARLIER_VERSION_SCHEDULED =
  "An earlier version of this message is already scheduled. Your changes are kept; if you send them too, recipients get both.";

/** The server may have queued the message; sending again in the same scope only looks for that submission. */
export function isUnconfirmedMailSend(error: unknown): boolean {
  return error instanceof Error && error.message === UNKNOWN_SUBMISSION;
}

/** The message went out, or is scheduled, as it was before its last edits, but not to the recipients named here. */
export class EarlierVersionSentError extends Error {
  constructor(readonly refusedRecipients?: string[], readonly scheduledFor?: string) {
    super(scheduledFor ? EARLIER_VERSION_SCHEDULED : EARLIER_VERSION);
    this.name = "EarlierVersionSentError";
  }
}

function joinAddresses(addresses: string[]): string {
  return addresses.length > 1 ? `${addresses.slice(0, -1).join(", ")} and ${addresses.at(-1)}` : addresses.join("");
}

/** Nothing was queued because the server refused every recipient, so sending again reaches nobody twice. */
export class MailRecipientsRefusedError extends Error {
  constructor(addresses: string[], temporary: boolean) {
    super(
      temporary
        ? `Not sent: the mail server can't take mail for ${joinAddresses(addresses)} right now. Try again later.`
        : `Not sent: the mail server refused ${joinAddresses(addresses)}. Check the ${addresses.length > 1 ? "addresses" : "address"} and send again.`,
    );
    this.name = "MailRecipientsRefusedError";
  }
}

/** For a message that went out to its other recipients, which sending it again would reach twice. */
export function refusedRecipientsNotice(addresses: string[]): string {
  const several = addresses.length > 1;
  return `${joinAddresses(addresses)} won't get this message because the mail server refused ${several ? "them" : "it"}. To try again, send it to ${several ? "those addresses" : "that address"} separately.`;
}

type RecipientRefusals = { addresses: string[]; everyone: boolean; temporary: boolean };

/** Stalwart answers a submission as created even when it refused recipients; only their delivery status says so. */
function readRecipientRefusals(status: z.infer<typeof deliveryStatusSchema> | null | undefined): RecipientRefusals {
  const recipients = Object.entries(status ?? {});
  const refused = recipients.filter(([, { delivered }]) => delivered === "no");
  return {
    addresses: refused.map(([address]) => address),
    everyone: refused.length > 0 && refused.length === recipients.length,
    temporary: refused.every(([, { smtpReply }]) => smtpReply?.startsWith("4")),
  };
}

export function assertMailSendCurrent(message: Pick<OutgoingJmapMessage, "isCurrent">): void {
  if (message.isCurrent && !message.isCurrent())
    throw new Error(
      "Your unlocked mailbox changed. Open the message again before sending.",
    );
}

async function sendFingerprint(message: OutgoingJmapMessage): Promise<string> {
  const recipients = (values: string[] | undefined) =>
    (values ?? [])
      .map((value) => {
        const parsed = parseRecipientString(value);
        return {
          email: parsed.email.trim().toLowerCase(),
          name: parsed.name?.trim() ?? null,
        };
      })
      .sort((left, right) =>
        JSON.stringify(left).localeCompare(JSON.stringify(right)),
      );
  if (
    (message.pgpMimeMessage || message.signedMimeMessage || message.contentFingerprint !== undefined) &&
    !/^[a-f0-9]{64}$/.test(message.contentFingerprint ?? "")
  ) {
    throw new Error(
      "Encrypted attachment mail is missing its content fingerprint.",
    );
  }
  const content =
    message.contentFingerprint ??
    JSON.stringify({
      text: message.textBody,
      html: message.htmlBody ?? null,
      attachments: message.attachments ?? [],
      ciphertext: message.pgpMimeCiphertext ?? null,
    });
  const bytes = new TextEncoder().encode(
    JSON.stringify({
      from: message.fromEmail.trim().toLowerCase(),
      fromName: message.fromName?.trim() ?? null,
      to: recipients(message.to),
      cc: recipients(message.cc),
      bcc: recipients(message.bcc),
      subject: message.subject,
      identityId: message.identityId,
      inReplyTo: message.inReplyTo ?? [],
      references: message.references ?? [],
      sendAt: message.hold && "until" in message.hold ? message.hold.until : null,
      content,
    }),
  );
  assertMailSendCurrent(message);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  assertMailSendCurrent(message);
  return bytesToHex(new Uint8Array(digest));
}

const receiptQuery = z.object({
  ids: z.array(z.string().min(1)).max(100),
  total: z.number().int().nonnegative(),
  position: z.number().int().nonnegative(),
});
const receiptEmails = z.object({
  list: z.array(z.object({ id: z.string().min(1), threadId: z.string().nullish(), messageId: z.array(z.string()) })).max(100),
});
const receiptSubmissions = z.object({
  list: z.array(z.object({
    id: z.string().min(1), emailId: z.string().min(1), threadId: z.string().nullish(), undoStatus: z.string(),
    envelope: z.object({ mailFrom: z.object({ parameters: z.record(z.string(), z.unknown()).nullish() }) }).optional(),
    deliveryStatus: deliveryStatusSchema.nullish().catch(null),
  })).max(100),
});

function attemptTimeWindow(attempt: MailSendAttempt, longestHoldMs = 0): { after: string; before: string } {
  const requestedAt = attempt.requestedAt;
  if (requestedAt === null) throw new Error(UNKNOWN_SUBMISSION);
  const clockSkew = 48 * 60 * 60_000;
  return { after: new Date(requestedAt - clockSkew).toISOString(), before: new Date(requestedAt + longestHoldMs + clockSkew).toISOString() };
}

async function findAttemptEmails(message: Pick<OutgoingJmapMessage, "isCurrent">, context: SendContext): Promise<z.infer<typeof receiptEmails>["list"]> {
  const pageSize = context.policy ? resolveMailboxSearchPageSize(context.policy, 100) : 100;
  const request = async (calls: JmapMethodCallLike[]) => {
    assertMailSendCurrent(message);
    assertRequestBudget(MAIL_CAPABILITIES, calls, context.policy);
    const response = await context.request(MAIL_CAPABILITIES, calls);
    assertMailSendCurrent(message);
    assertSuccessfulJmapResponses(response, "Find sent copy");
    return response;
  };
  const readHeaders = async (ids: string[]) => {
    if (!ids.length) return [];
    const read = await request([["Email/get", { accountId: context.mailAccountId, ids, properties: ["id", "threadId", "messageId"] }, "confirmHeaders"]]);
    return receiptEmails.parse(resultOf(read, "Email/get")).list.filter((email) => email.messageId.some((id) => id.replace(/^<|>$/g, "") === context.attempt.messageId));
  };
  const window = attemptTimeWindow(context.attempt);
  const indexed = await request([["Email/query", { accountId: context.mailAccountId, filter: { ...window, header: ["Message-ID", context.attempt.messageId] }, limit: pageSize, calculateTotal: true }, "confirmEmails"]]);
  const indexedPage = receiptQuery.parse(resultOf(indexed, "Email/query"));
  if (indexedPage.ids.length > pageSize) return [];
  const indexedEmails = await readHeaders(indexedPage.ids);
  if (indexedEmails.length) return indexedEmails;
  for (let pageIndex = 0; pageIndex < 10; pageIndex += 1) {
    const position = pageIndex * pageSize;
    const response = await request([["Email/query", { accountId: context.mailAccountId, filter: window, position, limit: pageSize, calculateTotal: true, sort: [{ property: "receivedAt", isAscending: false }] }, "confirmRecentEmails"]]);
    const page = receiptQuery.parse(resultOf(response, "Email/query"));
    if (page.position !== position || page.ids.length > pageSize) return [];
    const matches = await readHeaders(page.ids);
    if (matches.length) return matches;
    if (!page.ids.length || position + page.ids.length >= page.total) break;
  }
  return [];
}

function acceptedRefusals({ addresses, everyone }: RecipientRefusals): Pick<SentJmapMessage, "refusedRecipients"> {
  // A message that was queued and then failed for everyone brings the sender a bounce.
  return addresses.length && !everyone ? { refusedRecipients: addresses } : {};
}

/** An undo window ends within seconds, so only a scheduled message counts as still waiting. */
function scheduledRelease({ undoStatus, envelope }: z.infer<typeof receiptSubmissions>["list"][number]): Pick<SentJmapMessage, "scheduledFor"> {
  const until = envelope?.mailFrom.parameters?.HOLDUNTIL;
  return undoStatus === "pending" && typeof until === "string" && isMailSendHeld({ until }, Date.now()) ? { scheduledFor: until } : {};
}

/** Takes back what a send that reached nobody stored; the draft it would have replaced stays. */
async function refuseSend(message: Pick<OutgoingJmapMessage, "isCurrent">, context: SendContext, storedIds: string[], refusals: RecipientRefusals): Promise<never> {
  const { attempt } = context;
  attempt.mayHaveSubmitted = false;
  // The refused submission stays on the server, so the next try must not be looked up under its token.
  attempt.submissionToken = createMailSendSessionId();
  attempt.messageId = createMailMessageId(attempt.messageId);
  await cleanupEmails(message, context, storedIds).catch(context.onCleanupError);
  throw new MailRecipientsRefusedError(refusals.addresses, refusals.temporary);
}

async function reconcileSubmission(message: Pick<OutgoingJmapMessage, "isCurrent">, context: SendContext): Promise<SentJmapMessage | null> {
  const using = [...MAIL_CAPABILITIES, "urn:ietf:params:jmap:submission"];
  const pageSize = context.policy ? resolveMailboxSearchPageSize(context.policy, 100) : 100;
  const request = async (calls: JmapMethodCallLike[]) => {
    assertMailSendCurrent(message);
    assertRequestBudget(using, calls, context.policy);
    const result = await context.request(using, calls);
    assertMailSendCurrent(message);
    assertSuccessfulJmapResponses(result, "Confirm earlier submission");
    return result;
  };
  // Stalwart compares these dates with when a message goes out, which for a scheduled one is days after it was submitted.
  const window = attemptTimeWindow(context.attempt, MAX_SEALED_HOLD_MS);
  for (let pageIndex = 0; pageIndex < 10; pageIndex += 1) {
    const position = pageIndex * pageSize;
    const queried = await request([["EmailSubmission/query", { accountId: context.submissionAccountId, filter: window, position, limit: pageSize, calculateTotal: true }, "confirmSubmissions"]]);
    const page = receiptQuery.parse(resultOf(queried, "EmailSubmission/query"));
    if (page.position !== position || page.ids.length > pageSize) return null;
    if (page.ids.length) {
      const read = await request([["EmailSubmission/get", { accountId: context.submissionAccountId, ids: page.ids, properties: ["id", "emailId", "threadId", "undoStatus", "envelope", "deliveryStatus"] }, "confirmReceipt"]]);
      const receipt = receiptSubmissions.parse(resultOf(read, "EmailSubmission/get")).list.find((item) => (item.undoStatus === "pending" || item.undoStatus === "final") && item.envelope?.mailFrom.parameters?.ENVID === context.attempt.submissionToken);
      if (receipt) {
        const refusals = readRecipientRefusals(receipt.deliveryStatus);
        if (receipt.undoStatus === "final" && refusals.everyone) {
          const copies = await findAttemptEmails(message, context);
          return refuseSend(message, context, copies.map((email) => email.id), refusals);
        }
        const emails = await findAttemptEmails(message, context).catch(() => []);
        // The server already destroyed the submitted email of a message that has a sealed copy.
        const { hasSentCopy } = context.attempt;
        const stored = emails.find((email) => (email.id === receipt.emailId) !== hasSentCopy);
        const seconds = Number(receipt.envelope?.mailFrom.parameters?.HOLDFOR);
        const undoUntil = receipt.undoStatus === "pending" && context.attempt.requestedAt ? context.attempt.requestedAt + seconds * 1000 : 0;
        return { ...(Number.isInteger(seconds) && seconds > 0 ? { undoUntil } : {}), emailId: stored?.id ?? (hasSentCopy ? "" : receipt.emailId), threadId: stored?.threadId ?? receipt.threadId ?? null, submissionId: receipt.id, ...acceptedRefusals(refusals), ...scheduledRelease(receipt) };
      }
    }
    if (!page.ids.length || position + page.ids.length >= page.total) break;
  }
  return null;
}

function requestCalls(
  message: OutgoingJmapMessage,
  context: SendContext,
  imported?: JmapPgpMimeCiphertext,
): JmapMethodCallLike[] {
  const calls = buildSendMessageMethodCalls(
    { ...message, messageId: context.attempt.messageId, submissionToken: context.attempt.submissionToken },
    imported,
  ).map(([method, params, id]) => [
    method,
    {
      ...params,
      accountId:
        method === "EmailSubmission/set" || method === "Identity/set"
          ? context.submissionAccountId
          : context.mailAccountId,
    },
    id,
  ] satisfies JmapMethodCallLike);
  return [
    ...calls,
    ["EmailSubmission/get", { accountId: context.submissionAccountId, ids: ["#s1"], properties: ["id", "deliveryStatus"] }, "c4"],
  ];
}

function assertRequestBudget(
  using: string[],
  calls: JmapMethodCallLike[],
  policy: MailServerPolicy | null,
): void {
  if (!policy) return;
  const error = validateJmapRequestSize(
    new TextEncoder().encode(JSON.stringify({ using, methodCalls: calls }))
      .byteLength,
    policy,
  );
  if (error) throw new Error(error);
}

async function cleanupEmails(
  message: Pick<OutgoingJmapMessage, "isCurrent">,
  context: SendContext,
  ids: string[],
): Promise<void> {
  if (!ids.length) return;
  assertMailSendCurrent(message);
  const result = await context.request(MAIL_CAPABILITIES, [
    buildEmailDestroyMethodCall(context.mailAccountId, ids),
  ]);
  assertMailSendCurrent(message);
  assertSuccessfulJmapResponses(result, "Remove draft");
}

type AcceptedSend = Pick<OutgoingJmapMessage, "isCurrent" | "isUiCurrent" | "getCurrentDraftId" | "previousDraftId" | "onFinished">;

/** A draft left behind looks like a message that was never sent, so a failed removal is tried again. */
const DRAFT_REMOVAL_RETRIES_MS = [5_000, 30_000, 120_000];

/** Takes the draft of an accepted message out of Drafts; never called before the server accepted it. */
async function finishAcceptedSend(message: AcceptedSend, context: SendContext): Promise<void> {
  const draftId = message.previousDraftId;
  const remove = async () => {
    if (draftId) {
      if (!(message.isUiCurrent?.() ?? true) && message.getCurrentDraftId?.() === draftId) return;
      await cleanupEmails(message, context, [draftId]).catch((error: unknown) => {
        // Already gone, so nothing is left to remove.
        if (!(error instanceof MailServerError && error.type === "notFound")) throw error;
      });
    }
    message.onFinished?.();
  };
  const removeOrRetry = (attempt: number): Promise<void> =>
    remove().catch((error: unknown) => {
      context.onCleanupError(error);
      const delay = DRAFT_REMOVAL_RETRIES_MS[attempt];
      if (delay === undefined || !(message.isCurrent?.() ?? true)) return;
      setTimeout(() => void removeOrRetry(attempt + 1).catch(context.onCleanupError), delay);
    });
  await removeOrRetry(0);
}

/** Looks an unanswered submission up; null while nobody can say whether the server took it, and refused when it reached nobody. */
async function findSubmission(message: Pick<OutgoingJmapMessage, "isCurrent" | "recovery">, context: SendContext): Promise<SentJmapMessage | null> {
  const { attempt } = context;
  const lookup = () => reconcileSubmission(message, context);
  const receipt = attempt.acknowledged ?? await (message.recovery ? message.recovery.run(lookup, true) : lookup()).catch((error: unknown) => {
    if (error instanceof MailRecipientsRefusedError) throw error;
    return null;
  });
  assertMailSendCurrent(message);
  if (receipt) attempt.acknowledged = receipt;
  return receipt;
}

function assertAttemptAccount({ attempt, mailAccountId }: SendContext): void {
  if (attempt.accountId && attempt.accountId !== mailAccountId)
    throw new Error("This compose attempt belongs to another mailbox.");
}

/** The submission this attempt stood for is out, so the edited text is a message of its own if it is sent too. */
function startAttemptOver(attempt: MailSendAttempt): void {
  const { cancelled, retired, authorizedCommands, inFlight } = attempt;
  Object.assign(attempt, createMailSendAttempt(attempt.messageId), { cancelled, retired, authorizedCommands, inFlight });
}

/** Settles a submission an earlier launch made without its content; it never sends anything. */
export async function confirmJmapSend(
  message: AcceptedSend & { /** Changed since, so its draft holds text that was never sent. */ edited?: boolean },
  context: SendContext,
): Promise<SentJmapMessage | null> {
  assertAttemptAccount(context);
  if (!context.attempt.mayHaveSubmitted) return null;
  const receipt = await findSubmission(message, context);
  if (receipt && message.edited) startAttemptOver(context.attempt);
  else if (receipt) await finishAcceptedSend(message, context);
  return receipt;
}

async function confirmAttempt(
  message: OutgoingJmapMessage,
  context: SendContext,
  fingerprint: string,
): Promise<SentJmapMessage> {
  const attempt = context.attempt;
  assertAttemptAccount(context);
  const receipt = await findSubmission(message, context);
  if (!receipt) throw new Error(UNKNOWN_SUBMISSION);
  if (attempt.fingerprint !== fingerprint) {
    startAttemptOver(attempt);
    throw new EarlierVersionSentError(receipt.refusedRecipients, receipt.scheduledFor);
  }
  await finishAcceptedSend(message, context);
  return receipt;
}

async function submitMessage(
  message: OutgoingJmapMessage,
  context: SendContext,
  fingerprint: string,
): Promise<SentJmapMessage> {
  const attempt = context.attempt;
  assertAttemptAccount(context);
  assertMailSendHold(message, Date.now());
  attempt.accountId = context.mailAccountId;
  attempt.fingerprint = fingerprint;
  const using = SUBMISSION_CAPABILITIES;
  let imported: JmapPgpMimeCiphertext | undefined;
  if (message.pgpMimeMessage || message.signedMimeMessage) {
    if (!context.uploadMessage)
      throw new Error("Encrypted attachment import is unavailable.");
    const wireHeaders = { ...message, messageId: attempt.messageId };
    const wire = message.signedMimeMessage
      ? buildSignedMailMessage(wireHeaders, message.signedMimeMessage)
      : buildPgpMimeMessage(wireHeaders, message.pgpMimeMessage ?? "");
    const wireSize = new TextEncoder().encode(wire).byteLength;
    const sizeError = validateOutgoingMessageSize(
      wireSize,
      context.policy?.limits.maxMessageSizeBytes,
    );
    if (sizeError) throw new Error(sizeError);
    assertRequestBudget(
      using,
      requestCalls(message, context, {
        blobId: "x".repeat(1024),
        size: wireSize,
      }),
      context.policy,
    );
    assertMailSendCurrent(message);
    imported = await context.uploadMessage(wire);
    assertMailSendCurrent(message);
    if (
      imported.size !== wireSize ||
      !imported.blobId ||
      imported.blobId.length > 1024
    )
      throw new Error("Encrypted message upload was not confirmed.");
  }
  const sizeError =
    (imported ? null : validateOutgoingJmapMessage(message, context.policy)) ??
    (message.sentCopyCiphertext
      ? validateOutgoingJmapMessage(
          {
            subject: message.subject,
            textBody: "",
            pgpMimeCiphertext: message.sentCopyCiphertext,
          },
          context.policy,
        )
      : null);
  if (sizeError) throw new Error(sizeError);
  const calls = requestCalls(message, context, imported);
  assertMailSendCurrent(message);
  assertRequestBudget(using, calls, context.policy);
  assertMailSendHold(message, Date.now());
  attempt.mayHaveSubmitted = true;
  attempt.requestedAt = Date.now();
  attempt.hasSentCopy = Boolean(message.sentCopyCiphertext);
  const announceSubmission = async () => {
    await message.onSubmitting?.();
    assertMailSendCurrent(message);
  };
  await announceSubmission().catch((error: unknown) => {
    attempt.mayHaveSubmitted = false;
    throw error;
  });
  const envelope = await context.request(using, calls).catch(async (error: unknown) => {
    if (error instanceof JmapHttpStatusError && [400, 401, 403, 413, 429].includes(error.status)) {
      attempt.mayHaveSubmitted = false;
      throw error;
    }
    throw new Error(UNKNOWN_SUBMISSION);
  });
  assertMailSendCurrent(message);
  const importedResult = importResultSchema.safeParse(
    resultOf(envelope, "Email/import"),
  );
  const emails = sendEmailSetResultSchema.safeParse(resultOf(envelope, "Email/set"));
  const setCreated = emails.success ? emails.data.created : null;
  const created = imported
    ? { ...setCreated, ...(importedResult.success ? importedResult.data.created : null) }
    : setCreated;
  const failure = findJmapResponseError(envelope, "Send message");
  const submission = sendSubmissionResultSchema.safeParse(
    resultOf(envelope, "EmailSubmission/set"),
  );
  if (!submission.success) {
    const refused = submissionRefusalSchema.safeParse(resultOf(envelope, "EmailSubmission/set"));
    const methodRefused = envelope.methodResponses?.some(
      ([method, params, id]) =>
        method === "error" &&
        id === "c2" &&
        [
          "forbidden",
          "accountNotFound",
          "invalidArguments",
          "unknownMethod",
          "invalidResultReference",
          "accountNotSupportedByMethod",
          "accountReadOnly",
          "requestTooLarge",
        ].includes(String(params.type)),
    );
    if (refused.success || methodRefused) {
      attempt.mayHaveSubmitted = false;
      await cleanupEmails(
        message,
        context,
        [created?.draft1?.id, created?.[SENT_COPY_CREATION_ID]?.id].filter(
          (id): id is string => Boolean(id),
        ),
      ).catch(context.onCleanupError);
      if (plusIdentityRefusalSchema.safeParse(resultOf(envelope, "Identity/set")).success)
        throw new Error(
          `The mail server won't send from ${message.fromEmail}. Choose another From address and send again.`,
        );
      throw (
        failure ?? new Error("Send message was not submitted for delivery.")
      );
    }
    throw new Error(UNKNOWN_SUBMISSION);
  }
  const deliveryStatus = deliveryStatusResultSchema.safeParse(resultOf(envelope, "EmailSubmission/get"));
  const refusals = readRecipientRefusals(deliveryStatus.data?.list[0].deliveryStatus);
  if (submission.data.created.s1.undoStatus === "final" && refusals.everyone) {
    // The server already ran onSuccessDestroyEmail or onSuccessUpdateEmail, as if the message had gone out.
    const destroyed = envelope.methodResponses?.flatMap(([method, result]) => method === "Email/set" && Array.isArray(result.destroyed) ? result.destroyed : []);
    const storedIds = [created?.draft1?.id, created?.[SENT_COPY_CREATION_ID]?.id].filter((id): id is string => Boolean(id) && !destroyed?.includes(id));
    return refuseSend(message, context, storedIds, refusals);
  }
  const sentCopy = created?.[SENT_COPY_CREATION_ID];
  const receipt = {
    // The submitted message is destroyed once it is queued when a sealed copy should have taken its place.
    emailId: (message.sentCopyCiphertext ? sentCopy : created?.draft1)?.id ?? "",
    threadId: (sentCopy ?? created?.draft1)?.threadId ?? null,
    submissionId: submission.data.created.s1.id,
    ...acceptedRefusals(refusals),
  };
  attempt.acknowledged = receipt;
  if (failure) context.onCleanupError(failure);
  await finishAcceptedSend(message, context);
  return receipt;
}

/** A submission receipt confirms queue acceptance; it never proves delivery to a recipient. */
export async function sendJmapMessage(
  input: OutgoingJmapMessage,
  context: SendContext,
): Promise<SentJmapMessage> {
  if (context.attempt.retired && context.attempt.authorizedCommands === 0) throw new Error("This compose session has closed.");
  const message: OutgoingJmapMessage = {
    ...input,
    isCurrent: () => !context.attempt.cancelled && (input.isCurrent?.() ?? true),
    to: [...input.to],
    cc: input.cc ? [...input.cc] : undefined,
    bcc: input.bcc ? [...input.bcc] : undefined,
    attachments: input.attachments?.map((attachment) => ({ ...attachment })),
    inReplyTo: input.inReplyTo ? [...input.inReplyTo] : undefined,
    references: input.references ? [...input.references] : undefined,
  };
  assertEncryptedMessageParts(message);
  assertMailSendCurrent(message);
  const fingerprint = await sendFingerprint(message);
  assertMailSendCurrent(message);
  if (context.attempt.inFlight) {
    if (context.attempt.fingerprint !== fingerprint)
      throw new Error("Another version is being sent. Your edits are kept.");
    return context.attempt.inFlight;
  }
  const confirm = () => confirmAttempt(message, context, fingerprint);
  const sending = context.attempt.mayHaveSubmitted
    ? confirm()
    : submitMessage(message, context, fingerprint).catch((error: unknown) => {
        if (!message.recovery || !isUnconfirmedMailSend(error) || !context.attempt.mayHaveSubmitted) throw error;
        return confirm();
      });
  context.attempt.inFlight = sending;
  return sending.finally(() => {
    context.attempt.inFlight = null;
  });
}

type HeldSubmissionContext = {
  mailAccountId: string;
  submissionAccountId: string;
  request: JmapRequest;
};

const cancelResultSchema = z.object({
  updated: z.record(z.string(), z.unknown()).nullish(),
  notUpdated: z.record(z.string(), z.object({ type: z.string() })).nullish(),
});

/** "canceledInSent": the server canceled the send but the sealed copy could not be moved out of Sent. */
export type HeldSubmissionCancelResult = "canceled" | "canceledInSent" | "sent";

export async function moveCanceledJmapCopyToDrafts(input: {
  mailAccountId: string;
  request: JmapRequest;
  copyEmailId: string;
  draftsMailboxId: string;
}): Promise<void> {
  const moved = await input.request(MAIL_CAPABILITIES, [
    ["Email/set", {
      accountId: input.mailAccountId,
      // Its other keywords stay, because one says that the draft answers a masked address.
      update: { [input.copyEmailId]: { mailboxIds: { [input.draftsMailboxId]: true }, "keywords/$draft": true, "keywords/$seen": true } },
    }, "c1"],
  ]);
  assertSuccessfulJmapResponses(moved, "Move to Drafts");
  const update = draftUpdateSchema.safeParse(resultOf(moved, "Email/set"));
  if (!update.success || !update.data.updated || !(input.copyEmailId in update.data.updated)) throw new Error("Could not move the message to Drafts.");
}

/** Moves the sealed copy back to Drafts only after the server confirmed the cancel. */
export async function cancelHeldJmapSubmission(
  input: HeldSubmissionContext & {
    submissionId: string;
    /** Empty when no copy was found, so there is none to move. */
    copyEmailId: string;
    draftsMailboxId: string;
    onMoveError: (error: unknown) => void;
  },
): Promise<HeldSubmissionCancelResult> {
  const canceled = await input.request(SUBMISSION_CAPABILITIES, [
    ["EmailSubmission/set", { accountId: input.submissionAccountId, update: { [input.submissionId]: { undoStatus: "canceled" } } }, "c1"],
  ]);
  const result = cancelResultSchema.safeParse(resultOf(canceled, "EmailSubmission/set"));
  if (!result.success) throw findJmapResponseError(canceled, "Cancel send") ?? new Error("Could not cancel the send.");
  if (result.data.notUpdated?.[input.submissionId]?.type === "cannotUnsend") return "sent";
  if (!result.data.updated || !(input.submissionId in result.data.updated)) throw new Error("Could not cancel the send.");
  if (!input.copyEmailId) return "canceled";
  return moveCanceledJmapCopyToDrafts(input).then(
    () => "canceled" as const,
    (error: unknown) => {
      input.onMoveError(error);
      return "canceledInSent" as const;
    },
  );
}

const pendingSubmissionsSchema = z.object({
  list: z.array(z.object({
    id: z.string().min(1),
    sendAt: z.string().min(1),
    undoStatus: z.string(),
    envelope: z.object({ mailFrom: z.object({ parameters: z.record(z.string(), z.unknown()).nullish() }) }).nullish(),
  })).max(100),
});
const jmapAddressListSchema = z.array(z.object({ email: z.string().nullish(), name: z.string().nullish() })).nullish();
const scheduledCopiesSchema = z.object({
  list: z.array(z.object({
    id: z.string().min(1),
    subject: z.string().nullish(),
    to: jmapAddressListSchema,
    cc: jmapAddressListSchema,
    bcc: jmapAddressListSchema,
    keywords: z.record(z.string(), z.boolean()).nullish(),
  })).max(100),
});

/** Joins pending scheduled submissions to their sealed copies by the `$solace-scheduled-<ENVID>` keyword; undo-window holds carry none. */
export async function listScheduledJmapSends(input: HeldSubmissionContext): Promise<ScheduledMailSend[]> {
  const submissions = await input.request(SUBMISSION_CAPABILITIES, [
    ["EmailSubmission/query", { accountId: input.submissionAccountId, filter: { undoStatus: "pending" }, limit: 100 }, "q"],
    ["EmailSubmission/get", { accountId: input.submissionAccountId, "#ids": { resultOf: "q", name: "EmailSubmission/query", path: "/ids" }, properties: ["id", "sendAt", "undoStatus", "envelope"] }, "g"],
  ]);
  assertSuccessfulJmapResponses(submissions, "List scheduled mail");
  const pending = new Map<string, { id: string; sendAt: string }>();
  for (const submission of pendingSubmissionsSchema.parse(resultOf(submissions, "EmailSubmission/get")).list) {
    const token = submission.envelope?.mailFrom.parameters?.ENVID;
    if (submission.undoStatus === "pending" && typeof token === "string" && /^[a-f0-9]{32}$/.test(token)) {
      pending.set(scheduledSendKeyword(token), { id: submission.id, sendAt: submission.sendAt });
    }
  }
  if (!pending.size) return [];
  const copies = await input.request(MAIL_CAPABILITIES, [
    ["Email/query", { accountId: input.mailAccountId, filter: { operator: "OR", conditions: [...pending.keys()].map((hasKeyword) => ({ hasKeyword })) }, limit: 100 }, "q"],
    ["Email/get", { accountId: input.mailAccountId, "#ids": { resultOf: "q", name: "Email/query", path: "/ids" }, properties: ["id", "subject", "to", "cc", "bcc", "keywords"] }, "g"],
  ]);
  assertSuccessfulJmapResponses(copies, "List scheduled mail");
  const sends: ScheduledMailSend[] = [];
  for (const copy of scheduledCopiesSchema.parse(resultOf(copies, "Email/get")).list) {
    const keyword = Object.keys(copy.keywords ?? {}).find((key) => key.startsWith(SCHEDULED_SEND_KEYWORD_PREFIX) && pending.has(key));
    const submission = keyword ? pending.get(keyword) : undefined;
    if (!submission) continue;
    sends.push({
      submissionId: submission.id,
      emailId: copy.id,
      sendAt: submission.sendAt,
      subject: copy.subject ?? "",
      recipients: [...(copy.to ?? []), ...(copy.cc ?? []), ...(copy.bcc ?? [])]
        .map((address) => address.email ?? "")
        .filter(Boolean),
    });
  }
  return [...sends].sort((left, right) => Date.parse(left.sendAt) - Date.parse(right.sendAt));
}

type DraftSaveContext = {
  accountId: string;
  policy: MailServerPolicy | null;
  request: JmapRequest;
  /** Older copies the server still held after a save, by the draft that replaced them; the next save tries them again. */
  staleDrafts: Map<string, string[]>;
  onCleanupError: (error: unknown) => void;
};

/** Destroys copies a stored draft replaced and returns those the server may still hold. */
async function destroyReplacedDrafts(ids: string[], context: DraftSaveContext): Promise<string[]> {
  const envelope = await context.request(MAIL_CAPABILITIES, [buildEmailDestroyMethodCall(context.accountId, ids)]);
  const result = destroyResultSchema.safeParse(resultOf(envelope, "Email/set"));
  const { destroyed, notDestroyed } = result.success ? result.data : {};
  const left = ids.filter((id) => !destroyed?.includes(id) && notDestroyed?.[id]?.type !== "notFound");
  if (left.length) context.onCleanupError(findJmapResponseError(envelope, "Remove older draft") ?? new Error("The older draft was not removed."));
  return left;
}

/** The older copy goes in a second request, because a server that refuses the new one still runs the deletions beside it. */
export async function saveJmapDraft(
  draft: JmapDraft,
  context: DraftSaveContext,
): Promise<string> {
  const sizeError = validateOutgoingJmapMessage(
    {
      subject: draft.subject,
      textBody: "",
      pgpMimeCiphertext: draft.ciphertext,
    },
    context.policy,
  );
  if (sizeError) {
    throw new Error(sizeError);
  }

  const envelope = await context.request(
    MAIL_CAPABILITIES,
    buildDraftMethodCalls(draft).map(([method, params, id]) => [
      method,
      { ...params, accountId: context.accountId },
      id,
    ]),
  );
  const saved = draftSetResultSchema.safeParse(resultOf(envelope, "Email/set"));
  if (!saved.success) {
    throw (
      findJmapResponseError(envelope, "Save draft") ??
      new Error("Failed to save draft.")
    );
  }
  const savedId = saved.data.created.draft1.id;
  const { previousDraftId } = draft;
  if (previousDraftId) {
    const replaced = [previousDraftId, ...(context.staleDrafts.get(previousDraftId) ?? [])];
    const left = await destroyReplacedDrafts(replaced, context).catch((error: unknown) => {
      context.onCleanupError(error);
      return replaced;
    });
    context.staleDrafts.delete(previousDraftId);
    if (left.length) context.staleDrafts.set(savedId, left);
  }
  return savedId;
}

export type MailMailboxRestore = {
  id: string;
  mailboxIds: Record<string, boolean>;
};

export const EMPTY_MAILBOX_BATCH_SIZE = 100;

export function buildEmailDestroyMethodCall(
  accountId: string,
  messageIds: readonly string[],
  ifInState?: string,
): JmapEmailSetMethodCall {
  return ["Email/set", { accountId, ...(ifInState !== undefined && { ifInState }), destroy: [...messageIds] }, "c1"];
}

export function buildEmailMoveMethodCall(
  accountId: string,
  messageIds: readonly string[],
  targetMailboxId: string,
): JmapEmailSetMethodCall {
  const update = Object.fromEntries(
    messageIds.map((id) => [id, { mailboxIds: { [targetMailboxId]: true } }]),
  );
  return ["Email/set", { accountId, update }, "c1"];
}

/** Puts each message back into exactly the mailboxes it had before a move (undo). */
export function buildEmailRestoreMailboxesMethodCall(
  accountId: string,
  restores: readonly MailMailboxRestore[],
  ifInState: string,
): JmapEmailSetMethodCall {
  const update = Object.fromEntries(
    restores.map(({ id, mailboxIds }) => [
      id,
      { mailboxIds: { ...mailboxIds } },
    ]),
  );
  return ["Email/set", { accountId, ifInState, update }, "c1"];
}

/** Captures current mailbox membership so a later move can be undone; skips messages with none. */
export function collectMailboxRestores(
  messages: readonly { id: string; mailboxIds?: Record<string, boolean> }[],
): MailMailboxRestore[] {
  const seen = new Set<string>();
  const restores: MailMailboxRestore[] = [];
  for (const message of messages) {
    if (seen.has(message.id)) continue;
    const mailboxIds = Object.fromEntries(
      Object.entries(message.mailboxIds ?? {}).filter(([, member]) => member),
    );
    if (Object.keys(mailboxIds).length === 0) continue;
    seen.add(message.id);
    restores.push({ id: message.id, mailboxIds });
  }
  return restores;
}

/** Names the set of folders a message is in, so two memberships can be compared. */
export function mailFoldersKey(mailboxIds: Record<string, boolean> | null | undefined): string {
  return Object.entries(mailboxIds ?? {})
    .filter(([, member]) => member)
    .map(([mailboxId]) => mailboxId)
    .sort()
    .join("\n");
}

/** Tells how an Undo ended; mail that another move or delete reached first is left where it is. */
export function describeMailRestore(restored: number, total: number): string {
  if (restored === total) return total === 1 ? "Message restored" : `Restored ${total} messages`;
  if (restored > 0) return `Restored ${restored} of ${total} messages. The rest were moved or deleted since.`;
  return total === 1
    ? "This message was moved or deleted since, so there is nothing to undo."
    : "These messages were moved or deleted since, so there is nothing to undo.";
}

/** Tells how deleting mail for good ended; mail that had left the folder it was deleted from stays. */
export function describeMailDelete(deleted: number): string {
  if (deleted === 0) return "Nothing was deleted, because this mail was moved or deleted elsewhere.";
  return deleted === 1 ? "Message deleted." : `Deleted ${deleted} messages.`;
}

/** Applies a change to a mailbox's first page until it is drained; stops when a batch makes no progress so a refusing server cannot loop forever. */
export async function drainMailboxInBatches({
  listIds,
  apply,
  batchSize = EMPTY_MAILBOX_BATCH_SIZE,
}: {
  listIds: (limit: number) => Promise<string[]>;
  apply: (ids: string[]) => Promise<void>;
  batchSize?: number;
}): Promise<number> {
  let applied = 0;
  let previousBatchKey: string | null = null;

  while (true) {
    const ids = await listIds(batchSize);
    if (ids.length === 0) break;
    const batchKey = ids.join("\n");
    if (batchKey === previousBatchKey) break;
    previousBatchKey = batchKey;
    await apply(ids);
    applied += ids.length;
    if (ids.length < batchSize) break;
  }

  return applied;
}

/** First page of a mailbox's unread messages; marking them read drops them from the query, so the next page is again at 0. */
export function buildUnreadMailboxQueryMethodCall(
  accountId: string,
  mailboxId: string,
  limit: number,
): ["Email/query", Record<string, unknown>, string] {
  return [
    "Email/query",
    {
      accountId,
      filter: { inMailbox: mailboxId, notKeyword: "$seen" },
      position: 0,
      limit,
    },
    "q1",
  ];
}

export function buildEmailKeywordMethodCall(
  accountId: string,
  messageIds: readonly string[],
  keyword: string,
  enabled: boolean,
): JmapEmailSetMethodCall {
  const patch = { [`keywords/${keyword}`]: enabled ? true : null };
  const update = Object.fromEntries(messageIds.map((id) => [id, patch]));
  return ["Email/set", { accountId, update }, "c1"];
}
