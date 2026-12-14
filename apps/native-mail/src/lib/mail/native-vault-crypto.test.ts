/**
 * Tests for native-vault-crypto.ts
 *
 * Verifies that argon2id + AES-GCM can round-trip a mail vault. Jest uses
 * Node's WebCrypto for AES-GCM (the same API the native client uses via
 * react-native-quick-crypto) and @noble/hashes for Argon2id unless a native
 * argon2Sync mock is provided.
 */

import {
  createEncryptedMailVault,
  unlockEncryptedMailVault,
  aesGcmEncrypt,
  aesGcmDecrypt,
  deriveArgon2id,
  tryNativeArgon2id,
  isArgon2SafeToRunLocally,
  hasNativeArgon2,
  type UserKeyVault,
} from "./native-vault-crypto";
import type { MailVaultKdfParams } from "./types";
import * as openpgp from "openpgp";
import {
  invalidFixtureEnvelopes,
  mailVaultFixtures,
  readFixtureEnvelope,
} from "../../../../../packages/calendar-core/src/__tests__/fixtures/mail-vault-fixtures";
import { setActiveE2eeSession } from "@workspace/native-core/lib/e2ee-session";
import { unwrapVaultSecret } from "./vault-secret";

jest.mock("react-native", () => ({ Platform: { OS: "ios" } }));

afterEach(() => setActiveE2eeSession(null));

describe.each(mailVaultFixtures.fixtures)("committed $id vault", (fixture) => {
  it("opens the actual producer's envelope and validates its wire framing", async () => {
    const envelope = readFixtureEnvelope(fixture.encryptedVaultB64);
    expect(Buffer.from(envelope.ivB64, "base64")).toHaveLength(12);
    expect(Buffer.from(envelope.ciphertextB64, "base64").length).toBeGreaterThan(16);
    await expect(unlockEncryptedMailVault(fixture.encryptedVaultB64, fixture.passphrase, fixture.kdfParams)).resolves.toEqual(fixture.expectedVault);
  });

  it("matches the independent Node/OpenSSL Argon2id known answer", () => {
    expect(hasNativeArgon2()).toBe(false);
    const key = deriveArgon2id(new TextEncoder().encode(fixture.passphrase), new Uint8Array(Buffer.from(fixture.kdfParams.saltB64, "base64")), fixture.kdfParams);
    expect(Buffer.from(key).toString("hex")).toBe(fixture.expectedKeyHex);
  });

  it("unwraps the account secret, opens the vault and decrypts its signed message", async () => {
    const accountKey = await crypto.subtle.importKey("raw", new Uint8Array(Buffer.from(mailVaultFixtures.accountKeyB64, "base64")), "AES-GCM", false, ["decrypt"]);
    setActiveE2eeSession({ userId: fixture.expectedVault.userId, deviceId: "synthetic-device", accountKey, blindIndexKey: accountKey });
    const secret = await unwrapVaultSecret(fixture.wrappedSecret, 1);
    if (!secret) throw new Error("Fixture account secret did not open");
    const vault = await unlockEncryptedMailVault(fixture.encryptedVaultB64, secret, fixture.kdfParams);
    const privateKey = await openpgp.decryptKey({ privateKey: await openpgp.readPrivateKey({ armoredKey: vault.encryptedPrivateKeyArmored }), passphrase: secret });
    const publicKey = await openpgp.readKey({ armoredKey: vault.publicKeyArmored });
    expect(publicKey.getFingerprint()).toBe(vault.publicKeyFingerprint);
    const decrypted = await openpgp.decrypt({ message: await openpgp.readMessage({ armoredMessage: fixture.armoredMessage }), decryptionKeys: privateKey, verificationKeys: publicKey, format: "utf8" });
    expect(decrypted.data).toBe(fixture.plaintext);
    expect(decrypted.signatures).toHaveLength(1);
    await expect(decrypted.signatures[0]?.verified).resolves.toBe(true);
  });

  it("rejects a wrong passphrase", async () => {
    await expect(unlockEncryptedMailVault(fixture.encryptedVaultB64, `${fixture.passphrase}-wrong`, fixture.kdfParams)).rejects.toThrow("Failed to decrypt mail vault");
  });

  it.each(invalidFixtureEnvelopes(fixture.encryptedVaultB64))("rejects $name", async ({ value }) => {
    await expect(unlockEncryptedMailVault(value, fixture.passphrase, fixture.kdfParams)).rejects.toThrow("Failed to decrypt mail vault");
  });
});

// ─── Mocks ────────────────────────────────────────────────────────────────────

jest.mock("@workspace/logger", () => ({
  createLogger: () => ({
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    info: jest.fn(),
  }),
}));

// ─── Test fixtures ────────────────────────────────────────────────────────────

