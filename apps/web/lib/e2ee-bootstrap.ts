import {
  lockWithoutDeviceKeys,
  accountKeyRingCovers,
  AccountKeyRecoveryError,
  getAccountKeyVersion,
  registerAccountKeyRing,
  LOCAL_DEVICE_WRAP_ALGORITHM,
  LOCAL_DEVICE_PUBLIC_KEY,
  resolveDeviceEnvelopeSalt,
  shouldUpgradePasswordEnvelope,
  unwrapSignInPasswordEnvelope,
  type E2eeLock,
} from "@workspace/e2ee";
import { createLogger } from "@workspace/logger";
import { e2eeApiService } from "./e2ee-api-service";
import {
  clearActiveE2eeSession,
  getActiveE2eeSession,
  setActiveE2eeSession,
} from "./e2ee-session";
import {
  getStoredE2eeDevice,
  putStoredE2eeDevice,
  rememberStoredDeviceEnvelopeSalt,
  type StoredE2eeDeviceRecord,
} from "./e2ee-storage";
import {
  createPasswordEnvelope,
  decryptJsonPayload,
  deriveAuthKey,
  encryptJsonPayload,
  generateAccountKey,
  generateBlindIndexKey,
  generateDeviceId,
  generateDeviceWrappingKey,
  migrateAccountKey,
  isWebCryptoAvailable,
  unwrapAccountKey,
  unwrapBlindIndexKey,
  unwrapPasswordEnvelope,
  wrapSymmetricKey,
} from "./e2ee-crypto";
import {
  clearPendingAuthPassword,
  peekPendingAuthEmail,
  peekPendingAuthPassword,
} from "./e2ee-password-cache";
import type { E2eeBootstrapResponse, E2eeDeviceRecord } from "./types/calendar";

const log = createLogger("e2ee-bootstrap");

export interface E2eeBootstrapAttempt {
  activated: boolean;
  bootstrap: E2eeBootstrapResponse | null;
  passwordUnlockFailed?: boolean;
  recoveryNeeded?: boolean;
  upgradeRequired?: boolean;
}

const bootstrapPromises = new Map<string, Promise<E2eeBootstrapAttempt>>();
let bootstrapGeneration = 0;
let activeBootstrapUserId: string | null = null;

function createAttempt(
  activated: boolean,
  bootstrap: E2eeBootstrapResponse | null,
  extras?: {
    passwordUnlockFailed?: boolean;
    recoveryNeeded?: boolean;
    upgradeRequired?: boolean;
  },
): E2eeBootstrapAttempt {
  return {
    activated,
    bootstrap,
    ...(extras?.passwordUnlockFailed ? { passwordUnlockFailed: true } : {}),
    ...(extras?.recoveryNeeded ? { recoveryNeeded: true } : {}),
    ...(extras?.upgradeRequired ? { upgradeRequired: true } : {}),
  };
}

function beginBootstrap(userId: string): number {
  if (activeBootstrapUserId !== userId) {
    bootstrapGeneration += 1;
    activeBootstrapUserId = userId;
    bootstrapPromises.clear();
    clearActiveE2eeSession();
  }

  return bootstrapGeneration;
}

function isBootstrapCurrent(userId: string, generation: number): boolean {
  return activeBootstrapUserId === userId && bootstrapGeneration === generation;
}

function activateSession(
  userId: string,
  deviceId: string,
  accountKey: CryptoKey,
  blindIndexKey: CryptoKey,
): void {
  setActiveE2eeSession({
    userId,
    deviceId,
    accountKey,
    blindIndexKey,
    activatedAt: new Date(),
  });
}

