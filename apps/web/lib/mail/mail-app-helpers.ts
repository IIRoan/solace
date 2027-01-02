import { sortMessagesByReceivedAt } from "./mail-list-merge";
import {
  describeSubmittedMail,
  guardMailKeywords,
  mergeConversationMessages,
  mergeMailMessage,
  mergeMailMessagePreservingKeywords,
  type MailKeywordGuard,
  sealOutgoingMessageBody,
  ATTACHMENT_SNIFF_BYTES,
  sniffAttachmentPreviewType,
  MAIL_KEY_CONTINUITY_ENABLED,
  type JmapAttachmentInput,
  type MailSealer,
  type MailAttachmentPreviewKind,
  type MailServerPolicy,
  type OutgoingMessageBody,
  type OutgoingMailContent,
  type OutgoingMimeAttachment,
} from "@workspace/calendar-core";
import type { ParsedMailAttachment } from "@workspace/calendar-core/mail-mime-parser";
import type { StoredMailVault } from "@workspace/calendar-core/mail-key-rotation";
import { assertMailVerificationContext, captureMailVerificationContext } from "./mail-sender-verification";
import { mailDemoApiService } from "@/lib/mail/api-service";
import { StalwartJmapClient } from "@/lib/mail/jmap-client";
import type { MailChanges } from "@/lib/mail/mail-sync";
import type { MailMailboxMessagesCache } from "@/lib/mail/mail-query-keys";
import { mailCryptoWorkerClient } from "@/lib/mail/worker-client";
import type {
  JmapEmailMessage,
  JmapIdentity,
  JmapMailbox,
  JmapSession,
  MailAttachment,
  MailDecryptResult,
  MailSignatureVerificationState,
  UserKeyVault,
} from "@/lib/mail/types";

export type ActiveMailboxState = MailMailboxMessagesCache & {
  client: StalwartJmapClient;
  session: JmapSession;
  mailboxes: JmapMailbox[];
  identities: JmapIdentity[];
  pickerIdentities: JmapIdentity[];
  unlockedVault: UserKeyVault;
  /** The stored ciphertext the vault was opened from, which a vault write must replace. */
  storedVault: StoredMailVault;
  accountEncryptedAtRest: boolean;
  email: string;
  selectedMailboxId: string | null;
  mailServerPolicy: MailServerPolicy;
};

export type MailAttachmentPreviewState = {
  name: string;
  type: string;
} & (
    | {
      kind: "image" | "pdf";
      url: string;
    }
    | {
      kind: "text";
      text: string;
    }
  );

export type MailAttachmentHoverPreview = (
  | {
    kind: "image" | "pdf";
    url: string;
  }
  | {
    kind: "text";
    text: string;
  }
) & {
  type: string;
};

export type MailReplyContext = {
  threadId?: string | null;
  inReplyTo?: string[];
  references?: string[];
};

export function resolveSignatureVerificationState(
  decrypted: Partial<
    Pick<
      MailDecryptResult,
      "hasVerifiedSignature" | "signatureVerificationState"
    >
  >,
): MailSignatureVerificationState {
  if (decrypted.signatureVerificationState) {
    return decrypted.signatureVerificationState;
  }

  return decrypted.hasVerifiedSignature ? "verified" : "not_signed";
}

export { getPrimaryMailboxId } from "@workspace/calendar-core";

export function messageBelongsToMailbox(
  message: JmapEmailMessage,
  mailboxId: string | null | undefined,
): boolean {
  return Boolean(mailboxId && message.mailboxIds?.[mailboxId]);
}

function getAttachmentSize(content: MailAttachment["content"]): number | null {
  if (content == null) return null;
  if (typeof content === "string") {
    return new TextEncoder().encode(content).byteLength;
  }
  if (content instanceof ArrayBuffer) {
    return content.byteLength;
  }
  if (ArrayBuffer.isView(content)) {
    return content.byteLength;
  }
  return null;
}

function toAttachmentBlobPart(content: MailAttachment["content"]): BlobPart {
  if (typeof content === "string" || content instanceof ArrayBuffer) {
    return content;
  }
  if (ArrayBuffer.isView(content)) {
    const copy = new Uint8Array(content.byteLength);
    copy.set(
      new Uint8Array(content.buffer, content.byteOffset, content.byteLength),
    );
    return copy.buffer;
  }
  throw new Error("Attachment content is unavailable.");
}

