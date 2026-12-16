import { AES_GCM_ALGORITHM } from "@workspace/calendar-core/crypto-policy";
import * as SecureStore from "expo-secure-store";
import {
  getAccountKeyVersion,
  accountKeyRingCovers,
  AccountKeyRecoveryError,
  LOCAL_DEVICE_WRAP_ALGORITHM,
  LOCAL_DEVICE_PUBLIC_KEY,
  encryptEventContentRequest,
  encryptNameRequest,
  hydrateEncryptedName,
  openEncryptedEvent,
  parseEncryptedJsonPayload,
  resealNotificationValue,
  unwrapSignInPasswordEnvelope,
  withoutPlaintextEventContent,
  withoutPlaintextName,
  type E2eeModule,
  type E2eeProvider as IE2eeProvider,
} from "@workspace/e2ee";
import type {
  Calendar,
  CalendarEvent,
  EventCategory,
  EventWireRequest,
  NameWireRequest,
  CreateCalendarRequest,
  CreateCategoryRequest,
  CreateEventRequest,
  E2eeBootstrapResponse,
  UpdateCalendarRequest,
  UpdateCategoryRequest,
  UpdateEventRequest,
} from "@workspace/calendar-core";
import type { PasswordEnvelopeRequest } from "@workspace/calendar-client";
import { createLogger } from "@workspace/logger";
import * as z from "@workspace/calendar-core/zod";
import { createNativeCryptoProvider } from "./native-crypto-provider";
import {
  encryptReminderLead,
  encryptReminderTitle,
} from "./notification-title-crypto";
import { SECURE_STORE_KEYS } from "./constants";
import { getE2eeApiUrl } from "./e2ee-api-url";
import { getAuthHeaders, calendarApiService } from "./api";
import {
  deleteChunkedSecureValue,
  readChunkedSecureValue,
  writeChunkedSecureValue,
} from "./secure-store-chunked";

const log = createLogger("native:e2ee");

let deviceStorageQueue = Promise.resolve();
let deviceStorageGeneration = 0;
const deviceProgressSessions = new WeakMap<E2eeSession, number>();

function progressSessionCurrent(
  session: E2eeSession | null,
  generation: number,
): boolean {
  if (!session) return false;
  if (!deviceProgressSessions.has(session))
    deviceProgressSessions.set(session, generation);
  return (
    generation === deviceStorageGeneration &&
    deviceProgressSessions.get(session) === generation
  );
}

function withDeviceStorage<T>(run: () => Promise<T>): Promise<T> {
  const operation = deviceStorageQueue.then(run);
  deviceStorageQueue = operation.then(
    () => undefined,
    () => undefined,
  );
  return operation;
}

function assertCurrent(isCurrent: () => boolean): void {
  if (!isCurrent()) throw new Error("Account session changed.");
}

const retainedProgressSchema = z
  .object({
    userId: z.string().min(1).max(128),
    deviceId: z.string().min(1).max(128),
    encrypted: z.string().min(1).max(2048),
  })
  .strict();

async function readRetainedProgressFor(
  session: E2eeSession,
): Promise<string | null> {
  const raw = await SecureStore.getItemAsync(
    SECURE_STORE_KEYS.E2EE_RETAINED_CONTENT_PROGRESS,
  );
  if (
    !raw ||
    raw.length > 16_384 ||
    new TextEncoder().encode(raw).byteLength > 16_384
  )
    return null;
  try {
    const parsed = retainedProgressSchema.safeParse(JSON.parse(raw));
    return parsed.success &&
      parsed.data.userId === session.userId &&
      parsed.data.deviceId === session.deviceId
      ? parsed.data.encrypted
      : null;
  } catch {
    return null;
  }
}

export interface E2eeSession {
  accountKey: CryptoKey;
  blindIndexKey: CryptoKey;
  deviceId: string;
  userId: string;
  apiBaseUrl: string;
}

/** Validate the bootstrap before trusting its device list. */
function isE2eeBootstrapResponse(
  value: unknown,
): value is E2eeBootstrapResponse {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.devices)) {
    return false;
  }
  return record.devices.every(
    (device) =>
      typeof device === "object" &&
      device !== null &&
      typeof (device as Record<string, unknown>).deviceId === "string",
  );
}

