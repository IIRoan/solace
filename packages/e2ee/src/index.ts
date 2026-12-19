export type { CryptoProvider } from "./crypto-provider";

export type { E2eeProvider } from "./provider";
export { NoopE2eeProvider } from "./provider";

export { createE2eeModule, setBase64Decoder } from "./e2ee-module";
export {
  lockWithoutDeviceKeys,
  accountKeyRingCovers,
  AccountKeyRecoveryError,
  resolveDeviceEnvelopeSalt,
  shouldUpgradePasswordEnvelope,
  unwrapSignInPasswordEnvelope,
  type E2eeLock,
  type UnlockPassword,
} from "./device-key";
export type {
  Argon2idDerive,
  Argon2idParams,
  E2eeModule,
  EncryptedJsonPayload,
  EncryptedBinaryPayload,
  PasswordEnvelopePayload,
  PasswordEnvelopeInput,
  RecoveryEnvelopePayload,
} from "./e2ee-module";
export {
  PASSWORD_ARGON2ID_ALGORITHM,
  PASSWORD_ARGON2ID_PARAMS,
  PASSWORD_KDF_ALGORITHM,
  PASSWORD_WRAP_ALGORITHM,
  bytesToBase64Url,
  base64UrlToArrayBuffer,
} from "./e2ee-module";

export {
  ENCRYPTED_EVENT_PLACEHOLDER_TITLE,
  hydrateEncryptedEventWithoutSession,
  withDecryptedEventContent,
  type DecryptedEventContent,
} from "./hydration";

export {
  NOTIFICATION_KEY_INFO,
  MAX_NOTIFICATION_TITLE_LENGTH,
  notificationTitleAad,
  normalizeNotificationTitle,
  deriveNotificationKeyBytes,
  importNotificationKey,
  encryptNotificationTitle,
  decryptNotificationTitle,
  notificationLeadAad,
  encryptNotificationLead,
  decryptNotificationLead,
} from "./notification-title";
export {
  resealNotificationValue,
  type NotificationValueKind,
} from "./notification-reseal";

export {
  decryptEntityName,
  decryptEventContent,
  ENCRYPTION_NOT_READY_MESSAGE,
  encryptEventContentRequest,
  encryptNameRequest,
  hydrateEncryptedName,
  hydrateEncryptedNameWithoutSession,
  isEncryptedJsonPayload,
  openEncryptedEvent,
  openEncryptedEvents,
  parseEncryptedJsonPayload,
  shouldEncryptEventContent,
  withoutPlaintextEventContent,
  withoutPlaintextName,
} from "./payloads";
export type {
  ContentDecrypter,
  ContentEncrypter,
  E2eeSessionKeys,
  EncryptedNameRecord,
} from "./payloads";

export {
  getAccountKeyVersion,
  getLegacyAccountKeys,
  registerAccountKeyRing,
  LOCAL_DEVICE_WRAP_ALGORITHM,
  LOCAL_DEVICE_PUBLIC_KEY,
} from "./account-key-ring";
