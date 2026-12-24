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
  type MailSendRecord,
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
  replyContext: z.strictObject({ threadId: z.string().nullable(), inReplyTo: z.array(z.string()).optional(), references: z.array(z.string()).optional() }).nullable(),
  answersMasked: z.boolean(),
  sendAt: z.string().nullable(),
  /** Its latest copy in Drafts, and whether that copy holds the final text. */
  draft: z.strictObject({ draftId: z.string().nullable(), saved: z.boolean() }),
  attachments: z.array(z.strictObject({ id: z.string(), name: z.string(), type: z.string(), size: z.number(), file: z.string() })),
  /** The submission that may have gone out; null while nothing was submitted. */
  attempt: mailSendRecordSchema.nullable(),
  /** Changed since that submission, so finding it does not mean this text was sent. */
  edited: z.boolean(),
  /** It may be out under a submission this device could not write down, so there is nothing to ask the server for. */
  mayBeOut: z.boolean(),
  /** A newer text did not fit on this device, so `fields` are older than what compose showed; a saved draft holds the newest. */
  outdated: z.boolean(),
  /** The server has another version of this one, which goes out at that time when it still waits. */
  earlierVersion: z.strictObject({ scheduledFor: z.string().nullable() }).nullable(),
});
export type StoredMessage = z.infer<typeof storedMessageSchema>;

type OutgoingContent = Pick<StoredMessage, "sendScope" | "mode" | "messageId" | "fields" | "identityId" | "replyContext" | "answersMasked" | "sendAt" | "draft"> & {
  attachments: PendingComposeAttachment[];
};

export type OutgoingCopy = Omit<StoredMessage, "attachments"> & { attachments: PendingComposeAttachment[]; attachmentsLost: boolean };

const NO_FIELDS = { to: "", cc: "", bcc: "", subject: "", body: "", htmlBody: "" };

/** What this launch sends is followed in memory; only earlier launches' messages are read back. */
const savedThisLaunch = new Set<string>();

/** The submission each stored message names, known here even while the message itself cannot be read. */
const recordedSubmissions = new Map<string, string | undefined>();

/** Files compose could not show again; only what the user removed is deleted, so these stay. */
const unrestoredFiles = new Map<string, Set<string>>();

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

/** An empty file beside a message, which a full disk still takes when the message itself no longer fits. */
function writeMarker(name: string, marker: "unrecorded" | "reported" | `outdated.${string}`): Promise<void> {
  return FileSystem.writeAsStringAsync(`${MAIL_OUTGOING_DIRECTORY}${name}.${marker}`, "");
}

/** The draft to open again. One that is newer than the stored text stays that one without the last edit, under the id of the copy that replaced it. */
function draftToOpen(draft: StoredMessage["draft"], previous: StoredMessage | null): StoredMessage["draft"] {
  if (!previous?.outdated || draft.saved) return draft;
  return { draftId: draft.draftId ?? previous.draft.draftId, saved: previous.draft.saved };
}

/** The stored text is older than what compose showed; the marker names the draft that has the newest, or at least a newer one. */
async function markOutdated(name: string, draft: StoredMessage["draft"], previous: StoredMessage | null): Promise<void> {
  const { draftId, saved } = draftToOpen(draft, previous);
  await deleteFiles((entry) => entry.startsWith(`${name}.outdated.`));
  await writeMarker(name, `outdated.${saved && draftId ? draftId : ""}`);
}

function inStore<Result>(work: (userId: string) => Promise<Result>): Promise<Result | undefined> {
  const request = mailOfflineStore.capture();
  const userId = request.scope?.accountId;
  return userId ? mailOfflineStore.run(request.isCurrent, () => work(userId)) : Promise.resolve(undefined);
}

/** Read, but damaged; any other failure can pass, so only this one costs the file. */
class UnreadableMessageError extends Error {}

