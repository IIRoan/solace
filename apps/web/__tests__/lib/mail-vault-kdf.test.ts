import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { argon2id } from "hash-wasm";
import { mailVaultFixtures } from "../../../../packages/calendar-core/src/__tests__/fixtures/mail-vault-fixtures";
import { unlockEncryptedMailVault } from "@/lib/mail/vault-crypto";
import { deriveVaultKeyBytes } from "@/lib/mail/vault-kdf";
import { mailCryptoWorkerClient } from "@/lib/mail/worker-client";

jest.mock("hash-wasm", () => ({
  argon2id: jest.fn(async () => {
    throw new Error("WASM KDF must not run");
  }),
}));
jest.mock("@/lib/mail/worker-client", () => ({
  mailCryptoWorkerClient: {
    deriveVaultKey: jest.fn(async () => {
      throw new Error("Worker must not run");
    }),
  },
}));

const worker = Object.getOwnPropertyDescriptor(globalThis, "Worker");
afterEach(() => {
  if (worker) Object.defineProperty(globalThis, "Worker", worker);
  else Reflect.deleteProperty(globalThis, "Worker");
});

describe.each([true, false])(
  "vault KDF boundary with Worker %s",
  (hasWorker) => {
    beforeEach(() => {
      jest.clearAllMocks();
      Object.defineProperty(globalThis, "Worker", {
        configurable: true,
        value: hasWorker ? class Worker {} : undefined,
      });
    });

    it.each([
      { memoryKiB: 1_048_576 },
      { iterations: 1_000_000 },
      { parallelism: 100 },
      { saltB64: "A".repeat(516) },
    ])("rejects %j before dispatch or derivation", async (invalid) => {
      const [fixture] = mailVaultFixtures.fixtures;
      if (!fixture) throw new Error("No mail vault fixture");
      const params = { ...fixture.kdfParams, ...invalid };
      await expect(
        unlockEncryptedMailVault(
          fixture.encryptedVaultB64,
          fixture.passphrase,
          params,
        ),
      ).rejects.toThrow();
      expect(mailCryptoWorkerClient.deriveVaultKey).not.toHaveBeenCalled();
      expect(argon2id).not.toHaveBeenCalled();
      await expect(async () =>
        deriveVaultKeyBytes(fixture.passphrase, params),
      ).rejects.toThrow();
      expect(argon2id).not.toHaveBeenCalled();
    });
  },
);
