import { base64UrlToBytes, bytesToBase64Url, mailSendRecordSchema, type MailSendRecord } from "@workspace/calendar-core";
import * as z from "@workspace/calendar-core/zod";
import type { ComposeDraft } from "@/components/mail/mail-compose-types";
import { decryptJsonPayload, encryptJsonPayload, parseEncryptedJsonPayload } from "@/lib/e2ee-crypto";
import { getActiveE2eeSession, type ActiveE2eeSession } from "@/lib/e2ee-session";
import { createIdbStore } from "@/lib/idb-store";

export const OUTGOING_DATABASE = "solace-mail-outgoing";
const { withStore } = createIdbStore(OUTGOING_DATABASE, 1, { messages: "id" }, "messages", "Could not open outgoing mail.");
const idSchema = z.string().regex(/^[a-f0-9]{32}$/);
const saved = z.object({
  sendAt: z.string().nullable(),
  attempt: mailSendRecordSchema.nullable(),
  edited: z.boolean(),
  draft: z.object({
    to: z.string(), cc: z.string(), bcc: z.string(), subject: z.string(),
    body: z.string(), htmlBody: z.string(), plainTextMode: z.boolean(),
    identityId: z.string().nullable(), draftId: z.string().nullable(),
    signatureChoice: z.string().nullish(),
    composeMode: z.enum(["new", "reply", "forward", "draft"]),
    replyContext: z.object({
      threadId: z.string().nullable(), inReplyTo: z.array(z.string()).optional(),
      references: z.array(z.string()).optional(), draftFrom: z.string().nullish(), answersMasked: z.boolean().optional(),
    }).nullable(),
    attachments: z.array(z.object({ name: z.string(), type: z.string(), data: z.string() })),
  }),
});

export type OutgoingCopy = { draft: ComposeDraft; sendAt: string | null; attempt: MailSendRecord | null; edited: boolean };

function aad(session: ActiveE2eeSession, id: string) {
  return `mail-outgoing:v1:${session.userId}:${idSchema.parse(id)}`;
}

export async function outgoingIds() {
  const keys = await withStore("readonly", (store) => store.getAllKeys());
  return (keys ?? []).filter((id): id is string => idSchema.safeParse(id).success);
}

export async function readOutgoing(session: ActiveE2eeSession, id: string): Promise<OutgoingCopy | null> {
  const row: unknown = await withStore("readonly", (store) => store.get(id));
  if (!row) return null;
  const payload = parseEncryptedJsonPayload(z.object({ sealed: z.string() }).parse(row).sealed);
  if (!payload) throw new Error("Unreadable outgoing message.");
  const copy = saved.parse(await decryptJsonPayload(session.accountKey, payload, aad(session, id)));
  const attachments = copy.draft.attachments.map(({ name, type, data }) => new File([base64UrlToBytes(data)], name, { type }));
  return { ...copy, draft: { ...copy.draft, attachments } };
}

export async function saveOutgoing(session: ActiveE2eeSession, id: string, copy: OutgoingCopy) {
  const attachments = await Promise.all(copy.draft.attachments.map(async (file) => ({
    name: file.name, type: file.type, data: bytesToBase64Url(new Uint8Array(await file.arrayBuffer())),
  })));
  // Strip the original message from replyContext. Only the threading headers and the composed quote belong here.
  const value = saved.parse({ ...copy, draft: { ...copy.draft, attachments } });
  const sealed = JSON.stringify(await encryptJsonPayload(session.accountKey, value, aad(session, id)));
  const written = await withStore("readwrite", (store) => {
    if (getActiveE2eeSession() !== session) throw new Error("Mail session changed.");
    return store.put({ id, sealed });
  });
  if (written !== id) throw new Error("Could not save outgoing mail.");
}

export async function removeOutgoing(id: string) {
  await withStore("readwrite", (store) => store.delete(id));
}

/** The browser releases the lock on tab close, so a second tab cannot recover a send that is still running. */
export function claimOutgoing(id: string): Promise<(() => void) | null> {
  return new Promise((resolve, reject) => {
    navigator.locks.request(`solace-mail-send:${id}`, { ifAvailable: true }, (lock) => {
      if (!lock) return resolve(null);
      return new Promise<void>((release) => resolve(release));
    }).catch(reject);
  });
}
