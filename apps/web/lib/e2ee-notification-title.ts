import {
  deriveNotificationKeyBytes,
  encryptNotificationLead,
  encryptNotificationTitle,
  importNotificationKey,
  resealNotificationValue,
  type CryptoProvider,
} from "@workspace/e2ee";
import { waitForPendingE2eeBootstrap } from "./e2ee-bootstrap";
import { getActiveE2eeSession } from "./e2ee-session";

const notificationKeys = new WeakMap<CryptoKey, Promise<CryptoKey>>();

function webCrypto(): CryptoProvider {
  // DOM Crypto implements every provider method with narrower signatures; the loose shared interface needs this bridge.
  return globalThis.crypto as unknown as CryptoProvider;
}

async function getEncryptionSession() {
  const session = getActiveE2eeSession();
  if (session) {
    return session;
  }
  const pendingBootstrap = waitForPendingE2eeBootstrap();
  if (!pendingBootstrap) {
    return null;
  }
  await pendingBootstrap.catch(() => undefined);
  return getActiveE2eeSession();
}

function notificationKeyFor(accountKey: CryptoKey): Promise<CryptoKey> {
  let key = notificationKeys.get(accountKey);
  if (!key) {
    const crypto = webCrypto();
    key = deriveNotificationKeyBytes(crypto, accountKey).then((bytes) =>
      importNotificationKey(crypto, bytes),
    );
    notificationKeys.set(accountKey, key);
  }
  return key;
}

/** Ciphertext replaces the stored title, `null` clears it, `undefined` (cannot encrypt) keeps it. */
export async function encryptReminderTitle(
  eventId: string,
  title: string | null | undefined,
): Promise<string | null | undefined> {
  if (!title?.trim()) {
    return null;
  }
  const session = await getEncryptionSession();
  if (!session) {
    return undefined;
  }
  return encryptNotificationTitle(
    webCrypto(),
    await notificationKeyFor(session.accountKey),
    eventId,
    title,
  );
}

export async function resealReminderValue(
  eventId: string,
  kind: "title" | "lead",
  encrypted: string,
): Promise<string | null> {
  const session = await getEncryptionSession();
  if (!session) return null;
  const sealed = await resealNotificationValue(
    webCrypto(),
    session.accountKey,
    eventId,
    kind,
    encrypted,
  );
  return getActiveE2eeSession() === session ? sealed : null;
}

/** The reminder's lead sealed for the iPhone extension, or `undefined` (cannot encrypt) to keep a stored one. */
export async function encryptReminderLead(
  eventId: string,
  minutesBefore: number,
): Promise<string | undefined> {
  const session = await getEncryptionSession();
  if (!session) {
    return undefined;
  }
  return encryptNotificationLead(
    webCrypto(),
    await notificationKeyFor(session.accountKey),
    eventId,
    minutesBefore,
  );
}
