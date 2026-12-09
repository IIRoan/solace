import {
  PASSWORD_ARGON2ID_ALGORITHM,
  type E2eeModule,
  type PasswordEnvelopeInput,
} from "./e2ee-module";
import { getLegacyAccountKeys } from "./account-key-ring";

export class AccountKeyRecoveryError extends Error {
  constructor() {
    super("Local encryption keys are missing from the account backup.");
    this.name = "AccountKeyRecoveryError";
  }
}

/** Proves the remote ring retains every local decryption key without exporting or uploading any key. */
export async function accountKeyRingCovers(
  e2ee: Pick<E2eeModule, "encryptJsonPayload" | "decryptJsonPayload">,
  localKey: CryptoKey,
  remoteKey: CryptoKey,
): Promise<boolean> {
  for (const key of [localKey, ...getLegacyAccountKeys(localKey)]) {
    const probe = await e2ee.encryptJsonPayload(
      key,
      true,
      "account-key-continuity",
    );
    const matches = await e2ee
      .decryptJsonPayload(remoteKey, probe, "account-key-continuity")
      .then(
        () => true,
        () => false,
      );
    if (!matches) return false;
  }
  return true;
}

/** Opens an envelope with the password the server just accepted; only a version 1 envelope may hold it trimmed, as earlier web clients wrapped it. */
export async function unwrapSignInPasswordEnvelope(
  e2ee: Pick<E2eeModule, "unwrapPasswordEnvelope">,
  password: string,
  envelope: PasswordEnvelopeInput,
): Promise<{ accountKey: CryptoKey; blindIndexKey: CryptoKey }> {
  try {
    return await e2ee.unwrapPasswordEnvelope(password, envelope);
  } catch (error) {
    const trimmed = password.trim();
    if (envelope.keyVersion !== 1 || !trimmed || trimmed === password)
      throw error;
    return e2ee.unwrapPasswordEnvelope(trimmed, envelope);
  }
}

/** The salt of the envelope known to hold this device's account key; sign-out may delete a device key only while one is known. */
export async function resolveDeviceEnvelopeSalt(
  e2ee: Pick<
    E2eeModule,
    "unwrapPasswordEnvelope" | "encryptJsonPayload" | "decryptJsonPayload"
  >,
  input: {
    storedSalt: string | null | undefined;
    envelope: PasswordEnvelopeInput | null;
    password: string | null;
    accountKey: CryptoKey;
  },
): Promise<string | null> {
  const { storedSalt, envelope, password, accountKey } = input;
  if (!envelope) return null;
  if (storedSalt === envelope.kdfSalt) return storedSalt;
  if (!password) return null;
  const opened = await unwrapSignInPasswordEnvelope(
    e2ee,
    password,
    envelope,
  ).catch(() => null);
  if (!opened) return null;
  return (await accountKeyRingCovers(e2ee, accountKey, opened.accountKey))
    ? envelope.kdfSalt
    : null;
}

/** Whether the sign-in password should rewrap the envelope: it must hold this device's key, or the rewrap would orphan the key it holds. */
export function shouldUpgradePasswordEnvelope(input: {
  envelope: Pick<PasswordEnvelopeInput, "kdfSalt" | "kdfAlgorithm"> | null;
  deviceEnvelopeSalt: string | null | undefined;
}): boolean {
  const { envelope, deviceEnvelopeSalt } = input;
  if (!envelope || deviceEnvelopeSalt !== envelope.kdfSalt) return false;
  return envelope.kdfAlgorithm !== PASSWORD_ARGON2ID_ALGORITHM;
}

/** Why a signed-in device cannot open the account key, or still holds a key only the sign-in password can upgrade; the session then ends. */
export type E2eeLock =
  | "sign-in-again"
  | "cannot-open"
  | "recovery-needed"
  | "upgrade-required";

/** Whether the server just accepted a password tried on the envelope; only that one shows the envelope is stale. */
export type UnlockPassword = "sign-in" | "none";

/** The lock for a device without usable keys of its own; null when it may stay (unlocked, or a new account that may mint keys). */
export function lockWithoutDeviceKeys(input: {
  hasEnvelope: boolean;
  hasOtherDevices: boolean;
  password: UnlockPassword;
  opened: boolean;
}): E2eeLock | null {
  if (input.opened) return null;
  if (!input.hasEnvelope) return input.hasOtherDevices ? "cannot-open" : null;
  return input.password === "sign-in" ? "cannot-open" : "sign-in-again";
}
