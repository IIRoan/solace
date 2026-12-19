import type { CryptoProvider } from "./crypto-provider";
import { getAccountKeyVersion, getLegacyAccountKeys } from "./account-key-ring";
import { base64UrlToArrayBuffer, bytesToBase64Url } from "./e2ee-module";
import {
  deriveNotificationKeyBytes,
  importNotificationKey,
  notificationLeadAad,
  notificationTitleAad,
} from "./notification-title";
import { CRYPTO_POLICY } from "@workspace/calendar-core/crypto-policy";

export type NotificationValueKind = "title" | "lead";

const textEncoder = new TextEncoder();

/** Authenticates each root locally; compact notification wires do not identify their key generation. */
export async function resealNotificationValue(
  crypto: CryptoProvider,
  accountKey: CryptoKey,
  eventId: string,
  kind: NotificationValueKind,
  value: string,
): Promise<string | null> {
  if (getAccountKeyVersion(accountKey) !== 2 || value.length > 2048)
    return null;
  const parts = value.split(".");
  const [version, encodedIv, encodedContent] = parts;
  if (
    parts.length !== 3 ||
    version !== CRYPTO_POLICY.notification.wireVersion ||
    !encodedIv ||
    !encodedContent ||
    encodedIv.length % 4 === 1 ||
    encodedContent.length % 4 === 1 ||
    !/^[A-Za-z0-9_-]+$/.test(encodedIv) ||
    !/^[A-Za-z0-9_-]+$/.test(encodedContent)
  )
    return null;
  const iv = base64UrlToArrayBuffer(encodedIv);
  const content = base64UrlToArrayBuffer(encodedContent);
  if (
    iv.byteLength !== CRYPTO_POLICY.aesGcm.ivBytes ||
    content.byteLength < CRYPTO_POLICY.aesGcm.tagBits / 8 ||
    bytesToBase64Url(new Uint8Array(iv)) !== encodedIv ||
    bytesToBase64Url(new Uint8Array(content)) !== encodedContent
  )
    return null;
  const additionalData = textEncoder.encode(
    kind === "title"
      ? notificationTitleAad(eventId)
      : notificationLeadAad(eventId),
  );
  const currentKey = await importNotificationKey(
    crypto,
    await deriveNotificationKeyBytes(crypto, accountKey),
  );
  for (const root of [accountKey, ...getLegacyAccountKeys(accountKey)]) {
    const key =
      root === accountKey
        ? currentKey
        : await importNotificationKey(
            crypto,
            await deriveNotificationKeyBytes(crypto, root),
          );
    const opened = await crypto.subtle
      .decrypt({ name: "AES-GCM", iv, additionalData }, key, content)
      .catch(() => null);
    if (opened === null) continue;
    if (root === accountKey) return value;
    const nextIv = crypto.getRandomValues(
      new Uint8Array(CRYPTO_POLICY.aesGcm.ivBytes),
    );
    // Rewrap authenticated bytes rather than normalizing the original title or lead.
    const sealed = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nextIv, additionalData },
      currentKey,
      opened,
    );
    return [
      version,
      bytesToBase64Url(nextIv),
      bytesToBase64Url(new Uint8Array(sealed)),
    ].join(".");
  }
  return null;
}
