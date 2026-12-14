import { afterEach, describe, expect, it, jest } from "@jest/globals";
import * as openpgp from "openpgp";
import { registerAccountKeyRing } from "@workspace/e2ee";
import { MAIL_PGP_KEY_GENERATION_PROFILE } from "@workspace/calendar-core/mail-pgp-key-inspection";
import {
  isPostQuantumMailKey,
  mailVerificationKeys,
  rekeyMailKeys,
  rotateMailVaultKey,
  supportsPostQuantumMailKeys,
  type MailKeyRotationRequest,
} from "@workspace/calendar-core/mail-key-rotation";
import { mailVaultFixtures } from "../../../../packages/calendar-core/src/__tests__/fixtures/mail-vault-fixtures";
import {
  clearActiveE2eeSession,
  setActiveE2eeSession,
} from "@/lib/e2ee-session";

jest.mock("@/lib/e2ee-bootstrap", () => ({
  waitForPendingE2eeBootstrap: () => null,
}));
let mockCachedVaultKey: CryptoKey | null = null;
jest.mock("@/lib/mail/derived-vault-key-storage", () => ({
  getStoredDerivedVaultKey: async () => mockCachedVaultKey,
  putStoredDerivedVaultKey: async () => undefined,
}));
jest.mock("@/lib/calendar-api-service", () => ({ calendarApiService: {} }));
jest.mock("@/lib/mail/api-service", () => ({ mailDemoApiService: {} }));
jest.mock("@/lib/mail/worker-client", () => ({ mailCryptoWorkerClient: {} }));

import {
  createEncryptedMailVault,
  unlockEncryptedMailVault,
} from "@/lib/mail/vault-crypto";
import {
  generateVaultSecret,
  unwrapVaultSecret,
  wrapVaultSecret,
} from "@/lib/mail/vault-secret";
import {
  clearActiveMailVault,
  getActiveMailDecryptionKeys,
  loadActiveMailVault,
} from "@/lib/mail/mail-encryption-engine";
import { openMailVaultBackup } from "@/lib/mail/mail-vault-session";

afterEach(() => {
  clearActiveE2eeSession();
  clearActiveMailVault();
  mockCachedVaultKey = null;
});

const fixture = mailVaultFixtures.fixtures[0];

async function startSession(accountKey: CryptoKey) {
  setActiveE2eeSession({
    userId: fixture.expectedVault.userId,
    deviceId: "synthetic-device",
    accountKey,
    blindIndexKey: accountKey,
    activatedAt: new Date(),
  });
}

/** Packet tag and version of every top-level packet of an armored message. */
async function packets(armoredMessage: string) {
  const message = await openpgp.readMessage({ armoredMessage });
  return message.packets.map((packet) => ({
    tag: Reflect.get(packet.constructor, "tag"),
    version: Reflect.get(packet, "version"),
    algorithm: Reflect.get(packet, "publicKeyAlgorithm"),
  }));
}

