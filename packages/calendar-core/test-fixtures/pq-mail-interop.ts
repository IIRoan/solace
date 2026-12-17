import { rekeyMailKeys } from "./mail-key-history";
import { beforeAll, expect, it } from "@jest/globals";
import {
  generatePostQuantumMailKey,
  hasPostQuantumMailSignatures,
  isPostQuantumMailKey,
} from "../src/mail-key-rotation";
import { inspectMailPublicKey } from "../src/mail-pgp-key-inspection";
import { encryptMailForRecipients } from "../src/mail-pgp-encryption";

/** Exercises each platform's actual OpenPGP implementation with real hybrid keys and signatures. */
export function testPostQuantumMailInterop(
  pgp: typeof import("openpgp"),
): void {
  const email = "pq-signing@solace.test";
  const userIDs = [{ name: "Synthetic signing fixture", email }];
  const oldPassphrase = "synthetic-old-vault-secret";
  const newPassphrase = "synthetic-new-vault-secret";
  let previous: import("openpgp").PrivateKey;
  let current: import("openpgp").PrivateKey;
  let classical: import("openpgp").PrivateKey;

  beforeAll(async () => {
    const old = await pgp.generateKey({
      type: "curve25519",
      subkeys: [{ type: "pqc" }],
      userIDs,
      passphrase: oldPassphrase,
      config: {
        aeadProtect: true,
        preferredSymmetricAlgorithm: 9,
        preferredAEADAlgorithm: 2,
      },
      format: "armored",
    });
    previous = await pgp.decryptKey({
      privateKey: await pgp.readPrivateKey({ armoredKey: old.privateKey }),
      passphrase: oldPassphrase,
    });
    const rekeyed = await rekeyMailKeys(
      {
        vault: {
          publicKeyArmored: old.publicKey,
          publicKeyFingerprint: previous.getFingerprint().toUpperCase(),
          encryptedPrivateKeyArmored: old.privateKey,
          createdAt: "2026-01-01T00:00:00.000Z",
          vaultVersion: 2,
        },
        passphrase: oldPassphrase,
        newPassphrase,
        userIDs,
      },
      pgp,
    );
    current = await pgp.decryptKey({
      privateKey: await pgp.readPrivateKey({
        armoredKey: rekeyed.privateKeyArmored,
      }),
      passphrase: newPassphrase,
    });
    const historical = rekeyed.previousKeys[0];
    if (!historical) throw new Error("Historical signing fixture missing");
    const restored = await pgp.decryptKey({
      privateKey: await pgp.readPrivateKey({
        armoredKey: historical.privateKeyArmored,
      }),
      passphrase: newPassphrase,
    });
    expect(restored.getFingerprint()).toBe(previous.getFingerprint());
    await expect(
      pgp.decryptKey({
        privateKey: await pgp.readPrivateKey({
          armoredKey: historical.privateKeyArmored,
        }),
        passphrase: oldPassphrase,
      }),
    ).rejects.toThrow();
    const legacy = await pgp.generateKey({
      type: "ecc",
      curve: "curve25519Legacy",
      userIDs,
      format: "armored",
    });
    classical = await pgp.readPrivateKey({ armoredKey: legacy.privateKey });
  }, 30_000);

  it("generates v6 hybrid signing certificates and accepts the authenticated successor", async () => {
    expect(current.keyPacket.version).toBe(6);
    expect(current.keyPacket.algorithm).toBe(30);
    expect(current.subkeys.map((key) => key.keyPacket.algorithm)).toEqual([35]);
    expect(isPostQuantumMailKey(current)).toBe(true);
    expect(hasPostQuantumMailSignatures(current)).toBe(true);
    expect(hasPostQuantumMailSignatures(previous)).toBe(false);
    const publicKeyArmored = current.toPublic().armor();
    expect(publicKeyArmored.length).toBeGreaterThan(16_384);
    const inspected = await inspectMailPublicKey(
      {
        armoredKey: publicKeyArmored,
        knownArmoredKey: previous.toPublic().armor(),
        certifiedAddress: email,
        forEncryption: true,
      },
      pgp,
    );
    expect(inspected.certifiedByKnown).toBe(true);
  });

  it("isolates concurrent accounts and their primary and subkey passphrases", async () => {
    const generated = await Promise.all(
      ["synthetic-first-secret", "synthetic-second-secret"].map(
        async (passphrase) => {
          const key = await generatePostQuantumMailKey(
            { userIDs, passphrase },
            pgp,
          );
          return { ...key, passphrase };
        },
      ),
    );
    for (const key of generated) {
      const opened = await pgp.decryptKey({
        privateKey: await pgp.readPrivateKey({ armoredKey: key.privateKey }),
        passphrase: key.passphrase,
      });
      expect(opened.isDecrypted()).toBe(true);
      expect(
        opened.subkeys.every((subkey) => subkey.keyPacket.isDecrypted()),
      ).toBe(true);
      await expect(
        pgp.decryptKey({
          privateKey: await pgp.readPrivateKey({ armoredKey: key.privateKey }),
          passphrase: `${key.passphrase}-incorrect`,
        }),
      ).rejects.toThrow();
    }
  });

  it("decrypts and verifies hybrid signed content through the shared recipient encryption path", async () => {
    const result = await encryptMailForRecipients(
      {
        plaintext: "Synthetic PQ-signed content",
        recipientPublicKeysArmored: [
          current.toPublic().armor(),
          previous.toPublic().armor(),
        ],
        requirePostQuantum: true,
      },
      { signingKey: current, isCurrent: () => true },
      pgp,
    );
    for (const decryptionKeys of [current, previous]) {
      const opened = await pgp.decrypt({
        message: await pgp.readMessage({
          armoredMessage: result.armoredMessage,
        }),
        decryptionKeys,
        verificationKeys: current.toPublic(),
      });
      expect(opened.data).toBe("Synthetic PQ-signed content");
      expect(opened.signatures).toHaveLength(1);
      await expect(opened.signatures[0]?.verified).resolves.toBe(true);
    }
  });

  it("rejects mixed classical recipients when the caller requires PQ protection", async () => {
    await expect(
      encryptMailForRecipients(
        {
          plaintext: "Synthetic protected content",
          recipientPublicKeysArmored: [
            current.toPublic().armor(),
            classical.toPublic().armor(),
          ],
          requirePostQuantum: true,
        },
        { signingKey: current, isCurrent: () => true },
        pgp,
      ),
    ).rejects.toThrow("recipient needs updated encryption");
    await expect(
      encryptMailForRecipients(
        {
          plaintext: "Synthetic protected content",
          recipientPublicKeysArmored: [],
          requirePostQuantum: true,
        },
        { signingKey: current, isCurrent: () => true },
        pgp,
      ),
    ).rejects.toThrow();
  });

  it("refuses a symmetric cipher downgrade despite a post-quantum recipient key", async () => {
    await expect(
      encryptMailForRecipients(
        {
          plaintext: "Synthetic protected content",
          recipientPublicKeysArmored: [current.toPublic().armor()],
          requirePostQuantum: true,
        },
        { signingKey: current, isCurrent: () => true },
        {
          ...pgp,
          generateSessionKey: async () => ({
            data: new Uint8Array(16),
            algorithm: "aes128",
          }),
        },
      ),
    ).rejects.toThrow("cannot use AES-256");
  });

  it("refuses an authenticated successor that removes PQ signatures", async () => {
    const downgraded = await previous.signAllUsers([current]);
    const inspected = await inspectMailPublicKey(
      {
        armoredKey: downgraded.toPublic().armor(),
        knownArmoredKey: current.toPublic().armor(),
        certifiedAddress: email,
        forEncryption: true,
      },
      pgp,
    );
    expect(inspected.certifiedByKnown).toBeUndefined();
  });

  it("rejects a tampered body under a real hybrid detached signature", async () => {
    const signature = await pgp.sign({
      message: await pgp.createMessage({ text: "Synthetic signed body" }),
      signingKeys: current,
      detached: true,
      format: "armored",
    });
    const result = await pgp.verify({
      message: await pgp.createMessage({ text: "Modified synthetic body" }),
      signature: await pgp.readSignature({ armoredSignature: signature }),
      verificationKeys: current.toPublic(),
    });
    await expect(result.signatures[0]?.verified).rejects.toThrow();
  });
}