async function activateFromRemote(
  userId: string,
  generation: number,
  localRecord: StoredE2eeDeviceRecord,
  remoteRecord: E2eeDeviceRecord,
  bootstrap: E2eeBootstrapResponse,
): Promise<E2eeBootstrapAttempt> {
  if (!isBootstrapCurrent(userId, generation)) {
    return createAttempt(false, bootstrap);
  }

  // The local copy, never the server's: anyone can wrap a key to this device's public key.
  const [accountKey, blindIndexKey] = await Promise.all([
    unwrapAccountKey(localRecord.wrappedAccountKey, localRecord.privateKey),
    unwrapBlindIndexKey(localRecord.wrappedSearchKey, localRecord.privateKey),
  ]);

  if (!isBootstrapCurrent(userId, generation)) {
    return createAttempt(false, bootstrap);
  }

  activateSession(userId, remoteRecord.deviceId, accountKey, blindIndexKey);
  // Keys minted while another key's envelope existed must survive sign-out, so a changed envelope is checked again.
  const verifiedSalt = await resolveDeviceEnvelopeSalt(
    { unwrapPasswordEnvelope, encryptJsonPayload, decryptJsonPayload },
    {
      storedSalt: localRecord.envelopeSalt,
      envelope: bootstrap.passwordEnvelope,
      password: peekPendingAuthPassword(),
      accountKey,
    },
  )
    .then(async (salt) => {
      await rememberStoredDeviceEnvelopeSalt(
        userId,
        localRecord.deviceId,
        salt,
      );
      return salt;
    })
    .catch((error: unknown) => {
      log.warn("Failed to check the device key against the envelope", {
        userId,
        error,
      });
    });
  if (!isBootstrapCurrent(userId, generation))
    return createAttempt(false, bootstrap);
  const password = peekPendingAuthPassword();
  if (
    password &&
    bootstrap.passwordEnvelope?.keyVersion === 1 &&
    verifiedSalt === bootstrap.passwordEnvelope.kdfSalt
  ) {
    return activateFromPasswordEnvelope(
      userId,
      generation,
      bootstrap,
      password,
    );
  }
  // Signing in again upgrades the first account key only when the envelope is known to hold this browser's key.
  return createAttempt(true, bootstrap, {
    upgradeRequired:
      !password &&
      bootstrap.passwordEnvelope?.keyVersion === 1 &&
      verifiedSalt === bootstrap.passwordEnvelope.kdfSalt,
  });
}

/** The wrapped keys stay in this browser only; the server keeps no copy a key could be swapped into. */
async function uploadDevice(
  localRecord: StoredE2eeDeviceRecord,
  isCurrent?: () => boolean,
): Promise<E2eeDeviceRecord> {
  return e2eeApiService.upsertDevice(
    {
      deviceId: localRecord.deviceId,
      publicKey: localRecord.publicKey,
      publicKeyAlgorithm:
        localRecord.wrapAlgorithm === LOCAL_DEVICE_WRAP_ALGORITHM
          ? LOCAL_DEVICE_WRAP_ALGORITHM
          : "RSA-OAEP-256",
      wrapAlgorithm: localRecord.wrapAlgorithm,
      keyVersion: localRecord.keyVersion,
    },
    { isCurrent },
  );
}

async function createDeviceRecord(
  userId: string,
  accountKey: CryptoKey,
  blindIndexKey: CryptoKey,
  envelopeSalt: string | undefined,
): Promise<StoredE2eeDeviceRecord> {
  const wrappingKey = await generateDeviceWrappingKey();
  const [wrappedAccountKey, wrappedSearchKey] = await Promise.all([
    wrapSymmetricKey(accountKey, wrappingKey),
    wrapSymmetricKey(blindIndexKey, wrappingKey),
  ]);
  const timestamp = new Date().toISOString();

  return {
    userId,
    deviceId: generateDeviceId(),
    publicKey: LOCAL_DEVICE_PUBLIC_KEY,
    privateKey: wrappingKey,
    wrappedAccountKey,
    wrappedSearchKey,
    wrapAlgorithm: LOCAL_DEVICE_WRAP_ALGORITHM,
    keyVersion: getAccountKeyVersion(accountKey),
    createdAt: timestamp,
    updatedAt: timestamp,
    envelopeSalt,
  };
}

