import { rekeyMailKeys } from "../../../../../packages/calendar-core/test-fixtures/mail-key-history";
import * as openpgp from "openpgp";
import { MAIL_PGP_KEY_GENERATION_PROFILE } from "@workspace/calendar-core";
import {
  isPostQuantumMailKey,
  mailVerificationKeys,
  supportsPostQuantumMailKeys,
} from "@workspace/calendar-core/mail-key-rotation";
import {
  createEncryptedMailVault,
  unlockEncryptedMailVault,
  type UserKeyVault,
} from "./native-vault-crypto";

jest.mock("react-native", () => ({ Platform: { OS: "ios" } }));

const fastKdf = { memoryKiB: 8192, iterations: 1, parallelism: 1 };

describe("post-quantum mail keys under the native runtime's builtins", () => {
  it("rotates a classical vault key and keeps reading mail sealed to it", async () => {
    expect(supportsPostQuantumMailKeys(openpgp)).toBe(true);
    const legacy = await openpgp.generateKey({
      type: MAIL_PGP_KEY_GENERATION_PROFILE.type,
      curve: MAIL_PGP_KEY_GENERATION_PROFILE.curve,
      userIDs: [{ email: "owner@solace.test" }],
      passphrase: "old-secret",
    });
    const legacyPublic = await openpgp.readKey({
      armoredKey: legacy.publicKey,
    });
    const vault: UserKeyVault = {
      userId: "opaque-user",
      email: "owner@solace.test",
      publicKeyArmored: legacy.publicKey,
      publicKeyFingerprint: legacyPublic.getFingerprint().toUpperCase(),
      encryptedPrivateKeyArmored: legacy.privateKey,
      kdf: "argon2id",
      kdfParams: { saltB64: "", ...fastKdf },
      vaultVersion: 1,
      createdAt: "2026-11-30T12:00:00.000Z",
    };
    const oldMail = await openpgp.encrypt({
      message: await openpgp.createMessage({ text: "before rotation" }),
      encryptionKeys: legacyPublic,
    });

    const rekeyed = await rekeyMailKeys(
      {
        vault,
        passphrase: "old-secret",
        newPassphrase: "new-secret",
        userIDs: [{ name: "Owner", email: vault.email }],
      },
      openpgp,
    );
    const next: UserKeyVault = {
      ...vault,
      publicKeyArmored: rekeyed.publicKeyArmored,
      publicKeyFingerprint: rekeyed.fingerprint,
      encryptedPrivateKeyArmored: rekeyed.privateKeyArmored,
      previousKeys: rekeyed.previousKeys,
      vaultVersion: 2,
    };
    const sealed = await createEncryptedMailVault(next, "new-secret", fastKdf);
    expect(
      JSON.parse(
        Buffer.from(sealed.encryptedVaultB64, "base64").toString("utf8"),
      ).version,
    ).toBe(2);
    const reopened = await unlockEncryptedMailVault(
      sealed.encryptedVaultB64,
      "new-secret",
      sealed.kdfParams,
    );
    expect(reopened.previousKeys).toEqual(rekeyed.previousKeys);

    const open = async (armoredKey: string) =>
      openpgp.decryptKey({
        privateKey: await openpgp.readPrivateKey({ armoredKey }),
        passphrase: "new-secret",
      });
    const decryptionKeys = [
      await open(reopened.encryptedPrivateKeyArmored),
      ...(await Promise.all(
        (reopened.previousKeys ?? []).map((key) => open(key.privateKeyArmored)),
      )),
    ];
    const current = await openpgp.readKey({
      armoredKey: reopened.publicKeyArmored,
    });
    expect(isPostQuantumMailKey(current)).toBe(true);
    const newMail = await openpgp.encrypt({
      message: await openpgp.createMessage({ text: "after rotation" }),
      encryptionKeys: current,
    });
    for (const [armoredMessage, text] of [
      [oldMail, "before rotation"],
      [newMail, "after rotation"],
    ]) {
      const read = await openpgp.decrypt({
        message: await openpgp.readMessage({ armoredMessage }),
        decryptionKeys,
        format: "utf8",
      });
      expect(read.data).toBe(text);
    }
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
      message: await openpgp.createMessage({ text: "signed before the rotation" }),
      encryptionKeys: oldKey.toPublic(),
      signingKeys: oldKey,
    });
    const verify = async (verificationKeys: openpgp.Key | openpgp.Key[] | undefined) => {
      const { signatures } = await openpgp.decrypt({
        message: await openpgp.readMessage({ armoredMessage: sentBeforeRotation }),
        decryptionKeys: ownKeys,
        verificationKeys,
      });
      return signatures[0]?.verified.then(() => true, () => false);
    };
    const selfSender = await openpgp.readKey({ armoredKey: current.publicKey });
    const otherSender = await openpgp.readKey({ armoredKey: stranger.publicKey });

    await expect(verify(selfSender)).resolves.toBe(false);
    await expect(verify(mailVerificationKeys(selfSender, ownKeys, true))).resolves.toBe(true);
    // A sender that is not this account keeps the one key it is pinned to, even when that key is ours.
    expect(mailVerificationKeys(selfSender, ownKeys, false)).toBe(selfSender);
    await expect(verify(mailVerificationKeys(selfSender, ownKeys, false))).resolves.toBe(false);
    expect(mailVerificationKeys(otherSender, ownKeys, true)).toBe(otherSender);
    await expect(verify(mailVerificationKeys(otherSender, ownKeys, true))).resolves.toBe(false);
    expect(mailVerificationKeys(undefined, ownKeys, true)).toBeUndefined();
  }, 60_000);
});
