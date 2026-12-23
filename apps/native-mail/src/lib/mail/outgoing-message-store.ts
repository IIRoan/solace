import { File } from "expo-file-system";
import * as FileSystem from "expo-file-system/legacy";
import { randomUUID } from "expo-crypto";
import {
  decryptLocalFile,
  decryptSearchShard,
  discardMailSendAttempt,
  encryptLocalFile,
  encryptSearchShard,
  mailSendRecordSchema,
  readMailSendRecord,
  type SentJmapMessage,
} from "@workspace/calendar-core";
import * as z from "@workspace/calendar-core/zod";
import type { PendingComposeAttachment } from "./compose-attachments";
import {
  getOrCreateMailOfflineKey,
  isEncryptedSearchShard,
  MAIL_OUTGOING_DIRECTORY,
  mailOfflineStore,
  readMailOfflineKey,
} from "./mail-offline-store";
import { forgetOutgoingMessage } from "./outgoing-messages";

const storedMessageSchema = z.strictObject({
  sendScope: z.string(),
  mode: z.enum(["reply", "reply-all", "forward"]).nullable(),
  messageId: z.string().nullable(),
  fields: z.strictObject({
    to: z.string(),
    cc: z.string(),
    bcc: z.string(),
    subject: z.string(),
    body: z.string(),
    htmlBody: z.string(),
  }),
  identityId: z.string().nullable(),
  sendAt: z.string().nullable(),
  /** Its latest copy in Drafts, and whether that copy holds the final text. */
  draft: z.strictObject({ draftId: z.string().nullable(), saved: z.boolean() }),
  attachments: z.array(z.strictObject({ id: z.string(), name: z.string(), type: z.string(), size: z.number(), file: z.string() })),
  /** The submission that may have gone out; null while nothing was submitted. */
  attempt: mailSendRecordSchema.nullable(),
  /** Changed since that submission, so finding it does not mean this text was sent. */
  edited: z.boolean(),
});
type StoredMessage = z.infer<typeof storedMessageSchema>;

type OutgoingContent = Omit<StoredMessage, "attachments" | "attempt" | "edited"> & {
  attachments: PendingComposeAttachment[];
};

export type OutgoingCopy = OutgoingContent & Pick<StoredMessage, "attempt" | "edited"> & { attachmentsLost: boolean };

const NO_FIELDS = { to: "", cc: "", bcc: "", subject: "", body: "", htmlBody: "" };

/** What this launch sends is followed in memory; only earlier launches' messages are read back. */
const savedThisLaunch = new Set<string>();

function fileName(sendScope: string): string {
  const name = /^compose:([a-f0-9]{32})$/.exec(sendScope)?.[1];
  if (!name) throw new Error("This message has no send session to keep it under.");
  return name;
}

function messagePath(name: string): string {
  return `${MAIL_OUTGOING_DIRECTORY}${name}.json`;
}

function attachmentPath(file: string): string {
  return `${MAIL_OUTGOING_DIRECTORY}${file}.bin`;
}

function inStore<Result>(work: (userId: string) => Promise<Result>): Promise<Result | undefined> {
  const request = mailOfflineStore.capture();
  const userId = request.scope?.accountId;
  return userId ? mailOfflineStore.run(request.isCurrent, () => work(userId)) : Promise.resolve(undefined);
}

async function readMessage(userId: string, name: string): Promise<StoredMessage | null> {
  const key = await readMailOfflineKey();
  if (!key || !(await FileSystem.getInfoAsync(messagePath(name))).exists) return null;
  const shard: unknown = JSON.parse(await FileSystem.readAsStringAsync(messagePath(name)));
  if (!isEncryptedSearchShard(shard)) throw new Error("This message is unreadable.");
  const message = storedMessageSchema.parse(
    await decryptSearchShard<unknown>(key, shard, { additionalData: `mail-outgoing:v1:${userId}` }),
  );
  if (fileName(message.sendScope) !== name) throw new Error("This message is unreadable.");
  return message;
}

/** Moved into place once whole, so an app that ends halfway keeps the previous copy. */
async function writeMessage(userId: string, message: StoredMessage): Promise<void> {
  const path = messagePath(fileName(message.sendScope));
  const shard = await encryptSearchShard(await getOrCreateMailOfflineKey(), message, {
    additionalData: `mail-outgoing:v1:${userId}`,
  });
  await FileSystem.writeAsStringAsync(`${path}.tmp`, JSON.stringify(shard));
  await FileSystem.moveAsync({ from: `${path}.tmp`, to: path });
}

async function deleteFiles(isUnused: (name: string) => boolean): Promise<void> {
  if (!(await FileSystem.getInfoAsync(MAIL_OUTGOING_DIRECTORY)).exists) return;
  const names = await FileSystem.readDirectoryAsync(MAIL_OUTGOING_DIRECTORY);
  await Promise.all(
    names.filter(isUnused).map((name) => FileSystem.deleteAsync(`${MAIL_OUTGOING_DIRECTORY}${name}`, { idempotent: true })),
  );
}

function keepOnlyFiles(name: string, attachments: StoredMessage["attachments"]): Promise<void> {
  const kept = new Set([`${name}.json`, ...attachments.map(({ file }) => `${file}.bin`)]);
  return deleteFiles((entry) => entry.startsWith(name) && !kept.has(entry));
}