async function provisionLocalDevice(
  userId: string,
  accountKey: CryptoKey,
  blindIndexKey: CryptoKey,
  envelopeSalt?: string,
  isCurrent: () => boolean = () => true,
): Promise<E2eeDeviceRecord> {
  const localRecord = await createDeviceRecord(
    userId,
    accountKey,
    blindIndexKey,
    envelopeSalt,
  );
  if (!isCurrent()) throw new Error("Account session changed.");
  const remoteRecord = await uploadDevice(localRecord, isCurrent);
  if (!isCurrent()) throw new Error("Account session changed.");
  await putStoredE2eeDevice(localRecord);
  return remoteRecord;
}

async function canReplaceLocalDevice(
  userId: string,
  generation: number,
  accountKey: CryptoKey,
): Promise<boolean> {
  const local = await getStoredE2eeDevice(userId);
  if (!isBootstrapCurrent(userId, generation)) return false;
  if (!local) return true;
  const localKey = await unwrapAccountKey(
    local.wrappedAccountKey,
    local.privateKey,
  ).catch(() => null);
  if (
    !localKey ||
    (await accountKeyRingCovers(
      { encryptJsonPayload, decryptJsonPayload },
      localKey,
      accountKey,
    ))
  )
    return true;
  if (isBootstrapCurrent(userId, generation)) {
    await rememberStoredDeviceEnvelopeSalt(userId, local.deviceId, null);
    if (isBootstrapCurrent(userId, generation)) clearActiveE2eeSession();
  }
  return false;
}

async function retainUnverifiedDevice(
  userId: string,
  generation: number,
  local: StoredE2eeDeviceRecord | null,
  envelope: E2eeBootstrapResponse["passwordEnvelope"],
): Promise<StoredE2eeDeviceRecord | null> {
  if (!local?.envelopeSalt) return local;
  if (
    envelope &&
    local.envelopeSalt === envelope.kdfSalt &&
    local.keyVersion === envelope.keyVersion
  )
    return local;
  if (!isBootstrapCurrent(userId, generation)) return local;
  await rememberStoredDeviceEnvelopeSalt(userId, local.deviceId, null);
  return { ...local, envelopeSalt: undefined };
}

/** Enrollment and migration prove the current sign-in password without sending or storing it. */
async function enrollmentProof(
  password: string,
): Promise<{ enrollmentAuthKey?: string }> {
  const email = peekPendingAuthEmail();
  if (!email || password !== peekPendingAuthPassword()) return {};
  return { enrollmentAuthKey: await deriveAuthKey(password, email) };
}

async function createInitialDevice(
  userId: string,
  generation: number,
  bootstrap: E2eeBootstrapResponse,
): Promise<E2eeBootstrapAttempt> {
  const [accountKey, blindIndexKey] = await Promise.all([
    generateAccountKey(),
    generateBlindIndexKey(),
  ]);
  registerAccountKeyRing(accountKey, []);
  // The envelope goes up before the first device, so an interrupted start never leaves keys no sign-in can open.
  const signInPassword = peekPendingAuthPassword();
  const envelope = signInPassword
    ? await createPasswordEnvelope(accountKey, blindIndexKey, signInPassword)
    : null;
  if (envelope && signInPassword) {
    const committed = await e2eeApiService.upsertPasswordEnvelope(
      {
        ...envelope,
        createOnly: true,
        ...(await enrollmentProof(signInPassword)),
      },
      {
        isCurrent: () => isBootstrapCurrent(userId, generation),
      },
    );
    if (!isBootstrapCurrent(userId, generation))
      return createAttempt(false, bootstrap);
    return activateFromPasswordEnvelope(
      userId,
      generation,
      { ...bootstrap, passwordEnvelope: committed },
      signInPassword,
    );
  }
  const remoteRecord = await provisionLocalDevice(
    userId,
    accountKey,
    blindIndexKey,
    envelope?.kdfSalt,
    () => isBootstrapCurrent(userId, generation),
  );

  if (!isBootstrapCurrent(userId, generation)) {
    return createAttempt(false, bootstrap);
  }

  activateSession(userId, remoteRecord.deviceId, accountKey, blindIndexKey);
  return createAttempt(true, {
    ...bootstrap,
    devices: [remoteRecord, ...bootstrap.devices],
  });
}