function toParsedMailAttachment(
  attachment: ParsedMailAttachment,
): MailAttachment {
  return {
    name: attachment.filename ?? "Attachment",
    type: attachment.mimeType || "application/octet-stream",
    size: getAttachmentSize(attachment.content),
    content: attachment.content,
    shownInline: attachment.shownInline,
    unlisted: attachment.unlisted,
  };
}

/** Every part the parser kept; the reader leaves the unlisted ones, such as an invitation, out of its files. */
export function listedDecryptedAttachments(
  attachments: ParsedMailAttachment[] = [],
): MailAttachment[] {
  return attachments.map(toParsedMailAttachment);
}

/** A mail's files with its calendars readable; one that is only a body part belongs to the message, like a decrypted one. */
export function withCalendarContents(
  files: readonly MailAttachment[],
  calendars: readonly { blobId: string; name?: string; type?: string }[],
  contents: Record<string, string | undefined>,
): MailAttachment[] {
  const listed = files.map((file) => {
    const content = file.blobId ? contents[file.blobId] : undefined;
    return content === undefined ? file : { ...file, name: file.name ?? "invite.ics", content };
  });
  const parts = calendars.filter(({ blobId }) => !files.some((file) => file.blobId === blobId));
  return [
    ...listed,
    ...parts.map(({ blobId, name, type }) => ({
      blobId,
      name: name ?? "invite.ics",
      type: type ?? "text/calendar",
      content: contents[blobId],
      ...(name ? {} : { unlisted: true }),
    })),
  ];
}

type AttachmentMailbox = {
  session: JmapSession;
  client: Pick<StalwartJmapClient, "downloadBlob">;
};

export function createAttachmentBlobLoader() {
  const downloads = new WeakMap<MailAttachment, {
    session: JmapSession;
    pending: ReturnType<typeof resolveAttachmentBlob>;
  }>();
  let controller = new AbortController();
  const load = (attachment: MailAttachment, activeMailbox: AttachmentMailbox | null) => {
    if (!activeMailbox || !attachment.blobId) return resolveAttachmentBlob({ attachment, activeMailbox });
    const cached = downloads.get(attachment);
    if (cached?.session === activeMailbox.session) return cached.pending;
    const pending = resolveAttachmentBlob({ attachment, activeMailbox, signal: controller.signal }).catch((error: unknown) => {
      if (downloads.get(attachment)?.pending === pending) downloads.delete(attachment);
      throw error;
    });
    downloads.set(attachment, { session: activeMailbox.session, pending });
    return pending;
  };
  load.cancel = () => {
    controller.abort();
    controller = new AbortController();
  };
  return load;
}

/** Files are handed to the page without the type their sender declared. */
const UNTYPED_FILE = "application/octet-stream";

async function resolveAttachmentBlob(input: {
  attachment: MailAttachment;
  activeMailbox: AttachmentMailbox | null;
  signal?: AbortSignal;
}): Promise<{ blob: Blob; filename: string }> {
  const filename = input.attachment.name?.trim() || "attachment";
  const contentType = input.attachment.type ?? UNTYPED_FILE;

  if (input.attachment.blobId) {
    if (!input.activeMailbox) {
      throw new Error("Mailbox connection is not ready.");
    }
    const blob = await input.activeMailbox.client.downloadBlob(
      input.activeMailbox.session,
      input.attachment.blobId,
      filename,
      contentType,
      input.signal,
    );
    return { blob: blob.slice(0, blob.size, UNTYPED_FILE), filename };
  }

  if (input.attachment.content != null) {
    return {
      blob: new Blob([toAttachmentBlobPart(input.attachment.content)], {
        type: UNTYPED_FILE,
      }),
      filename,
    };
  }

  throw new Error("Attachment content is unavailable.");
}

