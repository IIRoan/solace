import {
  assertMailVaultGeneration,
  updateMailVault,
  type OpenedMailVault,
} from "@workspace/calendar-core/mail-key-rotation";
import { getActiveE2eeSession } from "@/lib/e2ee-session";
import { mailDemoApiService } from "./api-service";
import {
  getStoredDerivedVaultKey,
  putStoredDerivedVaultKey,
} from "./derived-vault-key-storage";
import type { LabelDef, MailVaultBackupRecord, UserKeyVault } from "./types";
import {
  createEncryptedMailVault,
  unlockEncryptedMailVault,
  unlockEncryptedMailVaultWithDerivedKey,
} from "./vault-crypto";
import { unwrapVaultSecret } from "./vault-secret";
import { getStoredMailVault, putStoredMailVault } from "./vault-storage";

type OpenedWebMailVault = OpenedMailVault<UserKeyVault>;

/** The account's vault backup, preferring the server copy and caching it on this device. */
export async function loadMailVaultBackup(
  email: string,
): Promise<MailVaultBackupRecord> {
  const [remoteBackup, localBackup] = await Promise.all([
    mailDemoApiService.getAccountVaultBackup().catch(() => null),
    getStoredMailVault(email),
  ]);
  if (remoteBackup) {
    await putStoredMailVault(remoteBackup);
    return remoteBackup;
  }
  if (!localBackup) {
    throw new Error("No encrypted vault backup found for this mailbox.");
  }
  return localBackup;
}

/** Opens the vault with the passphrase sealed to the user's E2EE account key, so only their signed-in device can. */
export async function openMailVaultBackup(
  backup: MailVaultBackupRecord,
  accountUserId: string | null | undefined,
): Promise<OpenedWebMailVault> {
  const session = getActiveE2eeSession();
  if (!session || session.userId !== accountUserId)
    throw new Error("Mail encryption session changed.");
  if (!backup.wrappedSecret) {
    throw new Error(
      "This mail vault is not sealed to your encryption key and cannot be opened.",
    );
  }
  const passphrase = await unwrapVaultSecret(
    backup.wrappedSecret,
    backup.vaultVersion,
  );
  if (!passphrase) {
    throw new Error(
      "Your encryption keys are not unlocked on this device. Sign in with your email password, then try again.",
    );
  }
  const cachedDerivedKey = accountUserId
    ? await getStoredDerivedVaultKey(accountUserId).catch(() => null)
    : null;
  const cachedVault = cachedDerivedKey
    ? await unlockEncryptedMailVaultWithDerivedKey(
        backup.encryptedVaultB64,
        cachedDerivedKey,
      ).catch(() => null)
    : null;
  const vault =
    cachedVault ??
    (await unlockEncryptedMailVault(
      backup.encryptedVaultB64,
      passphrase,
      backup.kdfParams,
      (key) => {
        // An account switch during the derivation must not file this key under the next account.
        if (
          !accountUserId ||
          session?.userId !== accountUserId ||
          getActiveE2eeSession() !== session
        )
          return;
        void Promise.resolve(
          putStoredDerivedVaultKey(accountUserId, key),
        ).catch(() => undefined);
      },
    ));
  if (getActiveE2eeSession() !== session || vault.userId !== accountUserId)
    throw new Error("Mail encryption session changed.");
  assertMailVaultGeneration(backup.vaultVersion, vault);
  return { vault, passphrase, stored: backup };
}

/** The earlier keys the worker also decrypts with; the vault's one passphrase protects them all. */
export function previousPrivateKeysArmored(vault: UserKeyVault): string[] {
  return (vault.previousKeys ?? []).map((key) => key.privateKeyArmored);
}

function isConflict(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "statusCode" in error &&
    error.statusCode === 409
  );
}

/** Saves labels over the vault this device read; a conflict reopens the stored vault so its keys and history are kept. */
export async function saveMailVaultLabels(input: {
  opened: OpenedWebMailVault;
  change: (labels: LabelDef[]) => LabelDef[];
  accountUserId: string | null | undefined;
}): Promise<OpenedWebMailVault> {
  const session = getActiveE2eeSession();
  const fingerprint = input.opened.vault.publicKeyFingerprint;
  return updateMailVault({
    opened: input.opened,
    update: (vault) => ({ ...vault, labels: input.change(vault.labels ?? []) }),
    seal: (vault, passphrase) => createEncryptedMailVault(vault, passphrase, vault.kdfParams),
    write: async (request) => {
      const stored = await mailDemoApiService.upsertAccountVaultBackup(request);
      await putStoredMailVault(stored);
    },
    reopen: async () => {
      const reopened = await openMailVaultBackup(
        await mailDemoApiService.getAccountVaultBackup(),
        input.accountUserId,
      );
      if (reopened.vault.publicKeyFingerprint !== fingerprint)
        throw new Error(
          "Your mail keys changed on another device. Reload Mail and try again.",
        );
      return reopened;
    },
    isConflict,
    isCurrent: () => getActiveE2eeSession() === session,
  });
}
