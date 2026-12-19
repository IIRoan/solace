import { getAccountKeyVersion } from "@workspace/e2ee";
import {
  assertMailSetupKey,
  MAIL_PQ_VAULT_WRAP_ALGORITHM,
  MAIL_PQ_SIGNED_VAULT_VERSION,
} from "@workspace/calendar-core/mail-key-rotation";
import { ARGON2ID_DEFAULTS } from "@workspace/calendar-core/crypto-policy";
import { authClient } from "@/lib/auth-client";
import { getEncryptionSession } from "@/lib/e2ee-payloads";
import { getActiveE2eeSession } from "@/lib/e2ee-session";
import { mailDemoApiService } from "./api-service";
import type { MailSignupResponse, UserKeyVault } from "./types";
import { createEncryptedMailVault } from "./vault-crypto";
import { putStoredMailVault } from "./vault-storage";
import { mailCryptoWorkerClient } from "./worker-client";
import { generateVaultSecret, wrapVaultSecret } from "./vault-secret";

const SESSION_RETRY_DELAYS_MS = [0, 75, 150, 300, 500] as const;
const BOOTSTRAP_RETRY_DELAYS_MS = [0, 150, 300] as const;

function normalizeOptionalText(value?: string | null): string | null {
  const normalized = value?.trim() || "";
  return normalized.length > 0 ? normalized : null;
}

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

function getErrorStatusCode(error: unknown): number | null {
  const statusCode =
    typeof error === "object" && error !== null && "statusCode" in error
      ? (error as { statusCode?: unknown }).statusCode
      : null;

  return typeof statusCode === "number" ? statusCode : null;
}

function isAuthError(error: unknown): boolean {
  const statusCode = getErrorStatusCode(error);

  return statusCode === 401 || statusCode === 403;
}

function isRetryableBootstrapError(error: unknown): boolean {
  const statusCode = getErrorStatusCode(error);

  return (
    statusCode === 401 ||
    statusCode === 403 ||
    statusCode === 429 ||
    statusCode === 500 ||
    statusCode === 502 ||
    statusCode === 503 ||
    statusCode === 504
  );
}

async function waitForAuthenticatedUser(input: {
  userId?: string;
  email: string;
  displayName?: string | null;
}): Promise<{ userId: string; email: string; displayName: string | null }> {
  if (input.userId) {
    return {
      userId: input.userId,
      email: normalizeEmail(input.email),
      displayName: normalizeOptionalText(input.displayName),
    };
  }

  for (const delayMs of SESSION_RETRY_DELAYS_MS) {
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }

    const sessionResult = await authClient.getSession();
    const user = sessionResult?.data?.user;

    if (user?.id && user?.email) {
      return {
        userId: user.id,
        email: normalizeEmail(user.email),
        displayName:
          normalizeOptionalText(user.name) ??
          normalizeOptionalText(input.displayName),
      };
    }
  }

  throw new Error(
    "Your account was created, but the authenticated session was not ready for mailbox setup.",
  );
}

/** Provisions the mailbox and seals its vault to the account key in one step. */
export async function bootstrapMailboxForAccount(input: {
  email: string;
  displayName?: string | null;
  userId?: string;
}): Promise<{ mailbox: MailSignupResponse; vaultSecret: string }> {
  const authenticatedUser = await waitForAuthenticatedUser(input);

  const encryptionSession = await getEncryptionSession();
  if (encryptionSession?.userId !== authenticatedUser.userId) {
    throw new Error(
      "Mailbox setup needs your encryption keys unlocked on this device. Sign in again, then retry.",
    );
  }
  // A new mailbox is never created for another account than the one whose key sealed its secret.
  const assertCurrent = () => {
    if (getActiveE2eeSession() !== encryptionSession)
      throw new Error("Your account changed during mailbox setup. Try again.");
  };
  assertMailSetupKey(getAccountKeyVersion(encryptionSession.accountKey));
  const vaultVersion = MAIL_PQ_SIGNED_VAULT_VERSION;
  const vaultSecret = generateVaultSecret();
  const wrappedSecret = await wrapVaultSecret(vaultSecret);
  if (!wrappedSecret) {
    throw new Error(
      "Mailbox setup needs your encryption keys unlocked on this device. Sign in again, then retry.",
    );
  }

  const createdAt = new Date().toISOString();
  const generated = await mailCryptoWorkerClient.generateKeyPair({
    name: authenticatedUser.displayName || authenticatedUser.email,
    email: authenticatedUser.email,
    privateKeyPassphrase: vaultSecret,
  });
  const vault: UserKeyVault = {
    userId: authenticatedUser.userId,
    email: authenticatedUser.email,
    publicKeyArmored: generated.publicKeyArmored,
    publicKeyFingerprint: generated.fingerprint,
    encryptedPrivateKeyArmored: generated.privateKeyArmored,
    kdf: "argon2id",
    kdfParams: {
      saltB64: "",
      memoryKiB: ARGON2ID_DEFAULTS.memoryKiB,
      iterations: ARGON2ID_DEFAULTS.passes,
      parallelism: ARGON2ID_DEFAULTS.parallelism,
    },
    vaultVersion,
    createdAt,
  };
  const encryptedVault = await createEncryptedMailVault(vault, vaultSecret);
  assertCurrent();

  let provisionedMailbox: MailSignupResponse | null = null;

  for (
    let attempt = 0;
    attempt < BOOTSTRAP_RETRY_DELAYS_MS.length;
    attempt += 1
  ) {
    const delayMs = BOOTSTRAP_RETRY_DELAYS_MS[attempt];

    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }

    assertCurrent();
    try {
      provisionedMailbox = await mailDemoApiService.bootstrapAccountMailbox({
        publicKeyArmored: generated.publicKeyArmored,
        fingerprint: generated.fingerprint,
        algorithm: "openpgp",
        createdAt,
        vaultVersion,
        encryptedVaultB64: encryptedVault.encryptedVaultB64,
        kdf: encryptedVault.kdf,
        kdfParams: encryptedVault.kdfParams,
        wrappedSecret,
        wrapAlgorithm: MAIL_PQ_VAULT_WRAP_ALGORITHM,
      });
      break;
    } catch (error) {
      if (
        !isRetryableBootstrapError(error) ||
        attempt === BOOTSTRAP_RETRY_DELAYS_MS.length - 1
      ) {
        throw error;
      }

      if (isAuthError(error)) {
        await waitForAuthenticatedUser(input);
      }
    }
  }

  if (!provisionedMailbox) {
    throw new Error("Could not provision the mailbox for this account.");
  }

  await putStoredMailVault({
    email: authenticatedUser.email,
    vaultVersion,
    encryptedVaultB64: encryptedVault.encryptedVaultB64,
    kdf: encryptedVault.kdf,
    kdfParams: encryptedVault.kdfParams,
  });

  return { mailbox: provisionedMailbox, vaultSecret };
}
