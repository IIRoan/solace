import React, {
  createContext,
  use,
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  createE2eeModule,
  accountKeyRingCovers,
  AccountKeyRecoveryError,
  getAccountKeyVersion,
  registerAccountKeyRing,
  lockWithoutDeviceKeys,
  resolveDeviceEnvelopeSalt,
  shouldUpgradePasswordEnvelope,
  unwrapSignInPasswordEnvelope,
  type E2eeLock,
  type E2eeModule,
  type E2eeProvider as IE2eeProvider,
  type PasswordEnvelopeInput,
  type PasswordEnvelopePayload,
} from "@workspace/e2ee";
import {
  createNativeCryptoProvider,
  nativeArgon2id,
} from "../lib/native-crypto-provider";
import {
  createNativeE2eeProvider,
  fetchE2eeBootstrap,
  migratePasswordAccountKeys,
  putPasswordEnvelope,
  readStoredDevice,
  registerDeviceForSession,
  rememberDeviceEnvelopeSalt,
  unwrapStoredDeviceKeys,
  uploadPasswordEnvelope as uploadPasswordEnvelopeToApi,
  type E2eeSession,
} from "../lib/native-e2ee-provider";
import { calendarApiService } from "../lib/api";
import type { PasswordEnvelopeRequest } from "@workspace/calendar-client";
import { createLogger } from "@workspace/logger";
import { useAuth } from "./AuthProvider";
import { setActiveE2eeSession } from "../lib/e2ee-session";

const log = createLogger("native:e2ee");

/** Rewraps an envelope weaker than a new one with the sign-in password, once it is known to hold this session's key. */
async function upgradePasswordEnvelope(input: {
  envelope: PasswordEnvelopeInput | null;
  deviceEnvelopeSalt: string | null | undefined;
  password: string | null;
  userId: string;
  store: (password: string) => Promise<void>;
}): Promise<void> {
  if (!input.password || !shouldUpgradePasswordEnvelope(input)) return;
  await input.store(input.password).catch((error: unknown) => {
    log.warn("Failed to rewrap the E2EE password envelope", {
      userId: input.userId,
      error,
    });
  });
}

export interface E2eeContextValue {
  isReady: boolean;
  isEnabled: boolean;
  provider: IE2eeProvider;
  /** Resolves to a lock when this device cannot open the account key, else null. */
  bootstrap: (
    userId: string,
    apiBaseUrl: string,
    email?: string,
  ) => Promise<E2eeLock | null>;
  /** Wraps the active session's keys to a new sign-in password, once a startup unlock has finished; throws without an unlocked session. */
  createPasswordEnvelope: (
    password: string,
  ) => Promise<PasswordEnvelopePayload>;
  /** Stores an envelope a password change could not, when the API predates storing it with the change. */
  uploadPasswordEnvelope: (envelope: PasswordEnvelopeRequest) => Promise<void>;
  clearSession: () => void;
  runWithAccountKey: <T>(
    fn: (
      accountKey: CryptoKey,
      e2ee: E2eeModule,
      blindIndexKey: CryptoKey,
    ) => Promise<T>,
  ) => Promise<T | null>;
}

const E2eeContext = createContext<E2eeContextValue | null>(null);