// TODO(crypto-maintainers): Remove the v1 upgrade branch and API fallback after the retirement gates in docs/post-quantum-migration.md.
async function activateFromPasswordEnvelope(
  userId: string,
  generation: number,
  bootstrap: E2eeBootstrapResponse,
  password: string,
): Promise<E2eeBootstrapAttempt> {
  if (!isBootstrapCurrent(userId, generation))
    return createAttempt(false, bootstrap);
  const envelope = bootstrap.passwordEnvelope;
  if (!envelope) {
    return createAttempt(false, bootstrap);
  }
  await retainUnverifiedDevice(
    userId,
    generation,
    await getStoredE2eeDevice(userId),
    envelope,
  );
  if (!isBootstrapCurrent(userId, generation))
    return createAttempt(false, bootstrap);

  // Only a failed unwrap is a wrong password; a failed device upload below is a network error, not a lock.
  const keys = await unwrapSignInPasswordEnvelope(
    { unwrapPasswordEnvelope },
    password,
    envelope,
  ).catch((error: unknown) => {
    log.info("Password did not unlock the E2EE envelope", { userId, error });
    return null;
  });
  if (!isBootstrapCurrent(userId, generation))
    return createAttempt(false, bootstrap);
  if (!keys) {
    clearActiveE2eeSession();
    return createAttempt(false, bootstrap, { passwordUnlockFailed: true });
  }
  let { accountKey } = keys;
  const { blindIndexKey } = keys;
  if (!(await canReplaceLocalDevice(userId, generation, accountKey)))
    return createAttempt(
      false,
      bootstrap,
      isBootstrapCurrent(userId, generation)
        ? { recoveryNeeded: true }
        : undefined,
    );
  let activeEnvelope = envelope;
  if (envelope.keyVersion < 2) {
    accountKey = await migrateAccountKey(accountKey);
    const nextEnvelope = await createPasswordEnvelope(
      accountKey,
      blindIndexKey,
      password,
    );
    if (!isBootstrapCurrent(userId, generation))
      return createAttempt(false, bootstrap);
    const proof = await enrollmentProof(password);
    if (!isBootstrapCurrent(userId, generation))
      return createAttempt(false, bootstrap);
    activeEnvelope = await e2eeApiService
      .migrateAccountKeys(
        {
          expectedKdfSalt: envelope.kdfSalt,
          expectedWrappedAccountKey: envelope.wrappedAccountKey,
          passwordEnvelope: { ...nextEnvelope, ...proof },
        },
        { isCurrent: () => isBootstrapCurrent(userId, generation) },
      )
      .catch(async (error: unknown) => {
        if (!isBootstrapCurrent(userId, generation)) throw error;
        const latest = await e2eeApiService.getBootstrap({
          isCurrent: () => isBootstrapCurrent(userId, generation),
        });
        if (!isBootstrapCurrent(userId, generation)) throw error;
        if (!latest.passwordEnvelope || latest.passwordEnvelope.keyVersion < 2)
          throw error;
        return latest.passwordEnvelope;
      });
    accountKey = (
      await unwrapSignInPasswordEnvelope(
        { unwrapPasswordEnvelope },
        password,
        activeEnvelope,
      )
    ).accountKey;
    if (!(await canReplaceLocalDevice(userId, generation, accountKey)))
      return createAttempt(
        false,
        bootstrap,
        isBootstrapCurrent(userId, generation)
          ? { recoveryNeeded: true }
          : undefined,
      );
  }

  if (!isBootstrapCurrent(userId, generation)) {
    return createAttempt(false, bootstrap);
  }

  const localRecord = await getStoredE2eeDevice(userId);
  const matchingRemote = localRecord
    ? bootstrap.devices.find(
        (device) => device.deviceId === localRecord.deviceId,
      )
    : undefined;

  const deviceId =
    matchingRemote &&
    localRecord?.keyVersion === activeEnvelope.keyVersion &&
    localRecord.wrapAlgorithm === LOCAL_DEVICE_WRAP_ALGORITHM
      ? matchingRemote.deviceId
      : (
          await provisionLocalDevice(
            userId,
            accountKey,
            blindIndexKey,
            activeEnvelope.kdfSalt,
            () => isBootstrapCurrent(userId, generation),
          )
        ).deviceId;

  if (!isBootstrapCurrent(userId, generation)) {
    return createAttempt(false, bootstrap);
  }

  activateSession(userId, deviceId, accountKey, blindIndexKey);
  clearPendingAuthPassword();
  return createAttempt(true, {
    ...bootstrap,
    passwordEnvelope: activeEnvelope,
  });
}

