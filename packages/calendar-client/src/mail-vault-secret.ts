import {
  bytesToBase64Url,
  getAccountKeyVersion,
  parseEncryptedJsonPayload,
  type E2eeModule,
} from "@workspace/e2ee";
import { canOpenMailVaultSecret } from "@workspace/calendar-core/mail-key-rotation";

/** Binds the sealed secret to its purpose so it cannot be replayed elsewhere. */
const VAULT_SECRET_AAD = "mail-vault-secret";

const VAULT_SECRET_BYTES = 32;

/** The mail vault passphrase: random, so the server cannot derive it, and sealed only to the account key. */
export function createMailVaultSecret(platform: {
  randomBytes: (length: number) => Uint8Array;
  e2ee: () => Promise<E2eeModule | null>;
  session: () => Promise<{ accountKey: CryptoKey } | null>;
}) {
  const unlocked = async () => {
    const [e2ee, session] = await Promise.all([
      platform.e2ee(),
      platform.session(),
    ]);
    return e2ee && session ? { e2ee, accountKey: session.accountKey } : null;
  };
  return {
    generateVaultSecret(): string {
      return bytesToBase64Url(platform.randomBytes(VAULT_SECRET_BYTES));
    },
    async wrapVaultSecret(secret: string): Promise<string | null> {
      const keys = await unlocked();
      if (!keys) return null;
      const payload = await keys.e2ee.encryptJsonPayload(
        keys.accountKey,
        { secret },
        VAULT_SECRET_AAD,
      );
      return JSON.stringify(payload);
    },
    async unwrapVaultSecret(
      wrappedSecret: string,
      vaultVersion: number,
    ): Promise<string | null> {
      const keys = await unlocked();
      if (!keys) return null;
      try {
        const payload = parseEncryptedJsonPayload(wrappedSecret);
        if (
          !payload ||
          !canOpenMailVaultSecret({
            vaultVersion,
            wrapperVersion: payload.version,
            accountKeyVersion: getAccountKeyVersion(keys.accountKey),
          })
        )
          return null;
        const { secret } = await keys.e2ee.decryptJsonPayload<{
          secret: string;
        }>(keys.accountKey, payload, VAULT_SECRET_AAD);
        return secret || null;
      } catch {
        return null;
      }
    },
  };
}
