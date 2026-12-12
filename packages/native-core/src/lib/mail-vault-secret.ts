import { createE2eeModule, type E2eeModule } from "@workspace/e2ee";
import { createMailVaultSecret } from "@workspace/calendar-client/mail-vault-secret";
import * as ExpoCrypto from "expo-crypto";
import { getActiveE2eeSession } from "./e2ee-session";

let cachedModule: E2eeModule | null = null;

/** Imported lazily so this module's graph stays free of react-native. */
export async function getMailE2eeModule(): Promise<E2eeModule | null> {
  if (cachedModule) {
    return cachedModule;
  }

  const { createNativeCryptoProvider } =
    await import("./native-crypto-provider");
  const crypto = createNativeCryptoProvider();
  if (!crypto) {
    return null;
  }

  cachedModule = createE2eeModule(crypto);
  return cachedModule;
}

export const { generateVaultSecret, wrapVaultSecret, unwrapVaultSecret } =
  createMailVaultSecret({
    randomBytes: ExpoCrypto.getRandomBytes,
    e2ee: getMailE2eeModule,
    session: async () => getActiveE2eeSession(),
  });