async function bootstrapUser(
  userId: string,
  generation: number,
): Promise<E2eeBootstrapAttempt> {
  if (!isWebCryptoAvailable()) {
    clearActiveE2eeSession();
    return createAttempt(false, null);
  }

  const [remoteBootstrap, storedLocal] = await Promise.all([
    e2eeApiService.getBootstrap({
      isCurrent: () => isBootstrapCurrent(userId, generation),
    }),
    getStoredE2eeDevice(userId),
  ]);

  if (!isBootstrapCurrent(userId, generation)) {
    return createAttempt(false, remoteBootstrap);
  }
  const localRecord = await retainUnverifiedDevice(
    userId,
    generation,
    storedLocal,
    remoteBootstrap.passwordEnvelope,
  );
  if (!isBootstrapCurrent(userId, generation))
    return createAttempt(false, remoteBootstrap);

  const matchingRemote = localRecord
    ? remoteBootstrap.devices.find(
        (device) => device.deviceId === localRecord.deviceId,
      )
    : undefined;

  const password = peekPendingAuthPassword();
  const envelope = remoteBootstrap.passwordEnvelope;
  if (
    envelope &&
    password &&
    (!localRecord || localRecord.keyVersion < envelope.keyVersion)
  ) {
    return activateFromPasswordEnvelope(
      userId,
      generation,
      remoteBootstrap,
      password,
    );
  }
  if (envelope && localRecord && localRecord.keyVersion < envelope.keyVersion) {
    clearActiveE2eeSession();
    return createAttempt(false, remoteBootstrap);
  }

  if (localRecord && matchingRemote) {
    return activateFromRemote(
      userId,
      generation,
      localRecord,
      matchingRemote,
      remoteBootstrap,
    );
  }

  if (localRecord) {
    const remoteRecord = await uploadDevice(localRecord, () =>
      isBootstrapCurrent(userId, generation),
    );

    if (!isBootstrapCurrent(userId, generation)) {
      return createAttempt(false, remoteBootstrap);
    }

    return activateFromRemote(userId, generation, localRecord, remoteRecord, {
      ...remoteBootstrap,
      devices: [remoteRecord, ...remoteBootstrap.devices],
    });
  }

  if (remoteBootstrap.passwordEnvelope) {
    const authPassword = peekPendingAuthPassword();

    if (authPassword) {
      return activateFromPasswordEnvelope(
        userId,
        generation,
        remoteBootstrap,
        authPassword,
      );
    }

    clearActiveE2eeSession();
    log.info("E2EE envelope exists but no sign-in password is available yet.", {
      userId,
    });
    return createAttempt(false, remoteBootstrap);
  }

  // Without usable keys here, a recovery kit holding the account's keys is the way back; no device may mint replacements first.
  if (remoteBootstrap.recoveryKitRequired) {
    clearActiveE2eeSession();
    return createAttempt(false, remoteBootstrap, { recoveryNeeded: true });
  }

  if (remoteBootstrap.devices.length === 0) {
    return createInitialDevice(userId, generation, remoteBootstrap);
  }

  clearActiveE2eeSession();
  log.info(
    "E2EE devices exist without a password envelope; this device cannot unlock.",
    {
      userId,
    },
  );

  return createAttempt(false, remoteBootstrap);
}