export function createOptimisticReplyMessage(input: {
  fromEmail: string;
  to: string[];
  subject: string;
  textBody: string;
  sentMailboxId?: string | null;
  threadId?: string | null;
  inReplyTo?: string[];
  references?: string[];
  attachments?: JmapAttachmentInput[];
}): JmapEmailMessage {
  const optimisticId = `sent-local-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;

  return {
    id: optimisticId,
    threadId: input.threadId ?? undefined,
    inReplyTo: input.inReplyTo,
    references: input.references,
    mailboxIds: input.sentMailboxId
      ? { [input.sentMailboxId]: true }
      : undefined,
    from: [{ email: input.fromEmail }],
    to: input.to.map((email) => ({ email })),
    subject: input.subject,
    receivedAt: new Date().toISOString(),
    keywords: { $seen: true },
    textBody: [{ partId: "text" }],
    bodyValues: {
      text: {
        value: input.textBody,
      },
    },
    attachments: input.attachments?.map((attachment) => ({
      blobId: attachment.blobId,
      name: attachment.name,
      type: attachment.type,
      size: attachment.size,
    })),
  };
}

/** A picture or PDF under the type its own bytes show; throws for a file that is neither. */
export async function buildAttachmentPreviewBlob(
  kind: Exclude<MailAttachmentPreviewKind, "text">,
  blob: Blob,
): Promise<Blob> {
  const type = sniffAttachmentPreviewType(kind, new Uint8Array(await blob.slice(0, ATTACHMENT_SNIFF_BYTES).arrayBuffer()));
  if (!type) throw new Error("The attachment is not a picture or PDF.");
  return blob.slice(0, blob.size, type);
}

export async function buildTextAttachmentPreview(
  blob: Blob,
  type: string,
): Promise<MailAttachmentHoverPreview> {
  const text = (await blob.text()).slice(0, 5000);
  return {
    kind: "text",
    text,
    type,
  };
}

/** Seals mail with the vault unlocked on this device. */
export function createMailSealer(
  mailbox: Pick<ActiveMailboxState, "client" | "session" | "unlockedVault">,
): MailSealer {
  const context = captureMailVerificationContext();
  if (context.fingerprint.toUpperCase() !== mailbox.unlockedVault.publicKeyFingerprint.toUpperCase()) {
    throw new Error("Mail encryption session changed.");
  }
  const sealer: MailSealer = {
    selfPublicKeyArmored: context.publicKeyArmored,
    isCurrent: () => mailCryptoWorkerClient.isVerificationContextCurrent(context),
    encrypt: async (input) => {
      assertMailVerificationContext(context);
      const result = await mailCryptoWorkerClient.encryptForRecipients(input);
      assertMailVerificationContext(context);
      return result;
    },
    sign: async (input) => {
      assertMailVerificationContext(context);
      const result = await mailCryptoWorkerClient.signDetached(input);
      assertMailVerificationContext(context);
      return result;
    },
    upload: async (armoredMessage) => {
      assertMailVerificationContext(context);
      const result = await mailbox.client.uploadTextBlob(mailbox.session, armoredMessage, "text/plain");
      assertMailVerificationContext(context);
      return result;
    },
  };
  return sealer;
}

type OutgoingContent = {
  activeMailbox: ActiveMailboxState;
  plaintext: string;
  html?: string;
  mimeAttachments?: OutgoingMimeAttachment[];
};

/** Looks an earlier submission up without sealing or uploading anything again. */
export function describeSubmittedMessage(input: OutgoingContent, encrypted: boolean) {
  return describeSubmittedMail(
    { text: input.plaintext, html: input.html, attachments: input.mimeAttachments },
    encrypted,
    createMailSealer(input.activeMailbox).isCurrent,
  );
}

export function resolveOutgoingMessageBody(input: OutgoingContent & {
  recipients: string[];
  internalDomain: string;
  /** What the self-sealed Sent copy stores when it differs from the submitted message. */
  sentCopyContent?: OutgoingMailContent;
  sign?: boolean;
  onRecipientsReady?: () => Promise<void>;
}): Promise<OutgoingMessageBody> {
  const verificationContext = captureMailVerificationContext();
  return sealOutgoingMessageBody({
    sign: input.sign,
    onRecipientsReady: input.onRecipientsReady,
    recipients: input.recipients,
    senderEmail: input.activeMailbox.email,
    internalDomain: input.internalDomain,
    content: {
      text: input.plaintext,
      html: input.html,
      attachments: input.mimeAttachments,
    },
    sentCopyContent: input.sentCopyContent,
    sealer: createMailSealer(input.activeMailbox),
    getRecipientPublicKey: async (email) => {
      if (!MAIL_KEY_CONTINUITY_ENABLED) return (await mailDemoApiService.getRecipientKey(email)).publicKeyArmored;
      const { resolveTrustedMailRecipient } = await import("./mail-trust");
      return resolveTrustedMailRecipient(email, verificationContext);
    },
    hasSavedRecipientKey: async (recipients) => {
      const { hasSavedMailKey } = await import("./mail-trust");
      return hasSavedMailKey(recipients, verificationContext);
    },
  });
}

export function mergeMailboxes(
  currentMailboxes: JmapMailbox[],
  sync: MailChanges["mailbox"],
): JmapMailbox[] {
  if (sync.records.length === 0 && sync.destroyed.length === 0) {
    return currentMailboxes;
  }

  const destroyedIds = new Set(sync.destroyed);
  const byId = new Map<string, JmapMailbox>();

  for (const mailbox of currentMailboxes) {
    if (!destroyedIds.has(mailbox.id)) {
      byId.set(mailbox.id, mailbox);
    }
  }

  for (const mailbox of sync.records) {
    byId.set(mailbox.id, mailbox);
  }

  return Array.from(byId.values()).sort((left, right) => {
    const leftOrder = left.sortOrder ?? Number.MAX_SAFE_INTEGER;
    const rightOrder = right.sortOrder ?? Number.MAX_SAFE_INTEGER;
    return leftOrder - rightOrder;
  });
}

export function mergeMessagesForMailbox(
  currentMessages: JmapEmailMessage[],
  mailboxId: string,
  sync: MailChanges["email"],
  keywordGuard?: MailKeywordGuard,
): JmapEmailMessage[] {
  if (sync.records.length === 0 && sync.destroyed.length === 0) {
    return currentMessages;
  }

  const destroyedIds = new Set(sync.destroyed);
  const nextMessages = new Map<string, JmapEmailMessage>();

  for (const message of currentMessages) {
    if (!destroyedIds.has(message.id)) {
      nextMessages.set(message.id, message);
    }
  }

  for (const message of sync.records) {
    if (message.mailboxIds?.[mailboxId]) {
      const existing = nextMessages.get(message.id);
      const guarded = keywordGuard
        ? guardMailKeywords(message, existing, keywordGuard)
        : message;
      nextMessages.set(
        message.id,
        existing ? mergeMailMessage(existing, guarded) : guarded,
      );
    } else {
      nextMessages.delete(message.id);
    }
  }

  return sortMessagesByReceivedAt([...nextMessages.values()]);
}

export function mergeConversationSourceMessages(...messageSets: JmapEmailMessage[][]) {
  // The first copy holds optimistic read and flag changes.
  return mergeConversationMessages(messageSets, mergeMailMessagePreservingKeywords);
}

export function withMessageKeywords(
  message: JmapEmailMessage,
  update: (keywords: Record<string, boolean>) => Record<string, boolean>,
): JmapEmailMessage {
  return {
    ...message,
    keywords: update({ ...(message.keywords ?? {}) }),
  };
}

export function patchMessagesKeywords(
  messages: JmapEmailMessage[],
  messageId: string,
  update: (keywords: Record<string, boolean>) => Record<string, boolean>,
): JmapEmailMessage[] {
  return messages.map((entry) =>
    entry.id === messageId ? withMessageKeywords(entry, update) : entry,
  );
}

export function messagesLikelyMatch(
  left: JmapEmailMessage,
  right: JmapEmailMessage,
): boolean {
  const leftFrom = left.from?.[0]?.email ?? "";
  const rightFrom = right.from?.[0]?.email ?? "";
  const leftTo = (left.to ?? []).map((entry) => entry.email).join(",");
  const rightTo = (right.to ?? []).map((entry) => entry.email).join(",");

  // Must share sender, recipients, and subject
  if (
    leftFrom !== rightFrom ||
    leftTo !== rightTo ||
    (left.subject ?? "") !== (right.subject ?? "")
  ) {
    return false;
  }

  // If both have a threadId they must be in the same thread
  if (left.threadId && right.threadId && left.threadId !== right.threadId) {
    return false;
  }

  // Messages must be within 5 minutes of each other (handles clock drift between the optimistic Date.now() timestamp and server receipt time)
  if (left.receivedAt && right.receivedAt) {
    const diff = Math.abs(
      new Date(left.receivedAt).getTime() -
      new Date(right.receivedAt).getTime(),
    );
    if (diff > 5 * 60 * 1000) return false;
  }

  // Compare a normalised prefix of the text body (if both have one).
  // Normalise CRLF→LF because the server follows RFC 2822 CRLF but the optimistic message is built from a JS template literal using \n.
  const leftText = (left.bodyValues?.text?.value ?? "")
    .replace(/\r\n/g, "\n")
    .slice(0, 200)
    .trim();
  const rightText = (right.bodyValues?.text?.value ?? "")
    .replace(/\r\n/g, "\n")
    .slice(0, 200)
    .trim();
  if (leftText && rightText && leftText !== rightText) return false;

  return true;
}
