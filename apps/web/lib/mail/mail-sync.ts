import { collectMailChanges } from "@workspace/calendar-client/jmap-mail-client";
import type { StalwartJmapClient } from "@/lib/mail/jmap-client";
import type { JmapEmailMessage, JmapMailbox, JmapSession } from "@/lib/mail/types";

/** Above this many changed messages, reading the open folder again is cheaper. */
const MAX_CHANGED_MESSAGES = 500;

export type MailSyncStates = { email: string; mailbox: string };
type Changed<T> = { records: T[]; destroyed: string[] };
export type MailChanges = { email: Changed<JmapEmailMessage>; mailbox: Changed<JmapMailbox> };

async function readChanges(client: StalwartJmapClient, session: JmapSession, since: MailSyncStates) {
  const [email, mailbox] = await Promise.all([
    collectMailChanges((state) => client.getChanges(session, "Email", state), since.email),
    collectMailChanges((state) => client.getChanges(session, "Mailbox", state), since.mailbox),
  ]);
  if (!email || !mailbox) return null;
  const changedIds = [...new Set([...email.created, ...email.updated])];
  if (changedIds.length > MAX_CHANGED_MESSAGES) return null;
  const [messages, mailboxes] = await Promise.all([
    changedIds.length > 0 ? client.getMessagesByIds(session, changedIds, { includeBodies: false }) : [],
    mailbox.created.length + mailbox.updated.length > 0 ? client.getMailboxes(session) : [],
  ]);
  return {
    states: { email: email.newState, mailbox: mailbox.newState },
    changes: {
      email: { records: messages, destroyed: email.destroyed },
      mailbox: { records: mailboxes, destroyed: mailbox.destroyed },
    },
  };
}

/** What changed since this window's own states; null changes mean what is on screen must be read again after them. */
export async function readMailSync(
  client: StalwartJmapClient,
  session: JmapSession,
  since: MailSyncStates | null,
): Promise<{ states: MailSyncStates; changes: MailChanges | null }> {
  const read = since ? await readChanges(client, session, since).catch(() => null) : null;
  if (read) return read;
  const [email, mailbox] = await Promise.all([
    client.getState(session, "Email"),
    client.getState(session, "Mailbox"),
  ]);
  return { states: { email, mailbox }, changes: null };
}