export async function storePasswordEnvelopeForActiveSession(
  userId: string,
  password: string,
  { createOnly = true, expected }: { createOnly?: boolean; expected?: { kdfSalt: string; wrappedAccountKey: string } } = {},
): Promise<boolean> {
  const session = getActiveE2eeSession();

  if (!session || session.userId !== userId) {
    return false;
  }

  const envelope = await createPasswordEnvelope(
    session.accountKey,
    session.blindIndexKey,
    password,
  );

  const committed = await e2eeApiService.upsertPasswordEnvelope(
    {
      ...envelope,
      createOnly,
      ...(expected ? { expectedKdfSalt: expected.kdfSalt, expectedWrappedAccountKey: expected.wrappedAccountKey } : {}),
      ...(createOnly ? await enrollmentProof(password) : {}),
    },
    {
      isCurrent: () => getActiveE2eeSession() === session,
    },
  );
  if (getActiveE2eeSession() !== session) return false;
  const keys = await unwrapSignInPasswordEnvelope(
    { unwrapPasswordEnvelope },
    password,
    committed,
  );
  if (
    !(await accountKeyRingCovers(
      { encryptJsonPayload, decryptJsonPayload },
      session.accountKey,
      keys.accountKey,
    ))
  ) {
    await rememberStoredDeviceEnvelopeSalt(userId, session.deviceId, null);
    if (getActiveE2eeSession() === session) clearActiveE2eeSession();
    throw new AccountKeyRecoveryError();
  }
  if (getActiveE2eeSession() !== session) return false;
  if (
    getAccountKeyVersion(keys.accountKey) >
    getAccountKeyVersion(session.accountKey)
  ) {
    const device = await provisionLocalDevice(
      userId,
      keys.accountKey,
      keys.blindIndexKey,
      committed.kdfSalt,
      () => getActiveE2eeSession() === session,
    );
    if (getActiveE2eeSession() !== session) return false;
    activateSession(
      userId,
      device.deviceId,
      keys.accountKey,
      keys.blindIndexKey,
    );
    clearPendingAuthPassword();
    return true;
  }
  await rememberStoredDeviceEnvelopeSalt(
    userId,
    session.deviceId,
    committed.kdfSalt,
  );
  clearPendingAuthPassword();
  return true;
}

/** Wraps the active keys with the sign-in password again; the keys are already open, so a failure only warns. */
async function rewrapWithSignInPassword(
  userId: string,
  password: string,
  expected: { kdfSalt: string; wrappedAccountKey: string },
): Promise<void> {
  await storePasswordEnvelopeForActiveSession(userId, password, {
    createOnly: false,
    expected,
  }).catch((error: unknown) => {
    log.warn("Failed to store the encryption envelope", { userId, error });
  });
}

/** Network errors reject; a wrong password resolves with `passwordUnlockFailed`. */
/** Opens the envelope in `bootstrap`, which the caller already fetched, with a password that arrived after it ran. */
export async function unlockE2eeWithPassword(
  userId: string,
  password: string,
  bootstrap: E2eeBootstrapResponse,
): Promise<E2eeBootstrapAttempt> {
  if (!userId || !isWebCryptoAvailable()) {
    return createAttempt(false, null);
  }

  const generation = beginBootstrap(userId);
  return activateFromPasswordEnvelope(userId, generation, bootstrap, password);
}