/** Null for a message of another account, which nobody here can open or has to hear about. */
async function openMessage(key: CryptoKey, userId: string, name: string, sealed: string): Promise<StoredMessage | null> {
  const shard: unknown = JSON.parse(sealed);
  if (!isEncryptedSearchShard(shard)) throw new Error("This message is not sealed.");
  if ("owner" in shard && shard.owner !== userId) return null;
  const message = storedMessageSchema.parse(
    await decryptSearchShard<unknown>(key, shard, { additionalData: `mail-outgoing:v1:${userId}` }),
  );
  if (fileName(message.sendScope) !== name) throw new Error("This message belongs to another file.");
  return message;
}

async function readMessage(userId: string, name: string): Promise<StoredMessage | null> {
  const key = await readMailOfflineKey();
  if (!key || !(await FileSystem.getInfoAsync(messagePath(name))).exists) return null;
  const sealed = await FileSystem.readAsStringAsync(messagePath(name));
  const message = await openMessage(key, userId, name, sealed).catch(() => {
    throw new UnreadableMessageError("This message is unreadable.");
  });
  if (!message) return null;
  recordedSubmissions.set(name, message.attempt?.submissionToken);
  const entries = await FileSystem.readDirectoryAsync(MAIL_OUTGOING_DIRECTORY);
  const outdated = `${name}.outdated.`;
  const draftId = entries.find((entry) => entry.startsWith(outdated))?.slice(outdated.length);
  const noted = draftId === undefined ? message : {
    ...message,
    outdated: true,
    edited: message.edited || message.attempt !== null,
    draft: draftId ? { draftId, saved: true } : { ...message.draft, saved: false },
  };
  return entries.includes(`${name}.unrecorded`) ? { ...noted, attempt: null, mayBeOut: true } : noted;
}

