import { getAccountKeyVersion, getLegacyAccountKeys } from "@workspace/e2ee";
import {
  createMailboxNameCipher,
  type MailboxNameCipher,
} from "@workspace/calendar-core";
import { getActiveE2eeSession } from "@workspace/native-core/lib/e2ee-session";
import { getMailE2eeModule } from "./vault-secret";

const ciphers = new WeakMap<
  NonNullable<ReturnType<typeof getActiveE2eeSession>>,
  MailboxNameCipher
>();

export async function getMailboxNameCipher(): Promise<MailboxNameCipher | null> {
  const session = getActiveE2eeSession();
  if (!session) return null;
  const cached = ciphers.get(session);
  if (cached) return cached;
  const e2ee = await getMailE2eeModule();
  if (!e2ee || getActiveE2eeSession() !== session) return null;
  const existing = ciphers.get(session);
  if (existing) return existing;
  const cipher = createMailboxNameCipher(e2ee, session.accountKey, {
    currentKeyVersion: getAccountKeyVersion(session.accountKey),
    historicalKeys: getLegacyAccountKeys(session.accountKey),
    isCurrent: () => getActiveE2eeSession() === session,
  });
  ciphers.set(session, cipher);
  return cipher;
}