/** Opens the keys with the password the server just accepted; the login page runs it before the reload forgets the password. */
export async function unlockWithSignInPassword(
  userId: string,
): Promise<E2eeLock | null> {
  const password = peekPendingAuthPassword();
  if (!userId || !password) return null;

  const result = await ensureE2eeBootstrap(userId);
  const bootstrap = result.bootstrap;
  if (result.recoveryNeeded) return "recovery-needed";
  // A network failure never locks here; without a device key the next page asks for a fresh sign-in.
  if (!bootstrap) return null;

  const envelope = bootstrap.passwordEnvelope;
  if (result.activated) {
    // A browser holding the only keys stays signed in; only a password the server just accepted may wrap them.
    if (!bootstrap.passwordEnvelope) {
      try {
        await storePasswordEnvelopeForActiveSession(userId, password);
      } catch (error: unknown) {
        if (error instanceof AccountKeyRecoveryError) return "recovery-needed";
        log.warn("Failed to store the missing encryption envelope", {
          userId,
          error,
        });
      }
    } else if (
      envelope &&
      shouldUpgradePasswordEnvelope({
        envelope,
        deviceEnvelopeSalt: (await getStoredE2eeDevice(userId))?.envelopeSalt,
      })
    )
      await rewrapWithSignInPassword(userId, password, envelope);
    return null;
  }

  let opened = false;
  if (envelope && !result.passwordUnlockFailed) {
    const unlocked = await unlockE2eeWithPassword(userId, password, bootstrap);
    if (unlocked.recoveryNeeded) return "recovery-needed";
    if (!unlocked.activated && !unlocked.passwordUnlockFailed) return null;
    opened = unlocked.activated;
    if (
      opened &&
      shouldUpgradePasswordEnvelope({
        envelope: unlocked.bootstrap?.passwordEnvelope ?? envelope,
        deviceEnvelopeSalt:
          unlocked.bootstrap?.passwordEnvelope?.kdfSalt ?? envelope.kdfSalt,
      })
    ) {
      await rewrapWithSignInPassword(userId, password, unlocked.bootstrap?.passwordEnvelope ?? envelope);
    }
  }

  return lockWithoutDeviceKeys({
    hasEnvelope: Boolean(envelope),
    hasOtherDevices: bootstrap.devices.length > 0,
    password: "sign-in",
    opened,
  });
}

export function ensureE2eeBootstrap(
  userId: string,
): Promise<E2eeBootstrapAttempt> {
  if (!userId) {
    clearActiveE2eeSession();
    return Promise.resolve(createAttempt(false, null));
  }

  const generation = beginBootstrap(userId);

  const existing = bootstrapPromises.get(userId);
  if (existing) {
    return existing;
  }

  const bootstrapPromise = bootstrapUser(userId, generation)
    .catch((error) => {
      if (!isBootstrapCurrent(userId, generation)) {
        return createAttempt(false, null);
      }

      clearActiveE2eeSession();
      log.warn("Failed to initialize E2EE bootstrap", {
        userId,
        error,
      });

      return createAttempt(false, null);
    })
    .finally(() => {
      if (bootstrapPromises.get(userId) === bootstrapPromise) {
        bootstrapPromises.delete(userId);
      }
    });

  bootstrapPromises.set(userId, bootstrapPromise);
  return bootstrapPromise;
}

export function waitForPendingE2eeBootstrap(): Promise<unknown> | null {
  if (!activeBootstrapUserId) {
    return null;
  }

  return bootstrapPromises.get(activeBootstrapUserId) ?? null;
}

export function resetE2eeBootstrap(): void {
  bootstrapGeneration += 1;
  activeBootstrapUserId = null;
  bootstrapPromises.clear();
  clearActiveE2eeSession();
}