async function withE2eeRequestTimeout<T>(
  request: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    return await request(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchE2eeBootstrap(
  apiBaseUrl: string,
): Promise<E2eeBootstrapResponse | null> {
  const bootstrapUrl = getE2eeApiUrl(apiBaseUrl, "/bootstrap");
  return withE2eeRequestTimeout(async (signal) => {
    // repo-rules-allow client-api-boundary: E2EE bootstrap endpoint; @workspace/calendar-client does not expose it.
    const response = await fetch(bootstrapUrl, {
      credentials: "omit",
      headers: getAuthHeaders(),
      signal,
    });

    if (!response.ok) {
      log.warn("E2EE bootstrap endpoint returned a non-OK response", {
        status: response.status,
        url: bootstrapUrl,
      });
      if (response.status === 401 || response.status === 403) return null;
      throw new Error("Encryption setup is temporarily unavailable.");
    }

    const payload: unknown = await response.json();
    if (!isE2eeBootstrapResponse(payload)) {
      throw new Error("Encryption setup could not be validated.");
    }
    return payload;
  });
}

export async function readStoredDevice(
  bootstrapData: E2eeBootstrapResponse,
  isCurrent: () => boolean = () => true,
) {
  await deviceStorageQueue;
  assertCurrent(isCurrent);
  const deviceId = await SecureStore.getItemAsync(
    SECURE_STORE_KEYS.E2EE_DEVICE_ID,
  );
  const privateKeyJwk = await readChunkedSecureValue(
    SECURE_STORE_KEYS.E2EE_PRIVATE_KEY,
  );
  let envelopeSalt = await SecureStore.getItemAsync(
    SECURE_STORE_KEYS.E2EE_ENVELOPE_SALT,
  );
  const existingDevice = bootstrapData.devices.find(
    (device) => device.deviceId === deviceId,
  );
  const localDeviceKeys = deviceId ? await readOwnDeviceKeys(deviceId) : null;
  assertCurrent(isCurrent);
  if (
    envelopeSalt &&
    (envelopeSalt !== bootstrapData.passwordEnvelope?.kdfSalt ||
      !existingDevice ||
      existingDevice.keyVersion !== bootstrapData.passwordEnvelope?.keyVersion)
  ) {
    await rememberDeviceEnvelopeSalt(null, isCurrent);
    envelopeSalt = null;
  }
  return { existingDevice, localDeviceKeys, privateKeyJwk, envelopeSalt };
}

async function writeDeviceEnvelopeSalt(salt: string | null): Promise<void> {
  await (salt
    ? SecureStore.setItemAsync(SECURE_STORE_KEYS.E2EE_ENVELOPE_SALT, salt)
    : SecureStore.deleteItemAsync(SECURE_STORE_KEYS.E2EE_ENVELOPE_SALT));
}

export async function rememberDeviceEnvelopeSalt(
  salt: string | null,
  isCurrent: () => boolean = () => true,
): Promise<void> {
  await withDeviceStorage(async () => {
    assertCurrent(isCurrent);
    await writeDeviceEnvelopeSalt(salt);
  });
}

export async function registerDeviceForSession({
  e2ee,
  userId,
  apiBaseUrl,
  accountKey,
  blindIndexKey,
  envelopeSalt,
  isCurrent = () => true,
}: {
  isCurrent?: () => boolean;
  e2ee: E2eeModule;
  userId: string;
  apiBaseUrl: string;
  accountKey: CryptoKey;
  blindIndexKey: CryptoKey;
  /** The envelope these keys came from; null for freshly minted keys. */
  envelopeSalt: string | null;
}): Promise<E2eeSession> {
  const wrappingKey = await e2ee.generateDeviceWrappingKey();
  const publicKey = LOCAL_DEVICE_PUBLIC_KEY;
  const [wrappedAccountKey, wrappedSearchKey] = await Promise.all([
    e2ee.wrapSymmetricKey(accountKey, wrappingKey),
    e2ee.wrapSymmetricKey(blindIndexKey, wrappingKey),
  ]);
  const deviceId = e2ee.generateDeviceId();

  const crypto = createNativeCryptoProvider();
  if (!crypto) {
    throw new Error("Native crypto is unavailable for E2EE device export.");
  }

  const exportedPrivateKey = await crypto.subtle.exportKey("jwk", wrappingKey);
  const exportedPrivateKeyJson = JSON.stringify(exportedPrivateKey);

  assertCurrent(isCurrent);
  await withE2eeRequestTimeout(async (signal) => {
    assertCurrent(isCurrent);
    // repo-rules-allow client-api-boundary: E2EE device-registration endpoint; @workspace/calendar-client does not expose it.
    const deviceResponse = await fetch(getE2eeApiUrl(apiBaseUrl, "/device"), {
      method: "PUT",
      credentials: "omit",
      signal,
      headers: {
        "Content-Type": "application/json",
        ...getAuthHeaders(),
      },
      body: JSON.stringify({
        deviceId,
        publicKey,
        publicKeyAlgorithm: LOCAL_DEVICE_WRAP_ALGORITHM,
        wrapAlgorithm: LOCAL_DEVICE_WRAP_ALGORITHM,
        keyVersion: getAccountKeyVersion(accountKey),
      }),
    });

    if (!deviceResponse.ok) {
      throw new Error(
        `E2EE device registration returned ${deviceResponse.status}.`,
      );
    }
  });

  await withDeviceStorage(async () => {
    // The old device's salt must never vouch for the new key, even if the app dies between writes.
    assertCurrent(isCurrent);
    await writeDeviceEnvelopeSalt(null);
    assertCurrent(isCurrent);
    await rememberOwnDeviceKeys({
      deviceId,
      wrappedAccountKey,
      wrappedSearchKey,
    });
    assertCurrent(isCurrent);
    await SecureStore.setItemAsync(SECURE_STORE_KEYS.E2EE_DEVICE_ID, deviceId);
    assertCurrent(isCurrent);
    await writeChunkedSecureValue(
      SECURE_STORE_KEYS.E2EE_PRIVATE_KEY,
      exportedPrivateKeyJson,
    );
    if (envelopeSalt) {
      assertCurrent(isCurrent);
      await writeDeviceEnvelopeSalt(envelopeSalt);
    }
    assertCurrent(isCurrent);
  });

  return {
    accountKey,
    blindIndexKey,
    deviceId,
    userId,
    apiBaseUrl,
  };
}

/** This device's id when sign-out is about to forget its key pair, so its server row can go while the session lasts. */
export async function recoverableStoredDeviceId(): Promise<string | null> {
  if (!(await SecureStore.getItemAsync(SECURE_STORE_KEYS.E2EE_ENVELOPE_SALT))) {
    return null;
  }
  return SecureStore.getItemAsync(SECURE_STORE_KEYS.E2EE_DEVICE_ID);
}

/** Forgets this device's key pair only when the password envelope is known to hold its account key; otherwise it may be the only copy. */
export async function clearRecoverableStoredDevice(): Promise<void> {
  deviceStorageGeneration++;
  await withDeviceStorage(async () => {
    await SecureStore.deleteItemAsync(
      SECURE_STORE_KEYS.E2EE_EVENT_CONTENT_BOUND,
    );
    await SecureStore.deleteItemAsync(
      SECURE_STORE_KEYS.E2EE_RETAINED_CONTENT_PROGRESS,
    );
    if (
      !(await SecureStore.getItemAsync(SECURE_STORE_KEYS.E2EE_ENVELOPE_SALT))
    ) {
      return;
    }
    await Promise.all([
      SecureStore.deleteItemAsync(SECURE_STORE_KEYS.E2EE_DEVICE_ID),
      deleteChunkedSecureValue(SECURE_STORE_KEYS.E2EE_PRIVATE_KEY),
      deleteChunkedSecureValue(SECURE_STORE_KEYS.E2EE_DEVICE_KEYS),
    ]);
    await writeDeviceEnvelopeSalt(null);
  });
}

const ownDeviceKeysSchema = z.object({
  deviceId: z.string(),
  wrappedAccountKey: z.string(),
  wrappedSearchKey: z.string(),
});

type OwnDeviceKeys = z.infer<typeof ownDeviceKeysSchema>;

async function rememberOwnDeviceKeys(keys: OwnDeviceKeys): Promise<void> {
  await writeChunkedSecureValue(
    SECURE_STORE_KEYS.E2EE_DEVICE_KEYS,
    JSON.stringify(keys),
  );
}

async function readOwnDeviceKeys(
  deviceId: string,
): Promise<OwnDeviceKeys | null> {
  const raw = await readChunkedSecureValue(SECURE_STORE_KEYS.E2EE_DEVICE_KEYS);
  if (!raw) return null;
  try {
    const parsed = ownDeviceKeysSchema.safeParse(JSON.parse(raw));
    return parsed.success && parsed.data.deviceId === deviceId
      ? parsed.data
      : null;
  } catch {
    return null;
  }
}

/** Opens this device's own wrapped keys, never the server's; null when it keeps none or they no longer open, while read failures throw. */
export async function unwrapStoredDeviceKeys(
  e2ee: E2eeModule,
  privateKeyJwk: string,
  deviceId: string,
  isCurrent: () => boolean = () => true,
): Promise<{ accountKey: CryptoKey; blindIndexKey: CryptoKey } | null> {
  const own = await readOwnDeviceKeys(deviceId);
  if (!own) return null;
  assertCurrent(isCurrent);
  const crypto = createNativeCryptoProvider();
  if (!crypto) {
    throw new Error("Native crypto is unavailable for E2EE unwrap.");
  }

  const parsed: unknown = JSON.parse(privateKeyJwk);
  const jwk = z.object({ kty: z.string() }).passthrough().parse(parsed);
  const local = jwk.kty === "oct";
  const privateKey = await crypto.subtle.importKey(
    "jwk",
    jwk,
    local ? AES_GCM_ALGORITHM : { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    local ? ["encrypt", "decrypt"] : ["unwrapKey"],
  );

  const accountKey = await e2ee.unwrapAccountKey(
    own.wrappedAccountKey,
    privateKey,
  );
  const blindIndexKey = await e2ee.unwrapBlindIndexKey(
    own.wrappedSearchKey,
    privateKey,
  );
  assertCurrent(isCurrent);
  return { accountKey, blindIndexKey };
}

// TODO(crypto-maintainers): Remove after the client and rollback retirement gates in docs/post-quantum-migration.md.
export async function migratePasswordAccountKeys(
  e2ee: E2eeModule,
  apiBaseUrl: string,
  password: string,
  email: string | undefined,
  envelope: NonNullable<E2eeBootstrapResponse["passwordEnvelope"]>,
  suppliedKeys?: { accountKey: CryptoKey; blindIndexKey: CryptoKey },
  isCurrent: () => boolean = () => true,
): Promise<{
  accountKey: CryptoKey;
  blindIndexKey: CryptoKey;
  envelope: typeof envelope;
}> {
  const opened =
    suppliedKeys ??
    (await unwrapSignInPasswordEnvelope(e2ee, password, envelope));
  if (envelope.keyVersion >= 2) return { ...opened, envelope };
  if (!email) throw new Error("Sign in again before migrating encryption.");
  const enrollmentAuthKey = await e2ee.deriveAuthKey(password, email);
  const next = await e2ee.migrateAccountKey(opened.accountKey);
  const sealed = await e2ee.createPasswordEnvelope(
    next,
    opened.blindIndexKey,
    password,
  );
  assertCurrent(isCurrent);
  await calendarApiService
    .migrateAccountKeys(
      {
        expectedKdfSalt: envelope.kdfSalt,
        expectedWrappedAccountKey: envelope.wrappedAccountKey,
        passwordEnvelope: { ...sealed, enrollmentAuthKey },
      },
      { isCurrent },
    )
    .catch(async (error: unknown) => {
      assertCurrent(isCurrent);
      const latest = await fetchE2eeBootstrap(apiBaseUrl);
      assertCurrent(isCurrent);
      if (!latest?.passwordEnvelope || latest.passwordEnvelope.keyVersion < 2)
        throw error;
    });
  assertCurrent(isCurrent);
  const latest = await fetchE2eeBootstrap(apiBaseUrl);
  if (!latest?.passwordEnvelope || latest.passwordEnvelope.keyVersion < 2) {
    throw new Error("Encryption migration was not confirmed.");
  }
  assertCurrent(isCurrent);
  const keys = await unwrapSignInPasswordEnvelope(
    e2ee,
    password,
    latest.passwordEnvelope,
  );
  return { ...keys, envelope: latest.passwordEnvelope };
}

export async function putPasswordEnvelope({
  e2ee,
  session,
  apiBaseUrl,
  password,
  isCurrent = () => true,
  createOnly = true,
  enrollmentEmail,
  expected,
}: {
  e2ee: E2eeModule;
  session: E2eeSession;
  apiBaseUrl: string;
  password: string;
  isCurrent?: () => boolean;
  createOnly?: boolean;
  /** The address the sign-in password belongs to, so a first envelope proves it is wrapped with that password. */
  enrollmentEmail?: string;
  expected?: { kdfSalt: string; wrappedAccountKey: string };
}): Promise<{
  accountKey: CryptoKey;
  blindIndexKey: CryptoKey;
  envelope: NonNullable<E2eeBootstrapResponse["passwordEnvelope"]>;
}> {
  await uploadPasswordEnvelope(
    apiBaseUrl,
    {
      ...(await e2ee.createPasswordEnvelope(
        session.accountKey,
        session.blindIndexKey,
        password,
      )),
      createOnly,
      ...(expected ? { expectedKdfSalt: expected.kdfSalt, expectedWrappedAccountKey: expected.wrappedAccountKey } : {}),
      ...(createOnly && enrollmentEmail
        ? {
            enrollmentAuthKey: await e2ee.deriveAuthKey(
              password,
              enrollmentEmail,
            ),
          }
        : {}),
    },
    isCurrent,
  );
  const latest = await fetchE2eeBootstrap(apiBaseUrl);
  assertCurrent(isCurrent);
  if (!latest?.passwordEnvelope)
    throw new Error("Encryption enrollment was not confirmed.");
  const keys = await unwrapSignInPasswordEnvelope(
    e2ee,
    password,
    latest.passwordEnvelope,
  );
  if (
    !(await accountKeyRingCovers(e2ee, session.accountKey, keys.accountKey))
  ) {
    await rememberDeviceEnvelopeSalt(null, isCurrent);
    throw new AccountKeyRecoveryError();
  }
  assertCurrent(isCurrent);
  await rememberDeviceEnvelopeSalt(latest.passwordEnvelope.kdfSalt, isCurrent);
  return { ...keys, envelope: latest.passwordEnvelope };
}

/** Stores an envelope already wrapped with the password, and remembers its salt as this device's. */
export async function uploadPasswordEnvelope(
  apiBaseUrl: string,
  envelope: PasswordEnvelopeRequest,
  isCurrent: () => boolean = () => true,
): Promise<void> {
  assertCurrent(isCurrent);
  await withE2eeRequestTimeout(async (signal) => {
    assertCurrent(isCurrent);
    // repo-rules-allow client-api-boundary: E2EE password-envelope endpoint; @workspace/calendar-client does not expose it.
    const response = await fetch(getE2eeApiUrl(apiBaseUrl, "/password"), {
      method: "PUT",
      credentials: "omit",
      signal,
      headers: {
        "Content-Type": "application/json",
        ...getAuthHeaders(),
      },
      body: JSON.stringify(envelope),
    });

    if (!response.ok) {
      throw new Error(
        `E2EE password registration returned ${response.status}.`,
      );
    }
  });
  if (envelope.createOnly) return;
  await withDeviceStorage(async () => {
    assertCurrent(isCurrent);
    await writeDeviceEnvelopeSalt(envelope.kdfSalt);
  });
}

export function createNativeE2eeProvider({
  getSession,
  getPendingBootstrap,
  getModule,
}: {
  getSession: () => E2eeSession | null;
  getPendingBootstrap: () => Promise<void> | null;
  getModule: () => Promise<E2eeModule | null>;
}): IE2eeProvider {
  const waitForSession = async (): Promise<E2eeSession | null> => {
    const pendingBootstrap = getPendingBootstrap();
    if (pendingBootstrap && !getSession()) {
      await pendingBootstrap;
    }
    return getSession();
  };

  const encryptWith = async <T>(
    kind: string,
    encrypt: (e2ee: E2eeModule, session: E2eeSession) => Promise<T>,
    withoutSession: () => T,
  ): Promise<T> => {
    try {
      const session = await waitForSession();
      const e2ee = session ? await getModule() : null;
      return session && e2ee ? await encrypt(e2ee, session) : withoutSession();
    } catch (error) {
      log.error(`Failed to encrypt ${kind}:`, error);
      throw error;
    }
  };

  let boundUserId: Promise<string | null> | null = null;
  const refusesUnboundContent = async (
    session: E2eeSession,
  ): Promise<boolean> => {
    boundUserId ??= SecureStore.getItemAsync(
      SECURE_STORE_KEYS.E2EE_EVENT_CONTENT_BOUND,
    ).catch(() => null);
    return (await boundUserId) === session.userId;
  };

  const provider: IE2eeProvider = {
    async attachEventEncryptionShadow<
      T extends CreateEventRequest | UpdateEventRequest,
    >(request: T, eventId: string): Promise<EventWireRequest<T>> {
      return encryptWith(
        "event",
        (e2ee, session) =>
          encryptEventContentRequest(e2ee, session, request, eventId),
        () => withoutPlaintextEventContent(request),
      );
    },

    async markEventContentBound(): Promise<void> {
      const session = await waitForSession();
      if (!session || (await refusesUnboundContent(session))) return;
      boundUserId = Promise.resolve(session.userId);
      await SecureStore.setItemAsync(
        SECURE_STORE_KEYS.E2EE_EVENT_CONTENT_BOUND,
        session.userId,
      );
    },

    async refusesUnboundContent(): Promise<boolean> {
      const session = await waitForSession();
      return session ? refusesUnboundContent(session) : false;
    },

    async attachCalendarEncryptionShadow<
      T extends CreateCalendarRequest | UpdateCalendarRequest,
    >(request: T): Promise<NameWireRequest<T>> {
      return encryptWith(
        "calendar",
        (e2ee, session) =>
          encryptNameRequest(e2ee, session, "calendar", request),
        () => withoutPlaintextName(request),
      );
    },

    async attachCategoryEncryptionShadow<
      T extends CreateCategoryRequest | UpdateCategoryRequest,
    >(request: T): Promise<NameWireRequest<T>> {
      return encryptWith(
        "category",
        (e2ee, session) =>
          encryptNameRequest(e2ee, session, "category", request),
        () => withoutPlaintextName(request),
      );
    },

    async hydrateEncryptedCalendar(calendar: Calendar): Promise<Calendar> {
      if (!calendar.encryptedName) {
        return calendar;
      }

      const session = await waitForSession();
      const e2ee = session ? await getModule() : null;
      return hydrateEncryptedName(e2ee, session, "calendar", calendar);
    },

    async hydrateEncryptedCategory(
      category: EventCategory,
    ): Promise<EventCategory> {
      if (!category.encryptedName) {
        return category;
      }

      const session = await waitForSession();
      const e2ee = session ? await getModule() : null;
      return hydrateEncryptedName(e2ee, session, "category", category);
    },

    async hasActiveSession(): Promise<boolean> {
      return (await waitForSession()) !== null;
    },

    async captureSessionGuard(): Promise<() => boolean> {
      const generation = deviceStorageGeneration;
      const session = await waitForSession();
      if (session) progressSessionCurrent(session, generation);
      return () =>
        getSession() === session && progressSessionCurrent(session, generation);
    },

    async readRetainedContentProgress(
      isCurrent: () => boolean,
    ): Promise<string | null> {
      const generation = deviceStorageGeneration;
      const session = await waitForSession();
      if (!session) throw new Error("Account session changed.");
      const current = () =>
        isCurrent() &&
        getSession() === session &&
        progressSessionCurrent(session, generation);
      return withDeviceStorage(async () => {
        assertCurrent(current);
        const encrypted = await readRetainedProgressFor(session);
        assertCurrent(current);
        return encrypted;
      });
    },

    async compareAndReplaceRetainedContentProgress(
      expected: string | null,
      encrypted: string,
      isCurrent: () => boolean,
    ): Promise<boolean> {
      const generation = deviceStorageGeneration;
      const session = await waitForSession();
      if (!session) throw new Error("Account session changed.");
      const current = () =>
        isCurrent() &&
        getSession() === session &&
        progressSessionCurrent(session, generation);
      return withDeviceStorage(async () => {
        assertCurrent(current);
        const stored = await readRetainedProgressFor(session);
        assertCurrent(current);
        if (stored !== expected) return false;
        const value = retainedProgressSchema.parse({
          userId: session.userId,
          deviceId: session.deviceId,
          encrypted,
        });
        await SecureStore.setItemAsync(
          SECURE_STORE_KEYS.E2EE_RETAINED_CONTENT_PROGRESS,
          JSON.stringify(value),
        );
        assertCurrent(current);
        return true;
      });
    },

    async hydrateEncryptedEvent(event: CalendarEvent): Promise<CalendarEvent> {
      const session = event.encryptedContent ? await waitForSession() : null;
      const e2ee = session ? await getModule().catch(() => null) : null;
      return openEncryptedEvent(
        e2ee,
        session,
        event,
        session ? await refusesUnboundContent(session) : false,
      );
    },

    async hydrateEncryptedEvents(
      events: CalendarEvent[],
    ): Promise<CalendarEvent[]> {
      return Promise.all(
        events.map((event) => provider.hydrateEncryptedEvent(event)),
      );
    },

    async createBlindIndexTokens(value: string): Promise<string[]> {
      const session = getSession();
      if (!session) {
        return [];
      }

      try {
        const e2ee = await getModule();
        if (!e2ee) {
          return [];
        }

        return e2ee.createBlindIndexTokens(session.blindIndexKey, value);
      } catch {
        return [];
      }
    },

    async encryptJson(value: unknown, aad: string): Promise<string> {
      return encryptWith(
        "settings",
        async (e2ee, session) =>
          JSON.stringify(
            await e2ee.encryptJsonPayload(session.accountKey, value, aad),
          ),
        () => {
          throw new Error("Encrypted data is not unlocked on this device.");
        },
      );
    },

    async decryptJson(encrypted: string, aad: string): Promise<unknown> {
      const session = await waitForSession();
      const e2ee = session ? await getModule() : null;
      const payload = parseEncryptedJsonPayload(encrypted);
      if (!session || !e2ee || !payload) {
        return null;
      }
      return e2ee
        .decryptJsonPayload<unknown>(session.accountKey, payload, aad)
        .catch(() => null);
    },

    async createSharedKey(): Promise<Uint8Array> {
      const e2ee = await getModule();
      if (!e2ee)
        throw new Error("Encrypted data is not unlocked on this device.");
      return e2ee.generateSharedKey();
    },

    async encryptJsonWithKey(
      key: Uint8Array,
      value: unknown,
      aad: string,
    ): Promise<string> {
      const e2ee = await getModule();
      if (!e2ee)
        throw new Error("Encrypted data is not unlocked on this device.");
      return JSON.stringify(
        await e2ee.encryptJsonPayload(
          await e2ee.importSharedKey(key),
          value,
          aad,
        ),
      );
    },

    async decryptJsonWithKey(
      key: Uint8Array,
      encrypted: string,
      aad: string,
    ): Promise<unknown> {
      const e2ee = await getModule();
      const payload = parseEncryptedJsonPayload(encrypted);
      if (!e2ee || !payload) return null;
      return e2ee
        .importSharedKey(key)
        .then((shared) =>
          e2ee.decryptJsonPayload<unknown>(shared, payload, aad),
        )
        .catch(() => null);
    },

    async resealNotificationValue(
      eventId: string,
      kind: "title" | "lead",
      encrypted: string,
    ): Promise<string | null> {
      const session = await waitForSession();
      const generation = deviceStorageGeneration;
      if (!session) return null;
      const sealed = await resealNotificationValue(
        createNativeCryptoProvider(),
        session.accountKey,
        eventId,
        kind,
        encrypted,
      );
      return getSession() === session &&
        progressSessionCurrent(session, generation)
        ? sealed
        : null;
    },

    async encryptNotificationLead(
      eventId: string,
      minutesBefore: number,
    ): Promise<string | undefined> {
      const session = await waitForSession();
      return session
        ? encryptReminderLead(session.accountKey, eventId, minutesBefore)
        : undefined;
    },

    async encryptNotificationTitle(
      eventId: string,
      title: string,
    ): Promise<string | undefined> {
      const session = await waitForSession();
      const sealed = session
        ? await encryptReminderTitle(session.accountKey, eventId, title)
        : null;
      return sealed ?? undefined;
    },
  };
  return provider;
}
