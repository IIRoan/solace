import { createMailVaultSecret } from "@workspace/calendar-client/mail-vault-secret";
import { e2eeModule } from "@/lib/e2ee-crypto";
import { getEncryptionSession } from "@/lib/e2ee-payloads";

export const { generateVaultSecret, wrapVaultSecret, unwrapVaultSecret } =
  createMailVaultSecret({
    randomBytes: (length) => crypto.getRandomValues(new Uint8Array(length)),
    e2ee: async () => e2eeModule,
    session: getEncryptionSession,
  });