describe("post-quantum mail key rotation with the shipped OpenPGP build", () => {
  it("is a build that knows ML-KEM-768+X25519", () => {
    expect(supportsPostQuantumMailKeys(openpgp)).toBe(true);
  });

  it("rotates the committed version 1 vault without losing its mail, under a secret only the version 2 account key opens", async () => {
    const oldRoot = await crypto.subtle.importKey(
      "raw",
      new Uint8Array(Buffer.from(mailVaultFixtures.accountKeyB64, "base64")),
      "AES-GCM",
      false,
      ["encrypt", "decrypt"],
    );
    const newRoot = await crypto.subtle.generateKey(
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
    registerAccountKeyRing(newRoot, [oldRoot]);
    await startSession(newRoot);
    const passphrase = await unwrapVaultSecret(fixture.wrappedSecret, 1);
    if (!passphrase)
      throw new Error(
        "The legacy vault secret did not open under the key ring.",
      );
    const vault = await unlockEncryptedMailVault(
      fixture.encryptedVaultB64,
      passphrase,
      fixture.kdfParams,
    );
    const submitted: MailKeyRotationRequest[] = [];

    const rotated = await rotateMailVaultKey({
      opened: {
        vault,
        passphrase,
        stored: {
          vaultVersion: 1,
          encryptedVaultB64: fixture.encryptedVaultB64,
          kdf: "argon2id",
          kdfParams: fixture.kdfParams,
          wrappedSecret: fixture.wrappedSecret,
        },
      },
      isCurrent: () => true,
      generateSecret: generateVaultSecret,
      sealSecret: wrapVaultSecret,
      rekey: (keys) =>
        rekeyMailKeys(
          { ...keys, userIDs: [{ name: "Rotation", email: vault.email }] },
          openpgp,
        ),
      seal: (next, secret) => createEncryptedMailVault(next, secret),
      submit: async (request) => {
        submitted.push(request);
      },
    });

    const [request] = submitted;
    expect(request).toMatchObject({
      vaultVersion: 3,
      wrapAlgorithm: "e2ee-account-key-v2",
      expectedEncryptedVaultB64: fixture.encryptedVaultB64,
      fingerprint: rotated.vault.publicKeyFingerprint,
    });
    expect(rotated.passphrase).not.toBe(passphrase);
    expect(
      rotated.vault.previousKeys?.map((key) => key.publicKeyFingerprint),
    ).toEqual([vault.publicKeyFingerprint.toUpperCase()]);
    expect(
      isPostQuantumMailKey(
        await openpgp.readKey({ armoredKey: rotated.vault.publicKeyArmored }),
      ),
    ).toBe(true);

    const newSecret = await unwrapVaultSecret(request.wrappedSecret, 2);
    expect(newSecret).toBe(rotated.passphrase);
    const reopened = await unlockEncryptedMailVault(
      request.encryptedVaultB64,
      rotated.passphrase,
      request.kdfParams,
    );
    expect(reopened.kdfParams).toEqual(request.kdfParams);
    expect({ ...reopened, kdfParams: rotated.vault.kdfParams }).toEqual(
      rotated.vault,
    );
    await expect(
      openpgp.decryptKey({
        privateKey: await openpgp.readPrivateKey({
          armoredKey: reopened.previousKeys?.[0]?.privateKeyArmored ?? "",
        }),
        passphrase,
      }),
    ).rejects.toThrow();

    await startSession(oldRoot);
    await expect(
      unwrapVaultSecret(request.wrappedSecret, 2),
    ).resolves.toBeNull();

    await loadActiveMailVault({
      privateKeyArmored: reopened.encryptedPrivateKeyArmored,
      privateKeyPassphrase: rotated.passphrase,
      publicKeyArmored: reopened.publicKeyArmored,
      previousPrivateKeysArmored: reopened.previousKeys?.map(
        (key) => key.privateKeyArmored,
      ),
    });
    const decryptionKeys = getActiveMailDecryptionKeys();
    const old = await openpgp.decrypt({
      message: await openpgp.readMessage({
        armoredMessage: fixture.armoredMessage,
      }),
      decryptionKeys,
      format: "utf8",
    });
    expect(old.data).toBe(fixture.plaintext);

    const selfCopy = await openpgp.encrypt({
      message: await openpgp.createMessage({
        text: "sealed to the new key alone",
      }),
      encryptionKeys: await openpgp.readKey({
        armoredKey: reopened.publicKeyArmored,
      }),
    });
    expect(await packets(selfCopy)).toEqual([
      { tag: 1, version: 6, algorithm: 35 },
      { tag: 18, version: 2, algorithm: undefined },
    ]);
    const fresh = await openpgp.decrypt({
      message: await openpgp.readMessage({ armoredMessage: selfCopy }),
      decryptionKeys,
      format: "utf8",
    });
    expect(fresh.data).toBe("sealed to the new key alone");
  }, 60_000);

  it("confirms the shipped build makes a v4 Ed25519 primary with one ML-KEM-768+X25519 subkey", async () => {
    const { publicKey } = await openpgp.generateKey({
      type: "curve25519",
      subkeys: [{ type: "pqc" }],
      userIDs: [{ name: "Profile", email: "profile@solace.test" }],
      format: "armored",
    } as never);
    const key = await openpgp.readKey({ armoredKey: publicKey });
    expect(key.keyPacket.version).toBe(4);
    expect(key.keyPacket.algorithm).toBe(openpgp.enums.publicKey.ed25519);
    expect(key.subkeys.map((subkey) => subkey.keyPacket.algorithm)).toEqual([
      35,
    ]);
    expect(isPostQuantumMailKey(key)).toBe(true);
  });

  it("opens a version 2 vault only with a secret the current version 2 account key sealed, even with a cached vault key", async () => {
    const newRoot = await crypto.subtle.generateKey(
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
    const oldRoot = await crypto.subtle.generateKey(
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
    registerAccountKeyRing(newRoot, [oldRoot]);
    const secret = generateVaultSecret();
    await startSession(oldRoot);
    const retiredWrap = await wrapVaultSecret(secret);
    await startSession(newRoot);
    const currentWrap = await wrapVaultSecret(secret);
    if (!retiredWrap || !currentWrap)
      throw new Error("No vault secret was sealed.");
    const sealed = await createEncryptedMailVault(
      { ...fixture.expectedVault, vaultVersion: 2 },
      secret,
    );
    await unlockEncryptedMailVault(
      sealed.encryptedVaultB64,
      secret,
      sealed.kdfParams,
      (key) => {
        mockCachedVaultKey = key;
      },
    );
    expect(mockCachedVaultKey).not.toBeNull();
    const backup = (vaultVersion: number, wrappedSecret: string) => ({
      email: fixture.expectedVault.email,
      vaultVersion,
      ...sealed,
      wrappedSecret,
    });
    const userId = fixture.expectedVault.userId;
    const relabeled = JSON.stringify({
      ...JSON.parse(retiredWrap),
      version: 2,
    });

    await expect(unwrapVaultSecret(retiredWrap, 1)).resolves.toBe(secret);
    await expect(unwrapVaultSecret(retiredWrap, 2)).resolves.toBeNull();
    await expect(unwrapVaultSecret(relabeled, 2)).resolves.toBeNull();
    await expect(
      openMailVaultBackup(backup(2, retiredWrap), userId),
    ).rejects.toThrow("not unlocked");
    await expect(
      openMailVaultBackup(backup(2, relabeled), userId),
    ).rejects.toThrow("not unlocked");
    await expect(
      openMailVaultBackup(backup(1, currentWrap), userId),
    ).rejects.toThrow("does not match");
    await expect(
      openMailVaultBackup(backup(2, currentWrap), userId),
    ).resolves.toMatchObject({
      passphrase: secret,
      vault: { vaultVersion: 2 },
    });

    await startSession(oldRoot);
    await expect(
      openMailVaultBackup(backup(2, currentWrap), userId),
    ).rejects.toThrow("not unlocked");
  }, 60_000);

  it("verifies this account's mail signed before the rotation with its earlier key, and no one else's", async () => {
    const generate = (options: object) =>
      openpgp.generateKey({
        userIDs: [{ name: "Owner", email: "owner@solace.test" }],
        format: "armored",
        ...options,
      } as never) as Promise<{ privateKey: string; publicKey: string }>;
    const classical = {
      type: MAIL_PGP_KEY_GENERATION_PROFILE.type,
      curve: MAIL_PGP_KEY_GENERATION_PROFILE.curve,
    };
    const [old, current, stranger] = await Promise.all([
      generate(classical),
      generate({ type: "curve25519", subkeys: [{ type: "pqc" }] }),
      generate(classical),
    ]);
    const [oldKey, currentKey] = await Promise.all([
      openpgp.readPrivateKey({ armoredKey: old.privateKey }),
      openpgp.readPrivateKey({ armoredKey: current.privateKey }),
    ]);
    const ownKeys = [currentKey, oldKey];
    const sentBeforeRotation = await openpgp.encrypt({
      message: await openpgp.createMessage({
        text: "signed before the rotation",
      }),
      encryptionKeys: oldKey.toPublic(),
      signingKeys: oldKey,
    });
    const verify = async (
      verificationKeys: openpgp.Key | openpgp.Key[] | undefined,
    ) => {
      const { signatures } = await openpgp.decrypt({
        message: await openpgp.readMessage({
          armoredMessage: sentBeforeRotation,
        }),
        decryptionKeys: ownKeys,
        verificationKeys,
      });
      return signatures[0]?.verified.then(
        () => true,
        () => false,
      );
    };
    const selfSender = await openpgp.readKey({ armoredKey: current.publicKey });
    const otherSender = await openpgp.readKey({
      armoredKey: stranger.publicKey,
    });

    await expect(verify(selfSender)).resolves.toBe(false);
    await expect(
      verify(mailVerificationKeys(selfSender, ownKeys, true)),
    ).resolves.toBe(true);
    // A sender that is not this account keeps the one key it is pinned to, even when that key is ours.
    expect(mailVerificationKeys(selfSender, ownKeys, false)).toBe(selfSender);
    await expect(
      verify(mailVerificationKeys(selfSender, ownKeys, false)),
    ).resolves.toBe(false);
    expect(mailVerificationKeys(otherSender, ownKeys, true)).toBe(otherSender);
    await expect(
      verify(mailVerificationKeys(otherSender, ownKeys, true)),
    ).resolves.toBe(false);
    expect(mailVerificationKeys(undefined, ownKeys, true)).toBeUndefined();
  }, 60_000);

  it("keeps mixed post-quantum and classical recipients on SEIPDv1 so both can read", async () => {
    const pq = await openpgp.readKey({
      armoredKey: (
        await rekeyMailKeys(
          {
            vault: {
              ...fixture.expectedVault,
              publicKeyFingerprint: fixture.expectedVault.publicKeyFingerprint,
            },
            passphrase: fixture.passphrase,
            newPassphrase: generateVaultSecret(),
            userIDs: [{ name: "Mixed", email: "mixed@solace.test" }],
          },
          openpgp,
        )
      ).publicKeyArmored,
    });
    const classical = await openpgp.generateKey({
      ...MAIL_PGP_KEY_GENERATION_PROFILE,
      userIDs: [{ email: "legacy@solace.test" }],
      format: "object",
    });
    const mixed = await openpgp.encrypt({
      message: await openpgp.createMessage({ text: "mixed" }),
      encryptionKeys: [pq, classical.publicKey],
    });
    expect(
      (await packets(mixed)).map(({ tag, version, algorithm }) => [
        tag,
        version,
        algorithm,
      ]),
    ).toEqual([
      [1, 3, 35],
      [1, 3, 18],
      [18, 1, undefined],
    ]);
    const legacyRead = await openpgp.decrypt({
      message: await openpgp.readMessage({ armoredMessage: mixed }),
      decryptionKeys: classical.privateKey,
      format: "utf8",
    });
    expect(legacyRead.data).toBe("mixed");
  }, 60_000);
});
