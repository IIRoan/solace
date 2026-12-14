import {
  generatePostQuantumMailKey,
  MAIL_PQ_VAULT_WRAP_ALGORITHM,
  MAIL_PQ_SIGNED_VAULT_VERSION,
} from "@workspace/calendar-core/mail-key-rotation";
import { ARGON2ID_DEFAULTS } from "@workspace/calendar-core/crypto-policy";
import { getAccountKeyVersion } from "@workspace/e2ee";
import { getActiveE2eeSession } from "@workspace/native-core/lib/e2ee-session";
import * as openpgp from "openpgp";
import { mailApiService } from "@workspace/native-core/lib/api";
import {
  createEncryptedMailVault,
  type UserKeyVault,
} from "./native-vault-crypto";
import { generateVaultSecret, wrapVaultSecret } from "./vault-secret";
import type { MailSignupResponse } from "./types";

function normalizeOptionalText(value?: string | null): string | null {
  const normalized = value?.trim() || "";
  return normalized.length > 0 ? normalized : null;
}

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

async function generateMailboxKeyPair(input: {
  email: string;
  displayName?: string | null;
  passphrase: string;
}) {
  const userIDs = [
    { name: input.displayName || input.email, email: input.email },
  ];
  const { privateKey, publicKey } = await generatePostQuantumMailKey(
    { userIDs, passphrase: input.passphrase },
    openpgp,
  );

  const fingerprint = (await openpgp.readKey({ armoredKey: publicKey }))
    .getFingerprint()
    .toUpperCase();

  return {
    privateKeyArmored: privateKey,
    publicKeyArmored: publicKey,
    fingerprint,
  };
}

export async function bootstrapMailboxForAccount(input: {
  userId: string;
  email: string;
  displayName?: string | null;
}): Promise<MailSignupResponse> {
  const email = normalizeEmail(input.email);
  const displayName = normalizeOptionalText(input.displayName);
  const [config, status] = await Promise.all([
    mailApiService.getConfig(),
    mailApiService.getAccountStatus(),
  ]);

  if (status.provisioned) {
    throw new Error("This account already has a mailbox.");
  }

  if (!config.signupEnabled) {
    throw new Error("Mailbox setup is not enabled for this environment.");
  }

  const session = getActiveE2eeSession();
  if (session?.userId !== input.userId) {
    throw new Error(
      "Mailbox setup needs your encryption keys unlocked on this device. Sign in again, then retry.",
    );
  }
  // A new mailbox is never created for another account than the one whose key sealed its secret.
  const assertCurrent = () => {
    if (getActiveE2eeSession() !== session)
      throw new Error("Your account changed during mailbox setup. Try again.");
  };
  if (getAccountKeyVersion(session.accountKey) !== 2)
    throw new Error(
      "Sign in again to upgrade your account encryption before setting up Mail.",
    );
  const vaultVersion = MAIL_PQ_SIGNED_VAULT_VERSION;
  const vaultSecret = generateVaultSecret();
  const wrappedSecret = await wrapVaultSecret(vaultSecret);
  if (!wrappedSecret) {
    throw new Error(
      "Mailbox setup needs your encryption keys unlocked on this device. Sign in again, then retry.",
    );
  }

  const createdAt = new Date().toISOString();
  const generated = await generateMailboxKeyPair({
    email,
    displayName,
    passphrase: vaultSecret,
  });

  const vault: UserKeyVault = {
    userId: input.userId,
    email,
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

  return mailApiService.bootstrapAccountMailbox({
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
}
