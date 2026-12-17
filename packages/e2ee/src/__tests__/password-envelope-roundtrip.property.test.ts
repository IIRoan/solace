import { accountWithHistory } from "./account-key-fixture";
import { describe, it, expect } from "@jest/globals";
import fc from "fast-check";

import type { E2eeModule } from "../e2ee-module";
import { pbkdf2Envelope, testE2eeModule } from "./envelope-fixtures";

const e2eeModule: E2eeModule = testE2eeModule;

const passwordArb = fc.string({ minLength: 1, maxLength: 64 });

const keyVersionArb = fc.constantFrom(1, 2);

describe("Password envelope round-trip - Property Tests", () => {
  describe("Creating then unwrapping a password envelope recovers equivalent keys", () => {
    it("should recover keys that produce identical encryption and blind-index results", async () => {
      await fc.assert(
        fc.asyncProperty(
          passwordArb,
          keyVersionArb,
          async (password, keyVersion) => {
            const retired = await e2eeModule.generateAccountKey();
            const accountKey =
              keyVersion === 2
                ? await accountWithHistory(e2eeModule, retired)
                : retired;
            const blindIndexKey = await e2eeModule.generateBlindIndexKey();

            const envelope = await e2eeModule.createPasswordEnvelope(
              accountKey,
              blindIndexKey,
              password,
              keyVersion,
            );

            const recovered = await e2eeModule.unwrapPasswordEnvelope(
              password,
              envelope,
            );

            const testPayload = { test: "round-trip-verification" };
            const encrypted = await e2eeModule.encryptJsonPayload(
              accountKey,
              testPayload,
              "test:v1",
            );
            const decrypted = await e2eeModule.decryptJsonPayload<
              typeof testPayload
            >(recovered.accountKey, encrypted, "test:v1");
            expect(decrypted.test).toBe(testPayload.test);

            const encrypted2 = await e2eeModule.encryptJsonPayload(
              recovered.accountKey,
              testPayload,
              "test:v1",
            );
            const decrypted2 = await e2eeModule.decryptJsonPayload<
              typeof testPayload
            >(accountKey, encrypted2, "test:v1");
            expect(decrypted2.test).toBe(testPayload.test);

            const testValue = "calendar meeting";
            const originalTokens = await e2eeModule.createBlindIndexTokens(
              blindIndexKey,
              testValue,
            );
            const recoveredTokens = await e2eeModule.createBlindIndexTokens(
              recovered.blindIndexKey,
              testValue,
            );
            expect(recoveredTokens).toEqual(originalTokens);
          },
        ),
        { numRuns: 20 },
      );
    }, 60_000);
  });

  it("writes Argon2id envelopes with the mail vault's parameters", async () => {
    const envelope = await e2eeModule.createPasswordEnvelope(
      await e2eeModule.generateAccountKey(),
      await e2eeModule.generateBlindIndexKey(),
      "pw",
    );
    expect(envelope).toMatchObject({
      kdfAlgorithm: "Argon2id",
      kdfIterations: 3,
      kdfMemoryKiB: 65536,
      kdfParallelism: 4,
    });
  });

  it.each([310000, 600000])(
    "still opens a PBKDF2 envelope written at %i iterations",
    async (kdfIterations) => {
      const accountKey = await e2eeModule.generateAccountKey();
      const blindIndexKey = await e2eeModule.generateBlindIndexKey();
      const envelope = await pbkdf2Envelope({
        password: "pw",
        accountKey,
        blindIndexKey,
        kdfIterations,
      });

      const recovered = await e2eeModule.unwrapPasswordEnvelope("pw", envelope);

      const sealed = await e2eeModule.encryptJsonPayload(accountKey, "legacy");
      await expect(
        e2eeModule.decryptJsonPayload(recovered.accountKey, sealed),
      ).resolves.toBe("legacy");
    },
    30_000,
  );

  describe("Unwrapping with a wrong password fails", () => {
    it("should throw an error when unwrapping with a different password", async () => {
      await fc.assert(
        fc.asyncProperty(
          passwordArb,
          passwordArb.filter((p) => p.length > 0),
          keyVersionArb,
          async (password, wrongSuffix, keyVersion) => {
            const wrongPassword = password + wrongSuffix + "!";

            const retired = await e2eeModule.generateAccountKey();
            const accountKey =
              keyVersion === 2
                ? await accountWithHistory(e2eeModule, retired)
                : retired;
            const blindIndexKey = await e2eeModule.generateBlindIndexKey();

            const envelope = await e2eeModule.createPasswordEnvelope(
              accountKey,
              blindIndexKey,
              password,
              keyVersion,
            );

            await expect(
              e2eeModule.unwrapPasswordEnvelope(wrongPassword, envelope),
            ).rejects.toThrow();
          },
        ),
        { numRuns: 20 },
      );
    }, 60_000);
  });
});
