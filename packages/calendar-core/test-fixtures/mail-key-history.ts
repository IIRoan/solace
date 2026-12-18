import { MAIL_TRUST_MAX_PREVIOUS_KEYS } from "../src/mail-key-continuity";
import {
  MAIL_VAULT_KEY_S2K_CONFIG,
  generatePostQuantumMailKey,
  hasPostQuantumMailSignatures,
  type MailVaultPreviousKey,
} from "../src/mail-key-rotation";

export type MailVaultFixture = {
  publicKeyArmored: string;
  publicKeyFingerprint: string;
  encryptedPrivateKeyArmored: string;
  vaultVersion: number;
  createdAt: string;
  previousKeys?: MailVaultPreviousKey[];
};

/** Creates real key history for the cross-platform mail and certification tests. */
export async function rekeyMailKeys(
  input: {
    vault: MailVaultFixture;
    passphrase: string;
    newPassphrase: string;
    userIDs: { name: string; email: string }[];
  },
  provider: typeof import("openpgp"),
) {
  const previousKeys: MailVaultPreviousKey[] = [];
  const certifiers: import("openpgp").PrivateKey[] = [];
  for (const armoredKey of [
    input.vault.encryptedPrivateKeyArmored,
    ...(input.vault.previousKeys ?? []).map((key) => key.privateKeyArmored),
  ]) {
    let key = await provider.readPrivateKey({ armoredKey });
    const fingerprint = key.getFingerprint().toUpperCase();
    if (
      previousKeys.some((known) => known.publicKeyFingerprint === fingerprint)
    )
      continue;
    if (!key.isDecrypted())
      key = await provider.decryptKey({
        privateKey: key,
        passphrase: input.passphrase,
      });
    certifiers.push(key);
    const protectedKey = await provider.encryptKey({
      privateKey: key,
      passphrase: input.newPassphrase,
      config: MAIL_VAULT_KEY_S2K_CONFIG,
    });
    previousKeys.push({
      publicKeyFingerprint: fingerprint,
      privateKeyArmored: protectedKey.armor(),
    });
  }
  const generated = await generatePostQuantumMailKey(
    {
      userIDs: input.userIDs,
      passphrase: input.newPassphrase,
    },
    provider,
  );
  const generatedKey = await provider.readPrivateKey({
    armoredKey: generated.privateKey,
  });
  // The current key must certify its successor; expired historical keys remain available only for decryption.
  const [current, ...history] = certifiers;
  if (!current) throw new Error("The current mail key is missing.");
  let created = await generatedKey.signAllUsers([current]);
  for (const key of history.slice(0, MAIL_TRUST_MAX_PREVIOUS_KEYS))
    created = await created.signAllUsers([key]).catch(() => created);
  if (!hasPostQuantumMailSignatures(created))
    throw new Error("The new mail key cannot produce post-quantum signatures.");
  return {
    publicKeyArmored: created.toPublic().armor(),
    privateKeyArmored: created.armor(),
    fingerprint: created.getFingerprint().toUpperCase(),
    previousKeys,
  };
}