function isSameContent(stored: StoredMessage, next: OutgoingContent): boolean {
  const content = ({ fields, identityId, attachments }: Pick<OutgoingContent, "fields" | "identityId"> & { attachments: { id: string }[] }) =>
    JSON.stringify([fields.to, fields.cc, fields.bcc, fields.subject, fields.body, fields.htmlBody, identityId, attachments.map(({ id }) => id)]);
  return content(stored) === content(next);
}

/** Called when a message leaves compose, so its text and files outlive the app until the server took it. */
export async function saveOutgoingMessage(message: OutgoingContent): Promise<void> {
  const name = fileName(message.sendScope);
  savedThisLaunch.add(message.sendScope);
  await inStore(async (userId) => {
    const previous = await readMessage(userId, name).catch(() => null);
    const attempt = readMailSendRecord(message.sendScope);
    const key = await getOrCreateMailOfflineKey();
    await FileSystem.makeDirectoryAsync(MAIL_OUTGOING_DIRECTORY, { intermediates: true });
    const attachments: StoredMessage["attachments"] = [];
    for (const { bytes, ...attachment } of message.attachments) {
      const stored = previous?.attachments.find(({ id }) => id === attachment.id)?.file;
      const file = stored ?? `${name}-${randomUUID()}`;
      if (!stored) {
        await new File(attachmentPath(file)).write(await encryptLocalFile(key, bytes, `mail-outgoing-file:v1:${userId}:${file}`));
      }
      attachments.push({ ...attachment, file });
    }
    const edited = Boolean(attempt && previous && (previous.edited || !isSameContent(previous, message)));
    await writeMessage(userId, { ...message, attachments, attempt, edited });
    await keepOnlyFiles(name, attachments);
  });
}

async function changeOutgoingMessage(sendScope: string, change: (message: StoredMessage) => StoredMessage): Promise<void> {
  const name = fileName(sendScope);
  await inStore(async (userId) => {
    const message = await readMessage(userId, name);
    if (!message) return;
    const next = change(message);
    await writeMessage(userId, next);
    await keepOnlyFiles(name, next.attachments);
  });
}

export function noteOutgoingDraft(sendScope: string, draft: StoredMessage["draft"]): Promise<void> {
  return changeOutgoingMessage(sendScope, (message) => ({ ...message, draft }));
}

/** Records whether the message may be out, before it is submitted and again once the server refused it. */
export function noteOutgoingAttempt(sendScope: string): Promise<void> {
  return changeOutgoingMessage(sendScope, (message) => ({ ...message, attempt: readMailSendRecord(sendScope) }));
}

/** The server took it: only the draft it leaves behind still has to go, so its content does not stay. */
export function noteOutgoingAccepted(sendScope: string, acknowledged: SentJmapMessage): Promise<void> {
  return changeOutgoingMessage(sendScope, (message) => ({
    ...message,
    fields: NO_FIELDS,
    attachments: [],
    attempt: message.attempt && { ...message.attempt, acknowledged },
  }));
}

export async function removeOutgoingMessage(sendScope: string): Promise<void> {
  const name = fileName(sendScope);
  await inStore(() => deleteFiles((entry) => entry.startsWith(name)));
}

/** Lets go of a message that was dismissed or closed by hand, here and on disk. */
export function discardOutgoingMessage(sendScope: string): void {
  forgetOutgoingMessage(sendScope);
  discardMailSendAttempt(sendScope);
  removeOutgoingMessage(sendScope).catch(() => undefined);
}

async function readAttachments(userId: string, stored: StoredMessage["attachments"]): Promise<PendingComposeAttachment[]> {
  const key = await readMailOfflineKey();
  if (!key) return [];
  const read = await Promise.all(
    stored.map(async ({ file, ...attachment }) => {
      const open = async () => {
        const sealed = await new File(attachmentPath(file)).bytes();
        return { ...attachment, bytes: await decryptLocalFile(key, sealed, `mail-outgoing-file:v1:${userId}:${file}`) };
      };
      return open().catch(() => null);
    }),
  );
  return read.filter((attachment) => attachment !== null);
}

/** What earlier launches left behind; anything that does not open for this account is deleted. */
export async function loadOutgoingMessages(): Promise<OutgoingCopy[]> {
  const loaded = await inStore(async (userId) => {
    if (!(await FileSystem.getInfoAsync(MAIL_OUTGOING_DIRECTORY)).exists) return [];
    const names = (await FileSystem.readDirectoryAsync(MAIL_OUTGOING_DIRECTORY)).flatMap((entry) => /^([a-f0-9]{32})\.json$/.exec(entry)?.[1] ?? []);
    const messages = (await Promise.all(names.map((name) => readMessage(userId, name).catch(() => null)))).filter((message) => message !== null);
    const kept = new Set(messages.flatMap((message) => [`${fileName(message.sendScope)}.json`, ...message.attachments.map(({ file }) => `${file}.bin`)]));
    await deleteFiles((entry) => !kept.has(entry));
    const earlier = messages.filter(({ sendScope }) => !savedThisLaunch.has(sendScope));
    return Promise.all(
      earlier.map(async (message) => {
        const attachments = await readAttachments(userId, message.attachments);
        return { ...message, attachments, attachmentsLost: attachments.length < message.attachments.length };
      }),
    );
  });
  return loaded ?? [];
}