/** Low-memory KDF params so tests finish in milliseconds. */
const FAST_KDF: MailVaultKdfParams = {
  // 512 KiB is the minimum argon2 allows; keeps CI fast
  saltB64: "AAAAAAAAAAAAAAAAAAAAAA==",
  memoryKiB: 512,
  iterations: 1,
  parallelism: 1,
};

const SAMPLE_VAULT: UserKeyVault = {
  userId: "user-abc-123",
  email: "alice@example.com",
  publicKeyArmored: "-----BEGIN PGP PUBLIC KEY BLOCK-----\ntest\n-----END PGP PUBLIC KEY BLOCK-----",
  publicKeyFingerprint: "AABBCCDD",
  encryptedPrivateKeyArmored: "-----BEGIN PGP PRIVATE KEY BLOCK-----\ntest\n-----END PGP PRIVATE KEY BLOCK-----",
  kdf: "argon2id",
  kdfParams: FAST_KDF,
  vaultVersion: 1,
  createdAt: "2025-01-01T00:00:00.000Z",
};

// ─── Round-trip tests ─────────────────────────────────────────────────────────

describe("native-vault-crypto", () => {
  describe("createEncryptedMailVault / unlockEncryptedMailVault", () => {
    it("round-trips a vault with the correct passphrase", async () => {
      const passphrase = "correct-horse-battery-staple";

      const { encryptedVaultB64, kdf, kdfParams } = await createEncryptedMailVault(
        SAMPLE_VAULT,
        passphrase,
        FAST_KDF,
      );

      expect(kdf).toBe("argon2id");
      expect(typeof encryptedVaultB64).toBe("string");
      expect(encryptedVaultB64.length).toBeGreaterThan(0);

      const unlocked = await unlockEncryptedMailVault(
        encryptedVaultB64,
        passphrase,
        kdfParams,
      );

      expect(unlocked.userId).toBe(SAMPLE_VAULT.userId);
      expect(unlocked.email).toBe(SAMPLE_VAULT.email);
      expect(unlocked.publicKeyFingerprint).toBe(SAMPLE_VAULT.publicKeyFingerprint);
      expect(unlocked.encryptedPrivateKeyArmored).toBe(SAMPLE_VAULT.encryptedPrivateKeyArmored);
      expect(unlocked.vaultVersion).toBe(1);
    }, 30_000);

    it("throws with a wrong passphrase (authentication tag mismatch)", async () => {
      const { encryptedVaultB64, kdfParams } = await createEncryptedMailVault(
        SAMPLE_VAULT,
        "correct-passphrase",
        FAST_KDF,
      );

      await expect(
        unlockEncryptedMailVault(encryptedVaultB64, "wrong-passphrase", kdfParams),
      ).rejects.toThrow(/Failed to decrypt mail vault/);
    }, 30_000);

    it("throws with tampered ciphertext (authentication tag mismatch)", async () => {
      const { encryptedVaultB64, kdfParams } = await createEncryptedMailVault(
        SAMPLE_VAULT,
        "test-passphrase",
        FAST_KDF,
      );

      // Tamper with one byte in the middle of the base64 blob
      const tampered =
        encryptedVaultB64.slice(0, 20) +
        (encryptedVaultB64[20] === "A" ? "B" : "A") +
        encryptedVaultB64.slice(21);

      await expect(
        unlockEncryptedMailVault(tampered, "test-passphrase", kdfParams),
      ).rejects.toThrow(/Failed to decrypt mail vault/);
    }, 30_000);

    it("handles special characters in the passphrase", async () => {
      const passphrase = "p@$$w0rd!🔑 with spaces & 日本語";

      const { encryptedVaultB64, kdfParams } = await createEncryptedMailVault(
        SAMPLE_VAULT,
        passphrase,
        FAST_KDF,
      );

      const unlocked = await unlockEncryptedMailVault(
        encryptedVaultB64,
        passphrase,
        kdfParams,
      );
      expect(unlocked.email).toBe(SAMPLE_VAULT.email);
    }, 30_000);

    it("produces different ciphertext each call (random IV + salt)", async () => {
      const passphrase = "same-passphrase";

      const r1 = await createEncryptedMailVault(SAMPLE_VAULT, passphrase, FAST_KDF);
      const r2 = await createEncryptedMailVault(SAMPLE_VAULT, passphrase, FAST_KDF);

      // Same passphrase but different random salt → different output
      expect(r1.encryptedVaultB64).not.toBe(r2.encryptedVaultB64);
    }, 30_000);


  });

  describe("unlockEncryptedMailVault error handling", () => {
    it("rejects an envelope with an unsupported version field", async () => {
      // Build a valid envelope then poke the version
      const { encryptedVaultB64, kdfParams } = await createEncryptedMailVault(
        SAMPLE_VAULT,
        "pw",
        FAST_KDF,
      );

      // Decode → mutate → re-encode
      const envelopeJson = new TextDecoder().decode(
        Uint8Array.from(atob(encryptedVaultB64), (c) => c.charCodeAt(0)),
      );
      const envelope = JSON.parse(envelopeJson);
      envelope.version = 99;
      const tampered = btoa(JSON.stringify(envelope));

      await expect(
        unlockEncryptedMailVault(tampered, "pw", kdfParams),
      ).rejects.toThrow(/version/i);
    }, 30_000);

    it("rejects an envelope with an unsupported algorithm field", async () => {
      const { encryptedVaultB64, kdfParams } = await createEncryptedMailVault(
        SAMPLE_VAULT,
        "pw",
        FAST_KDF,
      );

      const envelopeJson = new TextDecoder().decode(
        Uint8Array.from(atob(encryptedVaultB64), (c) => c.charCodeAt(0)),
      );
      const envelope = JSON.parse(envelopeJson);
      envelope.algorithm = "CHACHA20";
      const tampered = btoa(JSON.stringify(envelope));

      await expect(
        unlockEncryptedMailVault(tampered, "pw", kdfParams),
      ).rejects.toThrow(/algorithm/i);
    }, 30_000);
  });

  describe("WebCrypto AES-GCM", () => {
    it("encrypts and decrypts through crypto.subtle when it is available", async () => {
      const encryptSpy = jest.spyOn(globalThis.crypto.subtle, "encrypt");
      const decryptSpy = jest.spyOn(globalThis.crypto.subtle, "decrypt");

      const { encryptedVaultB64, kdfParams } = await createEncryptedMailVault(
        SAMPLE_VAULT,
        "subtle-pass",
        FAST_KDF,
      );
      const unlocked = await unlockEncryptedMailVault(
        encryptedVaultB64,
        "subtle-pass",
        kdfParams,
      );

      expect(encryptSpy).toHaveBeenCalled();
      expect(decryptSpy).toHaveBeenCalled();
      expect(unlocked.email).toBe(SAMPLE_VAULT.email);

      encryptSpy.mockRestore();
      decryptSpy.mockRestore();
    }, 30_000);

    it("throws when subtle is missing", async () => {
      const original = Object.getOwnPropertyDescriptor(globalThis, "crypto");
      Object.defineProperty(globalThis, "crypto", {
        value: { getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto) },
        configurable: true,
        writable: true,
      });

      try {
        await expect(
          aesGcmEncrypt(new Uint8Array(32), new Uint8Array(12), new Uint8Array(4)),
        ).rejects.toThrow(/crypto\.subtle is unavailable/);
        await expect(
          aesGcmDecrypt(new Uint8Array(32), new Uint8Array(12), new Uint8Array(20)),
        ).rejects.toThrow(/crypto\.subtle is unavailable/);
      } finally {
        if (original) {
          Object.defineProperty(globalThis, "crypto", original);
        }
      }
    });
  });

  describe("Argon2id backends", () => {
    it("allows web-default KDF params only when native argon2 is present", () => {
      const webDefault = {
        saltB64: FAST_KDF.saltB64,
        memoryKiB: 65536,
        iterations: 3,
        parallelism: 4,
      };

      expect(hasNativeArgon2()).toBe(false);
      expect(isArgon2SafeToRunLocally(webDefault, false)).toBe(false);
      expect(isArgon2SafeToRunLocally(webDefault, true)).toBe(true);
      expect(isArgon2SafeToRunLocally(FAST_KDF, false)).toBe(true);
      expect(
        isArgon2SafeToRunLocally(
          { ...webDefault, memoryKiB: 131072 },
          true,
        ),
      ).toBe(false);
    });

    it("prefers native argon2Sync when it returns 32 bytes", () => {
      const password = new TextEncoder().encode("pw");
      const salt = new Uint8Array(16);
      const nativeKey = new Uint8Array(32).fill(9);
      const quickCrypto = jest.requireMock("react-native-quick-crypto") as {
        argon2Sync?: jest.Mock;
      };
      quickCrypto.argon2Sync = jest.fn(() => nativeKey);

      try {
        expect(hasNativeArgon2()).toBe(true);
        expect(tryNativeArgon2id(password, salt, FAST_KDF)).toEqual(nativeKey);
        expect(deriveArgon2id(password, salt, FAST_KDF)).toEqual(nativeKey);
        expect(quickCrypto.argon2Sync).toHaveBeenCalledWith(
          "argon2id",
          expect.objectContaining({
            memory: FAST_KDF.memoryKiB,
            passes: FAST_KDF.iterations,
            parallelism: FAST_KDF.parallelism,
            tagLength: 32,
          }),
        );
      } finally {
        delete quickCrypto.argon2Sync;
      }
    });

    it("falls back to noble when native argon2Sync is missing", () => {
      const password = new TextEncoder().encode("pw");
      const salt = new Uint8Array(16).fill(1);
      expect(tryNativeArgon2id(password, salt, FAST_KDF)).toBeNull();
      expect(deriveArgon2id(password, salt, FAST_KDF)).toHaveLength(32);
    });
  });
});
