import { getAccountKeyVersion, getLegacyAccountKeys } from "@workspace/e2ee";
import {
  createMailboxNameCipher,
  type MailboxNameCipher,
} from "@workspace/calendar-core";
import { decryptJsonPayload, encryptJsonPayload } from "@/lib/e2ee-crypto";
import { getActiveE2eeSession } from "@/lib/e2ee-session";

const ciphers = new WeakMap<
  NonNullable<ReturnType<typeof getActiveE2eeSession>>,
  MailboxNameCipher
>();

export async function getMailboxNameCipher(): Promise<MailboxNameCipher | null> {
  const session = getActiveE2eeSession();
  if (!session) return null;
  const cached = ciphers.get(session);
  if (cached) return cached;
  const e2ee = { encryptJsonPayload, decryptJsonPayload };
  const cipher = createMailboxNameCipher(e2ee, session.accountKey, {
    currentKeyVersion: getAccountKeyVersion(session.accountKey),
    historicalKeys: getLegacyAccountKeys(session.accountKey),
    isCurrent: () => getActiveE2eeSession() === session,
  });
  ciphers.set(session, cipher);
  return cipher;
}
