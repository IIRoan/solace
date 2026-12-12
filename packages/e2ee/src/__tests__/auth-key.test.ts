import { describe, expect, it } from "@jest/globals";
import { webcrypto } from "node:crypto";
// Shared with the API test suite, which derives the same key in Rust for the accounts it creates.
import vectors from "../../../../apps/backend/tests/fixtures/passwords.json";
import type { CryptoProvider } from "../crypto-provider";
import { bytesToBase64Url, createE2eeModule } from "../e2ee-module";
import { pbkdf2Envelope, testE2eeModule } from "./envelope-fixtures";

const vector = vectors.authKey;

// Node's WebCrypto matches the provider at runtime; only the DOM-shaped declarations differ.
const e2eeModule = createE2eeModule(webcrypto as unknown as CryptoProvider);

describe("deriveAuthKey", () => {
  it("matches the key the API test suite derives", async () => {
    await expect(
      e2eeModule.deriveAuthKey(vector.password, vector.email),
    ).resolves.toBe(vector.key);
  });

  it("salts with the email so the same password differs per account", async () => {
    const [first, second] = await Promise.all([
      e2eeModule.deriveAuthKey("same-password", "a@solace.test"),
      e2eeModule.deriveAuthKey("same-password", "b@solace.test"),
    ]);
    expect(first).not.toBe(second);
    expect(first).toMatch(/^solace-ak1:[A-Za-z0-9_-]{43}$/);
  });
});

describe("unwrapPasswordEnvelope", () => {
  const email = "a@solace.test";
  const password = "same-password";

  async function envelope() {
    return pbkdf2Envelope({
      password,
      accountKey: await testE2eeModule.generateAccountKey(),
      blindIndexKey: await testE2eeModule.generateBlindIndexKey(),
      kdfIterations: 600000,
    });
  }

  it("refuses KDF parameters that would make the wrapping key the auth key the server sees", async () => {
    const authSalt = bytesToBase64Url(
      new TextEncoder().encode(`solace-auth-key-v1:${email}`),
    );
    await expect(
      testE2eeModule.unwrapPasswordEnvelope(password, {
        ...(await envelope()),
        kdfSalt: authSalt,
        kdfIterations: 600000,
      }),
    ).rejects.toThrow("invalid KDF salt");
  });

  it("refuses iteration counts outside the API's range", async () => {
    const valid = await envelope();
    for (const kdfIterations of [1, 99_999, 5_000_001, 310000.5]) {
      await expect(
        testE2eeModule.unwrapPasswordEnvelope(password, { ...valid, kdfIterations }),
      ).rejects.toThrow("invalid KDF iterations");
    }
    await expect(
      testE2eeModule.unwrapPasswordEnvelope(password, valid),
    ).resolves.toHaveProperty("accountKey");
  });
});
