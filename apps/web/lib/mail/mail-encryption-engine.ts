import * as openpgp from "openpgp";
import {
  encryptMailForRecipients,
  type MailRecipientEncryptionInput,
} from "@workspace/calendar-core/mail-pgp-encryption";
import { signMailDetached } from "@workspace/calendar-core/mail-pgp-signature";
import {
  CURRENT_MAIL_KEY_REQUIRED,
  hasPostQuantumMailSignatures,
} from "@workspace/calendar-core/mail-key-rotation";

let activePrivateKey: openpgp.PrivateKey | null = null;
let previousPrivateKeys: openpgp.PrivateKey[] = [];
let vaultGeneration = 0;

async function openPrivateKey(armoredKey: string, passphrase: string) {
  return openpgp.decryptKey({
    privateKey: await openpgp.readPrivateKey({ armoredKey }),
    passphrase,
  });
}

export async function loadActiveMailVault(payload: {
  privateKeyArmored: string;
  privateKeyPassphrase: string;
  publicKeyArmored: string;
  previousPrivateKeysArmored?: string[];
}) {
  const generation = ++vaultGeneration;
  activePrivateKey = null;
  previousPrivateKeys = [];
  const [privateKey, previous] = await Promise.all([
    openPrivateKey(payload.privateKeyArmored, payload.privateKeyPassphrase),
    Promise.all(
      (payload.previousPrivateKeysArmored ?? []).map((armoredKey) =>
        openPrivateKey(armoredKey, payload.privateKeyPassphrase),
      ),
    ),
  ]);

  const fingerprint = (
    await openpgp.readKey({ armoredKey: payload.publicKeyArmored })
  )
    .getFingerprint()
    .toUpperCase();

  if (privateKey.getFingerprint().toUpperCase() !== fingerprint) {
    throw new Error("Mail vault public and private keys do not match.");
  }
  if (generation !== vaultGeneration) {
    throw new Error("Mail encryption session changed. Please try again.");
  }
  activePrivateKey = privateKey;
  previousPrivateKeys = previous;
  return { fingerprint };
}

export function encryptForRecipients(payload: MailRecipientEncryptionInput) {
  const signingKey = activePrivateKey;
  const generation = vaultGeneration;
  if (!signingKey) {
    throw new Error("Mail vault is not loaded on this device.");
  }
  if (!hasPostQuantumMailSignatures(signingKey))
    throw new Error(CURRENT_MAIL_KEY_REQUIRED);
  return encryptMailForRecipients(
    { ...payload, requirePostQuantum: true },
    {
      signingKey,
      isCurrent: () => generation === vaultGeneration,
    },
    openpgp,
  );
}

export function signDetached(payload: { data: string }) {
  const signingKey = activePrivateKey;
  const generation = vaultGeneration;
  if (!signingKey) {
    throw new Error("Mail vault is not loaded on this device.");
  }
  if (!hasPostQuantumMailSignatures(signingKey))
    throw new Error(CURRENT_MAIL_KEY_REQUIRED);
  return signMailDetached(
    payload,
    { signingKey, isCurrent: () => generation === vaultGeneration },
    openpgp,
  );
}

export function clearActiveMailVault() {
  vaultGeneration += 1;
  activePrivateKey = null;
  previousPrivateKeys = [];
  return { cleared: true };
}

export function getActiveMailPrivateKey(): openpgp.PrivateKey | null {
  return activePrivateKey;
}

/** The current key first, then the keys mail was sealed to before the last rotation. */
export function getActiveMailDecryptionKeys(): openpgp.PrivateKey[] {
  return activePrivateKey ? [activePrivateKey, ...previousPrivateKeys] : [];
}