/** Moved into place once whole, so an app that ends halfway keeps the previous copy. */
async function writeMessage(userId: string, message: StoredMessage): Promise<void> {
  const name = fileName(message.sendScope);
  const path = messagePath(name);
  const shard = await encryptSearchShard(await getOrCreateMailOfflineKey(), message, {
    additionalData: `mail-outgoing:v1:${userId}`,
  });
  await FileSystem.writeAsStringAsync(`${path}.tmp`, JSON.stringify({ ...shard, owner: userId }));
  await FileSystem.moveAsync({ from: `${path}.tmp`, to: path });
  recordedSubmissions.set(name, message.attempt?.submissionToken);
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

function isUnrestored(sendScope: string, attachmentId: string): boolean {
  return unrestoredFiles.get(sendScope)?.has(attachmentId) ?? false;
}

type ComparedContent = Pick<StoredMessage, "fields" | "identityId" | "sendAt"> & { attachments: { id: string }[] };

function isSameContent(stored: StoredMessage, next: ComparedContent): boolean {
  const content = ({ fields, identityId, sendAt, attachments }: ComparedContent) =>
    JSON.stringify([fields.to, fields.cc, fields.bcc, fields.subject, fields.body, fields.htmlBody, identityId, sendAt, attachments.map(({ id }) => id)]);
  return content({ ...stored, attachments: stored.attachments.filter(({ id }) => !isUnrestored(stored.sendScope, id)) }) === content(next);
}

/** Writes a message, then the files it has no copy of yet; false when one of those could not be written, which a restart reports as lost. */
async function writeWithAttachments(
  userId: string,
  message: Omit<StoredMessage, "attachments">,
  pending: PendingComposeAttachment[],
  previous: StoredMessage | null,
): Promise<boolean> {
  const name = fileName(message.sendScope);
  await FileSystem.makeDirectoryAsync(MAIL_OUTGOING_DIRECTORY, { intermediates: true });
  const onDisk = new Set(await FileSystem.readDirectoryAsync(MAIL_OUTGOING_DIRECTORY));
  const kept = previous?.attachments.filter(({ file }) => onDisk.has(`${file}.bin`)) ?? [];
  const stored = new Map(kept.map(({ id, file }) => [id, file]));
  const files = pending.map(({ bytes: _bytes, ...attachment }) => ({ ...attachment, file: stored.get(attachment.id) ?? `${name}-${randomUUID()}` }));
  const attachments = [...kept.filter(({ id }) => isUnrestored(message.sendScope, id)), ...files];
  // First, so a file that was taken out of the message never comes back when the rest cannot be written.
  await deleteFiles((entry) => entry.startsWith(`${name}-`) && !attachments.some(({ file }) => entry === `${file}.bin`));
  await writeMessage(userId, { ...message, attachments }).catch(async (error: unknown) => {
    if (!previous || !isSameContent(previous, { ...message, attachments: pending })) await markOutdated(name, message.draft, previous);
    throw error;
  });
  await keepOnlyFiles(name, attachments);
  const key = await getOrCreateMailOfflineKey();
  const written = await Promise.all(
    pending.map(async ({ id, bytes }, index) => {
      const file = files[index]?.file;
      if (!file || stored.has(id)) return true;
      const write = async () => {
        const sealed = await encryptLocalFile(key, bytes, `mail-outgoing-file:v1:${userId}:${file}`);
        const target = new File(attachmentPath(file));
        await target.write(sealed);
        // Android says nothing when a full disk cuts the file short.
        if (target.size !== sealed.byteLength) throw new Error("This file was not written whole.");
      };
      return write().then(
        () => true,
        () => FileSystem.deleteAsync(attachmentPath(file), { idempotent: true }).then(() => false),
      );
    }),
  );
  return written.every(Boolean);
}

/** Called when a message leaves compose, so its text and files outlive the app until the server took it; false when only its text will. */
export async function saveOutgoingMessage({ attachments, ...message }: OutgoingContent): Promise<boolean> {
  const name = fileName(message.sendScope);
  savedThisLaunch.add(message.sendScope);
  // What compose shows now is the message, so a file it could not show again is no longer part of it.
  unrestoredFiles.delete(message.sendScope);
  const complete = await inStore(async (userId) => {
    const previous = await readMessage(userId, name).catch(() => null);
    const attempt = readMailSendRecord(message.sendScope);
    // Without its previous copy nobody can tell whether the version that may be out is this one.
    const edited = attempt !== null && (!previous || previous.edited || !isSameContent(previous, { ...message, attachments }));
    const mayBeOut = attempt === null && (previous?.mayBeOut ?? false);
    return writeWithAttachments(userId, { ...message, attempt, edited, mayBeOut, outdated: false, earlierVersion: null }, attachments, previous);
  });
  return complete ?? false;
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

export async function noteOutgoingDraft(sendScope: string, draft: StoredMessage["draft"]): Promise<void> {
  const name = fileName(sendScope);
  await changeOutgoingMessage(sendScope, (message) => ({ ...message, draft: draftToOpen(draft, message) })).catch(() =>
    inStore(async (userId) => {
      const message = await readMessage(userId, name);
      if (message?.outdated) await markOutdated(name, draft, message);
    }),
  );
}

/** Compose has it open again, so what would be offered after the app ends is what it holds now, not what failed to send; false when a file did not fit. */
export async function noteOutgoingEdit(sendScope: string, { attachments, ...content }: Pick<OutgoingContent, "fields" | "identityId" | "draft" | "attachments">): Promise<boolean> {
  const name = fileName(sendScope);
  const complete = await inStore(async (userId) => {
    const previous = await readMessage(userId, name);
    if (!previous) return true;
    const edited = previous.edited || (previous.attempt !== null && !isSameContent(previous, { ...content, sendAt: previous.sendAt, attachments }));
    return writeWithAttachments(userId, { ...previous, ...content, edited, outdated: false }, attachments, previous);
  });
  return complete ?? true;
}

/** Records whether the message may be out, before it is submitted and again once that failed. */
export async function noteOutgoingAttempt(sendScope: string, earlierVersion: StoredMessage["earlierVersion"] = null): Promise<void> {
  const name = fileName(sendScope);
  const attempt = readMailSendRecord(sendScope);
  const change = (message: StoredMessage): StoredMessage => {
    // A new submission is of the text compose showed last.
    const submittedAgain = attempt !== null && attempt.requestedAt !== message.attempt?.requestedAt;
    return { ...message, attempt, edited: message.edited && !submittedAgain, mayBeOut: false, earlierVersion };
  };
  await changeOutgoingMessage(sendScope, change).catch(async (error: unknown) => {
    if (!attempt) throw error;
    // A message that already names this submission can be looked up, which the marker would prevent.
    if (recordedSubmissions.get(name) !== attempt.submissionToken) await inStore(() => writeMarker(name, "unrecorded"));
  });
}

/** The server took it for nobody, so no version of it is out. */
export function noteOutgoingRefused(sendScope: string): Promise<void> {
  return changeOutgoingMessage(sendScope, (message) => ({ ...message, attempt: null, edited: false, mayBeOut: false, earlierVersion: null }));
}

/** The server took it: only the draft it leaves behind still has to go, so its content does not stay. */
export function noteOutgoingAccepted(sendScope: string, submitted: MailSendRecord, acknowledged: SentJmapMessage): Promise<void> {
  return changeOutgoingMessage(sendScope, (message) => ({
    ...message,
    fields: NO_FIELDS,
    attachments: [],
    attempt: { ...submitted, acknowledged },
    edited: false,
    mayBeOut: false,
    outdated: false,
  }));
}

export async function removeOutgoingMessage(sendScope: string): Promise<void> {
  const name = fileName(sendScope);
  unrestoredFiles.delete(sendScope);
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

/** Reads the files of one message that earlier launches left. */
export async function openOutgoingMessage(message: StoredMessage): Promise<OutgoingCopy> {
  const attachments = (await inStore((userId) => readAttachments(userId, message.attachments)).catch(() => [])) ?? [];
  const lost = message.attachments.filter(({ id }) => !attachments.some((read) => read.id === id));
  if (lost.length > 0) unrestoredFiles.set(message.sendScope, new Set(lost.map(({ id }) => id)));
  return { ...message, attachments, attachmentsLost: lost.length > 0 };
}

export type LeftMessages = {
  messages: StoredMessage[];
  /** Messages that could not be read just now and were not reported yet; null when nothing could be read at all. */
  unread: string[] | null;
  /** One was damaged, so it is gone without its outcome being known. */
  damaged: boolean;
};

/** What earlier launches left behind, without the files; what does not open for this account is deleted. */
export async function readOutgoingMessages(): Promise<LeftMessages> {
  const read = await inStore(async (userId) => {
    if (!(await FileSystem.getInfoAsync(MAIL_OUTGOING_DIRECTORY)).exists) return { messages: [], unread: [], damaged: false };
    const entries = new Set(await FileSystem.readDirectoryAsync(MAIL_OUTGOING_DIRECTORY));
    const names = new Set([...entries].flatMap((entry) => /^([a-f0-9]{32})\.json(?:\.tmp)?$/.exec(entry)?.[1] ?? []));
    const untouched = [...names].filter((name) => savedThisLaunch.has(`compose:${name}`));
    const unread: string[] = [];
    let damaged = false;
    const readOrKeep = async (name: string) => {
      const path = messagePath(name);
      // iOS removes the old copy before it moves the new one in, so an app that ended in between left only the new one.
      const wasMoved = entries.has(`${name}.json`);
      const open = async () => {
        if (!wasMoved) await FileSystem.moveAsync({ from: `${path}.tmp`, to: path });
        return readMessage(userId, name);
      };
      return open().catch((error: unknown) => {
        if (!(error instanceof UnreadableMessageError)) unread.push(name);
        // A first copy that was cut short belongs to a message that never left compose.
        else if (wasMoved) damaged = true;
        return null;
      });
    };
    const messages = (await Promise.all([...names].filter((name) => !untouched.includes(name)).map(readOrKeep))).filter((message) => message !== null);
    await deleteFiles((entry) => {
      const message = messages.find(({ sendScope }) => entry.startsWith(fileName(sendScope)));
      if (!message) return ![...untouched, ...unread].some((name) => entry.startsWith(name));
      return !/\.(json|unrecorded|outdated\..*)$/.test(entry) && !message.attachments.some(({ file }) => entry === `${file}.bin`);
    });
    return { messages, unread: unread.filter((name) => !entries.has(`${name}.reported`)), damaged };
  });
  return read ?? { messages: [], unread: null, damaged: false };
}

/** The user knows about these by now, so they hold back no draft in a later launch either. */
export async function markUnreadReported(names: string[]): Promise<void> {
  await inStore(() => Promise.all(names.map((name) => writeMarker(name, "reported"))));
}
