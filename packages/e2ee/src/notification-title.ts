import type { CryptoProvider } from "./crypto-provider";
import { base64UrlToArrayBuffer, bytesToBase64Url } from "./e2ee-module";
import { hkdfSha256 } from "./hkdf";
import {
  AES_GCM_ALGORITHM,
  CRYPTO_POLICY,
} from "@workspace/calendar-core/crypto-policy";

/** Wire format "v1.<iv>.<ct+tag>" (unpadded base64url) and HKDF derivation are mirrored in the Swift NSE. */

export const NOTIFICATION_KEY_INFO = CRYPTO_POLICY.notification.keyInfo;
const NOTIFICATION_TITLE_PREFIX = CRYPTO_POLICY.notification.wireVersion;
export const MAX_NOTIFICATION_TITLE_LENGTH = 200;

const GCM_IV_BYTES = CRYPTO_POLICY.aesGcm.ivBytes;
const GCM_TAG_BYTES = CRYPTO_POLICY.aesGcm.tagBits / 8;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function notificationTitleAad(eventId: string): string {
  return `notification-title:${NOTIFICATION_TITLE_PREFIX}:${eventId}`;
}

export function notificationLeadAad(eventId: string): string {
  return `notification-lead:${NOTIFICATION_TITLE_PREFIX}:${eventId}`;
}

export function normalizeNotificationTitle(value: string): string | null {
  const collapsed = value.trim().replace(/\s+/g, " ");
  if (!collapsed) {
    return null;
  }
  const codePoints = Array.from(collapsed);
  if (codePoints.length <= MAX_NOTIFICATION_TITLE_LENGTH) {
    return collapsed;
  }
  return codePoints.slice(0, MAX_NOTIFICATION_TITLE_LENGTH).join("").trimEnd();
}

/** Raw 32-byte notification key, derived from the raw account key. */
export async function deriveNotificationKeyBytes(
  crypto: CryptoProvider,
  accountKey: CryptoKey,
): Promise<Uint8Array<ArrayBuffer>> {
  const ikm = new Uint8Array(await crypto.subtle.exportKey("raw", accountKey));
  return hkdfSha256(crypto, ikm, NOTIFICATION_KEY_INFO);
}

export async function importNotificationKey(
  crypto: CryptoProvider,
  keyBytes: Uint8Array<ArrayBuffer>,
): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", keyBytes, AES_GCM_ALGORITHM, false, [
    "encrypt",
    "decrypt",
  ]);
}

async function seal(
  crypto: CryptoProvider,
  notificationKey: CryptoKey,
  aad: string,
  plaintext: string,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(GCM_IV_BYTES));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: textEncoder.encode(aad) },
    notificationKey,
    textEncoder.encode(plaintext),
  );
  return [
    NOTIFICATION_TITLE_PREFIX,
    bytesToBase64Url(iv),
    bytesToBase64Url(new Uint8Array(sealed)),
  ].join(".");
}

async function open(
  crypto: CryptoProvider,
  notificationKey: CryptoKey,
  aad: string,
  value: string,
): Promise<string> {
  const [prefix, encodedIv, encodedSealed] = value.split(".");
  const iv =
    prefix === NOTIFICATION_TITLE_PREFIX && encodedIv && encodedSealed
      ? base64UrlToArrayBuffer(encodedIv)
      : null;
  const sealed =
    iv?.byteLength === GCM_IV_BYTES && encodedSealed
      ? base64UrlToArrayBuffer(encodedSealed)
      : null;
  if (!iv || !sealed || sealed.byteLength < GCM_TAG_BYTES) {
    throw new Error("Invalid encrypted notification value");
  }
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv, additionalData: textEncoder.encode(aad) },
    notificationKey,
    sealed,
  );
  return textDecoder.decode(plaintext);
}

export async function encryptNotificationTitle(
  crypto: CryptoProvider,
  notificationKey: CryptoKey,
  eventId: string,
  title: string,
): Promise<string | null> {
  const normalized = normalizeNotificationTitle(title);
  if (!normalized) {
    return null;
  }
  return seal(
    crypto,
    notificationKey,
    notificationTitleAad(eventId),
    normalized,
  );
}

export async function decryptNotificationTitle(
  crypto: CryptoProvider,
  notificationKey: CryptoKey,
  eventId: string,
  value: string,
): Promise<string> {
  return open(crypto, notificationKey, notificationTitleAad(eventId), value);
}

/** Seals a reminder's lead minutes, so the push shows the start time without Apple seeing it. */
export async function encryptNotificationLead(
  crypto: CryptoProvider,
  notificationKey: CryptoKey,
  eventId: string,
  minutesBefore: number,
): Promise<string> {
  const minutes = Math.max(0, Math.trunc(minutesBefore));
  return seal(
    crypto,
    notificationKey,
    notificationLeadAad(eventId),
    String(minutes),
  );
}

export async function decryptNotificationLead(
  crypto: CryptoProvider,
  notificationKey: CryptoKey,
  eventId: string,
  value: string,
): Promise<number> {
  const minutes = Number(
    await open(crypto, notificationKey, notificationLeadAad(eventId), value),
  );
  if (!Number.isInteger(minutes) || minutes < 0) {
    throw new Error("Invalid encrypted notification value");
  }
  return minutes;
}
