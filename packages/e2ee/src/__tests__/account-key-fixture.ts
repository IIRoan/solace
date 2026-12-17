import { registerAccountKeyRing } from "../account-key-ring";
import type { E2eeModule } from "../e2ee-module";

/** Reconstruct a current keyring with historical ciphertext still in use. */
export async function accountWithHistory(
  crypto: Pick<E2eeModule, "generateAccountKey">,
  retired: CryptoKey,
): Promise<CryptoKey> {
  const account = await crypto.generateAccountKey();
  registerAccountKeyRing(account, [retired]);
  return account;
}
