import { getAccountKeyVersion } from "@workspace/e2ee";
import type { Schema } from "@workspace/api-contracts";
import {
  assertMailVaultGeneration,
  MAIL_PQ_SIGNED_VAULT_VERSION,
  rekeyMailKeys,
  resumeMailKeyRotation,
  rotateMailVaultKey,
} from "@workspace/calendar-core/mail-key-rotation";
import { getActiveE2eeSession, type ActiveE2eeSession } from "./e2ee-session";
import {
  captureSessionDataScope,
  isSessionDataScopeCurrent,
} from "./session-data-lifecycle";

const operations = new WeakMap<ActiveE2eeSession, Promise<void>>();
const listeners = new Set<(userId: string) => void>();

export function subscribeMailKeyMigration(
  listener: (userId: string) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

async function upgrade(session: ActiveE2eeSession): Promise<void> {
  const scope = captureSessionDataScope(session.userId);
  const isCurrent = () =>
    getActiveE2eeSession() === session && isSessionDataScopeCurrent(scope);
  const assertCurrent = () => {
    if (!isCurrent()) throw new Error("Account session changed.");
  };
  const { calendarApiService, httpClient } = await import("./api");
  assertCurrent();
  const status = await calendarApiService.getEncryptionMigrationStatus({
    isCurrent,
  });
  assertCurrent();
  if (!status.mailRequired) return;
  const targetVaultVersion = MAIL_PQ_SIGNED_VAULT_VERSION;
  if (status.migrated && status.mailKeyVersion >= targetVaultVersion) {
    for (const listener of listeners) listener(session.userId);
    return;
  }
  const [openpgp, crypto, secret] = await Promise.all([
    import("openpgp"),
    import("./mail-vault-crypto"),
    import("./mail-vault-secret"),
  ]);
  assertCurrent();
  const stored = await httpClient.get<Schema<"MailVaultBackup">>(
    "/api/mail/account/vault-backup",
    { isCurrent },
  );
  const passphrase = await secret.unwrapVaultSecret(
    stored.wrappedSecret,
    stored.vaultVersion,
  );
  assertCurrent();
  if (!passphrase) throw new Error("Mail encryption keys are not unlocked.");
  const vault = await crypto.unlockEncryptedMailVault(
    stored.encryptedVaultB64,
    passphrase,
    stored.kdfParams,
  );
  assertCurrent();
  assertMailVaultGeneration(stored.vaultVersion, vault);
  if (vault.userId !== session.userId)
    throw new Error("Mail encryption session changed.");
  const opened = { vault, passphrase, stored };
  const submit = (request: Schema<"MailKeyRotationRequest">) =>
    httpClient.post<Schema<"MailSignup">>(
      "/api/mail/account/key-rotation",
      request,
      { isCurrent },
    );
  const migrate = async () => {
    if (vault.vaultVersion >= targetVaultVersion) {
      await resumeMailKeyRotation({ opened, isCurrent, submit });
      return;
    }
    await rotateMailVaultKey({
      opened,
      isCurrent,
      generateSecret: secret.generateVaultSecret,
      sealSecret: secret.wrapVaultSecret,
      rekey: (keys) =>
        rekeyMailKeys(
          { ...keys, userIDs: [{ name: vault.email, email: vault.email }] },
          openpgp,
        ),
      seal: crypto.createEncryptedMailVault,
      submit,
    });
  };
  let failure: unknown = new Error("Encryption migration is not complete.");
  await migrate().catch((error: unknown) => {
    failure = error;
  });
  assertCurrent();
  // One status read decides: a failed attempt another device or the server already finished still counts.
  const complete = await calendarApiService.getEncryptionMigrationStatus({
    isCurrent,
  });
  assertCurrent();
  if (!complete.migrated || complete.mailKeyVersion < targetVaultVersion) {
    // A refusal repeats on every retry, so it waits for the next launch instead of looping.
    if (isPermanentRefusal(failure)) return;
    throw failure;
  }
  for (const listener of listeners) listener(session.userId);
}

function isPermanentRefusal(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { statusCode } = error as { statusCode?: unknown };
  return (
    typeof statusCode === "number" &&
    statusCode >= 400 &&
    statusCode < 500 &&
    ![401, 408, 409, 429].includes(statusCode)
  );
}

// TODO(crypto-maintainers): Remove this background mail-key upgrade after the retirement gates in docs/post-quantum-migration.md.
/** Both native apps upgrade account encryption after unlock without waiting for mailbox navigation. */
export function migrateMailAccountInBackground(): Promise<void> {
  const session = getActiveE2eeSession();
  if (!session || getAccountKeyVersion(session.accountKey) < 2)
    return Promise.resolve();
  const existing = operations.get(session);
  if (existing) return existing;
  const operation = upgrade(session).finally(() => {
    if (operations.get(session) === operation) operations.delete(session);
  });
  operations.set(session, operation);
  return operation;
}
