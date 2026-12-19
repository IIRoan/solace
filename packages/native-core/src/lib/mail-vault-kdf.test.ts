import { argon2idAsync } from "@noble/hashes/argon2.js";
import { mailVaultFixtures } from "../../../calendar-core/src/__tests__/fixtures/mail-vault-fixtures";
import { unlockEncryptedMailVault } from "./mail-vault-crypto";

const mockNativeArgon2 = jest.fn(() => {
  throw new Error("Native KDF must not run for invalid parameters");
});
let mockNativeAvailable = true;

jest.mock("./load-quick-crypto", () => ({
  loadQuickCrypto: () =>
    mockNativeAvailable
      ? { argon2: mockNativeArgon2, argon2Sync: mockNativeArgon2 }
      : null,
}));
jest.mock("@noble/hashes/argon2.js", () => ({
  argon2id: jest.fn(),
  argon2idAsync: jest.fn(async () => {
    throw new Error("Fallback KDF must not run for invalid parameters");
  }),
}));
jest.mock("expo-crypto", () => ({}));
jest.mock("@workspace/logger", () => ({
  createLogger: () => ({ debug: jest.fn() }),
}));

describe.each([true, false])(
  "vault KDF boundary with native backend %s",
  (native) => {
    beforeEach(() => {
      jest.clearAllMocks();
      mockNativeAvailable = native;
    });

    it.each([
      { memoryKiB: 1_048_576 },
      { iterations: 1_000_000 },
      { parallelism: 100 },
      { memoryKiB: 8192.5 },
      { saltB64: "A".repeat(516) },
      { saltB64: "invalid-salt" },
    ])("rejects %j before native or fallback derivation", async (invalid) => {
      const fixture = mailVaultFixtures.fixtures[0];
      await expect(
        unlockEncryptedMailVault(
          fixture.encryptedVaultB64,
          fixture.passphrase,
          { ...fixture.kdfParams, ...invalid },
        ),
      ).rejects.toThrow();
      expect(mockNativeArgon2).not.toHaveBeenCalled();
      expect(argon2idAsync).not.toHaveBeenCalled();
    });
  },
);