export function E2eeProvider({
  children,
}: {
  children: React.ReactNode;
}): React.ReactNode {
  const { clearPendingAuthPassword, peekPendingAuthPassword } = useAuth();

  const [isReady, setIsReady] = useState(false);
  const [isEnabled, setIsEnabled] = useState(false);

  const sessionRef = useRef<E2eeSession | null>(null);
  const moduleRef = useRef<E2eeModule | null>(null);
  const bootstrapGenerationRef = useRef(0);
  const pendingBootstrapRef = useRef<Promise<void> | null>(null);
  const resolvePendingBootstrapRef = useRef<(() => void) | null>(null);

  const beginPendingBootstrap = useCallback(() => {
    resolvePendingBootstrapRef.current?.();
    pendingBootstrapRef.current = new Promise((resolve) => {
      resolvePendingBootstrapRef.current = resolve;
    });
  }, []);

  const finishPendingBootstrap = useCallback(() => {
    resolvePendingBootstrapRef.current?.();
    resolvePendingBootstrapRef.current = null;
    pendingBootstrapRef.current = null;
  }, []);

  const getModule = useCallback(async (): Promise<E2eeModule | null> => {
    if (moduleRef.current) {
      return moduleRef.current;
    }

    const crypto = createNativeCryptoProvider();
    if (!crypto) {
      return null;
    }

    moduleRef.current = createE2eeModule(crypto, { argon2id: nativeArgon2id });
    return moduleRef.current;
  }, []);

  const storePasswordEnvelopeForActiveSession = useCallback(
    async ({
      e2ee,
      session,
      password,
      isStale,
      createOnly = true,
      enrollmentEmail,
      expected,
    }: {
      e2ee: E2eeModule;
      session: E2eeSession;
      password: string;
      isStale: () => boolean;
      createOnly?: boolean;
      enrollmentEmail?: string;
      expected?: { kdfSalt: string; wrappedAccountKey: string };
    }) => {
      if (isStale() || sessionRef.current !== session) return;
      const stored = await putPasswordEnvelope({
        e2ee,
        session,
        apiBaseUrl: session.apiBaseUrl,
        password,
        createOnly,
        enrollmentEmail,
        expected,
        isCurrent: () => sessionRef.current === session,
      });
      if (sessionRef.current !== session) return;
      if (
        getAccountKeyVersion(stored.accountKey) >
        getAccountKeyVersion(session.accountKey)
      ) {
        const next = await registerDeviceForSession({
          e2ee,
          userId: session.userId,
          apiBaseUrl: session.apiBaseUrl,
          ...stored,
          envelopeSalt: stored.envelope.kdfSalt,
          isCurrent: () => sessionRef.current === session,
        });
        if (sessionRef.current !== session) return;
        sessionRef.current = next;
        setActiveE2eeSession(next);
      }

      clearPendingAuthPassword();
      log.info("Stored native E2EE password envelope for active session");
    },
    [clearPendingAuthPassword],
  );

  const bootstrap = useCallback(
    async (
      userId: string,
      apiBaseUrl: string,
      email?: string,
    ): Promise<E2eeLock | null> => {
      const generation = bootstrapGenerationRef.current + 1;
      bootstrapGenerationRef.current = generation;
      const isStale = () => bootstrapGenerationRef.current !== generation;

      sessionRef.current = null;
      setActiveE2eeSession(null);
      setIsEnabled(false);
      setIsReady(false);
      beginPendingBootstrap();

      try {
        const e2ee = await getModule();

        if (!e2ee) {
          throw new Error("Encryption is unavailable in the current runtime.");
        }

        const bootstrapData = await fetchE2eeBootstrap(apiBaseUrl);

        if (!bootstrapData) {
          await rememberDeviceEnvelopeSalt(null, () => !isStale());
          return isStale() ? null : "sign-in-again";
        }

        if (isStale()) {
          return null;
        }

        setIsEnabled(true);

        const { existingDevice, localDeviceKeys, privateKeyJwk, envelopeSalt } =
          await readStoredDevice(bootstrapData, () => !isStale());
        const deviceRecord = existingDevice ?? localDeviceKeys;
        if (privateKeyJwk && !deviceRecord) {
          await rememberDeviceEnvelopeSalt(null, () => !isStale());
          return isStale() ? null : "recovery-needed";
        }

        let envelope = bootstrapData.passwordEnvelope;
        const signInPassword = peekPendingAuthPassword();
        const passwordKeys =
          !existingDevice && !localDeviceKeys && envelope && signInPassword
            ? await unwrapSignInPasswordEnvelope(
                e2ee,
                signInPassword,
                envelope,
              ).catch(() => null)
            : null;
        const migrated =
          passwordKeys && envelope && signInPassword && envelope.keyVersion < 2
            ? await migratePasswordAccountKeys(
                e2ee,
                apiBaseUrl,
                signInPassword,
                email,
                envelope,
                passwordKeys,
                () => !isStale(),
              )
            : null;
        if (migrated) envelope = migrated.envelope;

        const deviceKeys =
          !migrated && deviceRecord && privateKeyJwk
            ? await unwrapStoredDeviceKeys(
                e2ee,
                privateKeyJwk,
                deviceRecord.deviceId,
                () => !isStale(),
              ).catch((error: unknown) => {
                if (isStale()) return null;
                log.warn("Stored E2EE device key no longer opens", {
                  errorName: error instanceof Error ? error.name : typeof error,
                });
                return null;
              })
            : null;
        // A stored key that no longer opens counts as no key; its server row goes only when the envelope is known to hold it.
        if (
          existingDevice &&
          privateKeyJwk &&
          !deviceKeys &&
          envelopeSalt &&
          envelopeSalt === bootstrapData.passwordEnvelope?.kdfSalt
        ) {
          calendarApiService
            .deleteE2eeDevice(existingDevice.deviceId)
            .catch(() => undefined);
        }

        if (
          deviceKeys &&
          envelope &&
          getAccountKeyVersion(deviceKeys.accountKey) !== envelope.keyVersion
        ) {
          await rememberDeviceEnvelopeSalt(null, () => !isStale());
          if (isStale()) return null;
        }

        const retainsDeviceKeys = async (
          remoteKey: CryptoKey,
        ): Promise<boolean> => {
          if (
            !deviceKeys ||
            (await accountKeyRingCovers(e2ee, deviceKeys.accountKey, remoteKey))
          )
            return true;
          if (isStale()) return false;
          await rememberDeviceEnvelopeSalt(null, () => !isStale());
          if (!isStale()) {
            sessionRef.current = null;
            setActiveE2eeSession(null);
          }
          return false;
        };

        if (
          existingDevice &&
          deviceKeys &&
          getAccountKeyVersion(deviceKeys.accountKey) >=
            (envelope?.keyVersion ?? 1)
        ) {
          // Only the sign-in password moves an account off its first key, and only when the envelope is known to hold this device's key.
          if (
            envelope?.keyVersion === 1 &&
            !signInPassword &&
            envelopeSalt === envelope.kdfSalt
          )
            return isStale() ? null : "upgrade-required";
          const { accountKey, blindIndexKey } = deviceKeys;

          if (isStale()) {
            return null;
          }

          const session: E2eeSession = {
            accountKey,
            blindIndexKey,
            deviceId: existingDevice.deviceId,
            userId,
            apiBaseUrl,
          };
          sessionRef.current = session;
          setActiveE2eeSession(session);
          const pendingPassword = signInPassword;
          // Keys minted while another key's envelope existed must survive sign-out, so a changed envelope is checked again.
          let verifiedSalt = await resolveDeviceEnvelopeSalt(e2ee, {
            storedSalt:
              getAccountKeyVersion(accountKey) === envelope?.keyVersion
                ? envelopeSalt
                : null,
            envelope: bootstrapData.passwordEnvelope,
            password: pendingPassword,
            accountKey,
          })
            .then(async (salt) => {
              if (salt !== envelopeSalt)
                await rememberDeviceEnvelopeSalt(salt, () => !isStale());
              return salt;
            })
            .catch((error: unknown) => {
              log.warn("Failed to check the device key against the envelope", {
                error,
              });
              return null;
            });
          if (isStale()) return null;
          if (
            envelope?.keyVersion === 1 &&
            pendingPassword &&
            verifiedSalt === envelope.kdfSalt
          ) {
            const upgraded = await migratePasswordAccountKeys(
              e2ee,
              apiBaseUrl,
              pendingPassword,
              email,
              envelope,
              undefined,
              () => !isStale(),
            );
            if (!(await retainsDeviceKeys(upgraded.accountKey)))
              return isStale() ? null : "recovery-needed";
            if (
              getAccountKeyVersion(upgraded.accountKey) >
              getAccountKeyVersion(accountKey)
            ) {
              const upgradedSession = await registerDeviceForSession({
                isCurrent: () => !isStale(),
                e2ee,
                userId,
                apiBaseUrl,
                accountKey: upgraded.accountKey,
                blindIndexKey: upgraded.blindIndexKey,
                envelopeSalt: upgraded.envelope.kdfSalt,
              });
              if (isStale()) return null;
              sessionRef.current = upgradedSession;
              setActiveE2eeSession(upgradedSession);
            }
            envelope = upgraded.envelope;
            verifiedSalt = upgraded.envelope.kdfSalt;
          }
          if (isStale()) {
            return null;
          }
          await upgradePasswordEnvelope({
            envelope,
            deviceEnvelopeSalt: verifiedSalt,
            password: pendingPassword,
            userId,
            store: (password) =>
              storePasswordEnvelopeForActiveSession({
                e2ee,
                session,
                password,
                isStale,
                createOnly: false,
                expected: envelope ?? undefined,
              }),
          });
          // An account whose first envelope write failed gets another try whenever the sign-in password is at hand.
          if (!bootstrapData.passwordEnvelope && pendingPassword) {
            await storePasswordEnvelopeForActiveSession({
              e2ee,
              session,
              password: pendingPassword,
              isStale,
              enrollmentEmail: email,
            }).catch((error: unknown) => {
              if (error instanceof AccountKeyRecoveryError) throw error;
              log.warn("Failed to store the missing E2EE password envelope", {
                error,
              });
            });
          }
          if (isStale()) {
            return null;
          }
          clearPendingAuthPassword();
          log.info("Restored native E2EE session from existing device");
          return null;
        }

        const pendingPassword = signInPassword;

        if (isStale()) {
          return null;
        }

        // The envelope holds the real account key and only the sign-in password opens it, so nothing here mints keys.
        let keys =
          migrated ??
          passwordKeys ??
          (envelope && pendingPassword
            ? await unwrapSignInPasswordEnvelope(
                e2ee,
                pendingPassword,
                envelope,
              ).catch(() => null)
            : null);
        // Without usable keys here, a recovery kit holding the account's keys is the way back; no device may mint replacements first.
        if (bootstrapData.recoveryKitRequired)
          return isStale() ? null : "recovery-needed";
        const lock = lockWithoutDeviceKeys({
          hasEnvelope: Boolean(envelope),
          hasOtherDevices: bootstrapData.devices.length > 0,
          password: pendingPassword ? "sign-in" : "none",
          opened: Boolean(keys),
        });
        if (lock) {
          log.warn("This device cannot open the account key", { lock });
          return isStale() ? null : lock;
        }

        if (envelope && keys) {
          if (!(await retainsDeviceKeys(keys.accountKey)))
            return isStale() ? null : "recovery-needed";
          if (envelope.keyVersion < 2 && pendingPassword) {
            const upgraded = await migratePasswordAccountKeys(
              e2ee,
              apiBaseUrl,
              pendingPassword,
              email,
              envelope,
              keys,
              () => !isStale(),
            );
            if (!(await retainsDeviceKeys(upgraded.accountKey)))
              return isStale() ? null : "recovery-needed";
            keys = upgraded;
            envelope = upgraded.envelope;
          }
          const nextSession = await registerDeviceForSession({
            isCurrent: () => !isStale(),
            e2ee,
            userId,
            apiBaseUrl,
            ...keys,
            envelopeSalt: envelope.kdfSalt,
          });

          if (isStale()) {
            return null;
          }

          sessionRef.current = nextSession;
          setActiveE2eeSession(nextSession);
          await upgradePasswordEnvelope({
            envelope,
            deviceEnvelopeSalt: envelope.kdfSalt,
            password: pendingPassword,
            userId,
            store: (password) =>
              storePasswordEnvelopeForActiveSession({
                e2ee,
                session: nextSession,
                createOnly: false,
                expected: envelope ?? undefined,
                password,
                isStale,
              }),
          });
          if (isStale()) {
            return null;
          }
          clearPendingAuthPassword();
          log.info("Unlocked native E2EE with pending auth password");
          return null;
        }

        if (deviceKeys) {
          if (isStale()) return null;
          await rememberDeviceEnvelopeSalt(null, () => !isStale());
          return isStale() ? null : "recovery-needed";
        }
        let accountKey = await e2ee.generateAccountKey();
        let blindIndexKey = await e2ee.generateBlindIndexKey();
        registerAccountKeyRing(accountKey, []);
        // The envelope goes up before the first device, so an interrupted start never leaves keys no sign-in can open.
        const firstEnvelope = pendingPassword
          ? await e2ee.createPasswordEnvelope(
              accountKey,
              blindIndexKey,
              pendingPassword,
            )
          : null;
        let enrollmentSalt: string | null = null;
        if (firstEnvelope) {
          await uploadPasswordEnvelopeToApi(
            apiBaseUrl,
            {
              ...firstEnvelope,
              createOnly: true,
              ...(email && pendingPassword
                ? {
                    enrollmentAuthKey: await e2ee.deriveAuthKey(
                      pendingPassword,
                      email,
                    ),
                  }
                : {}),
            },
            () => !isStale(),
          );
          const committed = await fetchE2eeBootstrap(apiBaseUrl);
          if (isStale()) return null;
          if (!committed?.passwordEnvelope || !pendingPassword)
            throw new Error("Encryption enrollment was not confirmed.");
          const committedKeys = await migratePasswordAccountKeys(
            e2ee,
            apiBaseUrl,
            pendingPassword,
            email,
            committed.passwordEnvelope,
            undefined,
            () => !isStale(),
          );
          accountKey = committedKeys.accountKey;
          blindIndexKey = committedKeys.blindIndexKey;
          enrollmentSalt = committedKeys.envelope.kdfSalt;
        }
        const nextSession = await registerDeviceForSession({
          isCurrent: () => !isStale(),
          e2ee,
          userId,
          apiBaseUrl,
          accountKey,
          blindIndexKey,
          envelopeSalt: enrollmentSalt,
        });

        if (isStale()) {
          return null;
        }

        sessionRef.current = nextSession;
        setActiveE2eeSession(nextSession);
        clearPendingAuthPassword();
        return null;
      } catch (error: unknown) {
        if (isStale()) return null;
        if (!(error instanceof AccountKeyRecoveryError)) throw error;
        sessionRef.current = null;
        setActiveE2eeSession(null);
        return "recovery-needed";
      } finally {
        if (!isStale()) {
          finishPendingBootstrap();
          setIsReady(sessionRef.current !== null);
        }
      }
    },
    [
      peekPendingAuthPassword,
      clearPendingAuthPassword,
      getModule,
      storePasswordEnvelopeForActiveSession,
      beginPendingBootstrap,
      finishPendingBootstrap,
    ],
  );

  const clearSession = useCallback(() => {
    bootstrapGenerationRef.current += 1;
    sessionRef.current = null;
    setActiveE2eeSession(null);
    finishPendingBootstrap();
    setIsEnabled(false);
    setIsReady(false);
    clearPendingAuthPassword();
  }, [clearPendingAuthPassword, finishPendingBootstrap]);

  const createPasswordEnvelope = useCallback(
    async (password: string) => {
      if (pendingBootstrapRef.current) {
        await pendingBootstrapRef.current;
      }
      const session = sessionRef.current;
      const e2ee = await getModule();
      if (!session || !e2ee) {
        throw new Error("Your encrypted data is not unlocked on this device.");
      }
      return e2ee.createPasswordEnvelope(
        session.accountKey,
        session.blindIndexKey,
        password,
      );
    },
    [getModule],
  );

  const uploadPasswordEnvelope = useCallback(
    async (envelope: PasswordEnvelopeRequest) => {
      const session = sessionRef.current;
      if (!session) {
        throw new Error("Your encrypted data is not unlocked on this device.");
      }
      await uploadPasswordEnvelopeToApi(session.apiBaseUrl, envelope);
    },
    [],
  );

  const provider = useMemo<IE2eeProvider>(
    () =>
      createNativeE2eeProvider({
        getSession: () => sessionRef.current,
        getPendingBootstrap: () => pendingBootstrapRef.current,
        getModule,
      }),
    [getModule],
  );

  const runWithAccountKey = useCallback(
    async <T,>(
      fn: (
        accountKey: CryptoKey,
        e2ee: E2eeModule,
        blindIndexKey: CryptoKey,
      ) => Promise<T>,
    ): Promise<T | null> => {
      if (pendingBootstrapRef.current) {
        await pendingBootstrapRef.current;
      }
      const session = sessionRef.current;
      const e2ee = await getModule();
      if (!session || !e2ee) {
        return null;
      }

      return fn(session.accountKey, e2ee, session.blindIndexKey);
    },
    [getModule],
  );

  const value = useMemo<E2eeContextValue>(
    () => ({
      isReady,
      isEnabled,
      provider,
      bootstrap,
      createPasswordEnvelope,
      uploadPasswordEnvelope,
      clearSession,
      runWithAccountKey,
    }),
    [
      bootstrap,
      clearSession,
      createPasswordEnvelope,
      uploadPasswordEnvelope,
      isEnabled,
      isReady,
      provider,
      runWithAccountKey,
    ],
  );

  return <E2eeContext.Provider value={value}>{children}</E2eeContext.Provider>;
}

export function useE2ee(): E2eeContextValue {
  const ctx = use(E2eeContext);
  if (!ctx) {
    throw new Error("useE2ee must be used within an E2eeProvider");
  }
  return ctx;
}
