import { rekeyMailKeys } from "../../test-fixtures/mail-key-history";
import { describe, expect, it } from "@jest/globals";
import * as openpgp from "openpgp";
import {
  isPostQuantumMailKey,
  mailVerificationKeys,
  supportsPostQuantumMailKeys,
} from "../mail-key-rotation";
import {
  inspectMailPublicKey,
  MAIL_PGP_KEY_GENERATION_PROFILE,
  splitArmoredPublicKeys,
  userIdAddress,
} from "../mail-pgp-key-inspection";

const ALICE = "alice@solace.test";
const BOB = "bob@solace.test";

function classical(email: string) {
  return openpgp.generateKey({
    ...MAIL_PGP_KEY_GENERATION_PROFILE,
    userIDs: [{ name: "Synthetic", email }],
    format: "object",
  });
}

function postQuantum(email: string) {
  // Typings of this OpenPGP.js release lack the "pqc" subkey type.
  return openpgp.generateKey({
    type: "curve25519",
    subkeys: [{ type: "pqc" as never }],
    userIDs: [{ name: "Synthetic", email }],
    format: "object",
  });
}

async function certifiedByKnown(
  armoredKey: string,
  knownArmoredKey: string,
  certifiedAddress = ALICE,
) {
  const inspected = await inspectMailPublicKey(
    { armoredKey, knownArmoredKey, forEncryption: true, certifiedAddress },
    openpgp,
  );
  return inspected.certifiedByKnown === true;
}

describe("key rotation certification", () => {
  it("accepts a replacement only when the pinned key certified a self-certified user ID naming the exact address", async () => {
    const [old, next, stranger, bobNext] = await Promise.all([
      classical(ALICE),
      postQuantum(ALICE),
      classical(ALICE),
      postQuantum(BOB),
    ]);
    const known = old.publicKey.armor();
    const certified = (await next.privateKey.signAllUsers([old.privateKey]))
      .toPublic()
      .armor();
    const byStranger = (
      await next.privateKey.signAllUsers([stranger.privateKey])
    )
      .toPublic()
      .armor();
    const bobCertified = (
      await bobNext.privateKey.signAllUsers([old.privateKey])
    )
      .toPublic()
      .armor();

    await expect(certifiedByKnown(certified, known)).resolves.toBe(true);
    await expect(certifiedByKnown(next.publicKey.armor(), known)).resolves.toBe(
      false,
    );
    await expect(certifiedByKnown(byStranger, known)).resolves.toBe(false);
    await expect(certifiedByKnown(certified, known, BOB)).resolves.toBe(false);
    await expect(certifiedByKnown(bobCertified, known)).resolves.toBe(false);
  }, 60_000);

  it("reads only a whole address or one terminal bracketed address from a user ID, like the API", () => {
    expect(userIdAddress("Owner <Alice@Solace.test>")).toBe(ALICE);
    expect(userIdAddress("<alice@solace.test>")).toBe(ALICE);
    expect(userIdAddress(" alice@solace.test ")).toBe(ALICE);
    for (const malformed of [
      "Owner <alice@solace.test> trailing",
      "<bob@solace.test> <alice@solace.test>",
      "Owner <alice@solace.test>>",
      "Owner <alice@solace.test",
      "Owner alice@solace.test",
      "Owner <alice@@solace.test>",
    ])
      expect(userIdAddress(malformed)).toBeNull();
  });

  it("accepts a certified replacement whose user ID is only the bracketed address", async () => {
    const [old, next] = await Promise.all([
      classical(ALICE),
      openpgp.generateKey({
        type: "curve25519",
        subkeys: [{ type: "pqc" as never }],
        userIDs: [{ email: ALICE }],
        format: "object",
      }),
    ]);
    const certified = (await next.privateKey.signAllUsers([old.privateKey]))
      .toPublic()
      .armor();
    await expect(
      certifiedByKnown(certified, old.publicKey.armor()),
    ).resolves.toBe(true);
  }, 60_000);

  it("has every earlier vault key certify the key a rotation creates", async () => {
    expect(supportsPostQuantumMailKeys(openpgp)).toBe(true);
    const old = await openpgp.generateKey({
      ...MAIL_PGP_KEY_GENERATION_PROFILE,
      userIDs: [{ name: "Synthetic", email: ALICE }],
      passphrase: "synthetic-old-secret",
      format: "armored",
    });
    const oldPublic = await openpgp.readKey({ armoredKey: old.publicKey });
    const rotated = await rekeyMailKeys(
      {
        vault: {
          publicKeyArmored: old.publicKey,
          publicKeyFingerprint: oldPublic.getFingerprint().toUpperCase(),
          encryptedPrivateKeyArmored: old.privateKey,
          vaultVersion: 1,
          createdAt: "2026-11-30T12:00:00.000Z",
        },
        passphrase: "synthetic-old-secret",
        newPassphrase: "synthetic-new-secret",
        userIDs: [{ name: "Synthetic", email: ALICE }],
      },
      openpgp,
    );
    expect(
      isPostQuantumMailKey(
        await openpgp.readKey({ armoredKey: rotated.publicKeyArmored }),
      ),
    ).toBe(true);
    await expect(
      certifiedByKnown(rotated.publicKeyArmored, old.publicKey),
    ).resolves.toBe(true);
  }, 60_000);
});

describe("sender key values", () => {
  it("splits a value holding the current key and the keys it replaced, within the history cap", async () => {
    const [current, earlier] = await Promise.all([
      classical(ALICE),
      classical(ALICE),
    ]);
    const blocks = splitArmoredPublicKeys(
      `${current.publicKey.armor()}\n${earlier.publicKey.armor()}`,
    );
    expect(blocks).toHaveLength(2);
    expect(() => splitArmoredPublicKeys("not a key")).toThrow(
      "Invalid public mail key.",
    );
    expect(() =>
      splitArmoredPublicKeys(Array(11).fill(blocks[0]).join("\n")),
    ).toThrow("Invalid public mail key.");
    const keys = await Promise.all(
      blocks.map((armoredKey) => openpgp.readKey({ armoredKey })),
    );
    expect(mailVerificationKeys(keys, [current.privateKey], true)).toBe(keys);
  }, 60_000);
});

it("does not silently approve a post-quantum to classical successor", async () => {
  const old = await postQuantum(ALICE);
  const next = await classical(ALICE);
  const signed = await next.privateKey.signAllUsers([old.privateKey]);
  await expect(
    certifiedByKnown(signed.toPublic().armor(), old.publicKey.armor()),
  ).resolves.toBe(false);
}, 60_000);

it("checks primary-key revocation even for signature-only inspection", async () => {
  const key = await classical(ALICE);
  const revoked = await openpgp.revokeKey({
    key: key.privateKey,
    format: "object",
  });
  await expect(
    inspectMailPublicKey(
      { armoredKey: revoked.publicKey.armor(), forEncryption: false },
      openpgp,
    ),
  ).rejects.toThrow();
});

it("retains an expired historical private key without making it block rotation", async () => {
  const active = await classical(ALICE);
  const expired = await openpgp.generateKey({
    ...MAIL_PGP_KEY_GENERATION_PROFILE,
    userIDs: [{ email: ALICE }],
    date: new Date("2020-01-01T00:00:00.000Z"),
    keyExpirationTime: 60,
    format: "object",
  });
  const rotated = await rekeyMailKeys(
    {
      vault: {
        publicKeyArmored: active.publicKey.armor(),
        publicKeyFingerprint: active.publicKey.getFingerprint(),
        encryptedPrivateKeyArmored: active.privateKey.armor(),
        vaultVersion: 1,
        createdAt: new Date().toISOString(),
        previousKeys: [
          {
            publicKeyFingerprint: expired.publicKey.getFingerprint(),
            privateKeyArmored: expired.privateKey.armor(),
          },
        ],
      },
      passphrase: "unused-unprotected-fixture",
      newPassphrase: "synthetic-new-secret",
      userIDs: [{ email: ALICE, name: "Synthetic" }],
    },
    openpgp,
  );
  expect(rotated.previousKeys).toHaveLength(2);
  await expect(
    certifiedByKnown(rotated.publicKeyArmored, active.publicKey.armor()),
  ).resolves.toBe(true);
  const retained = rotated.previousKeys.find(
    (key) =>
      key.publicKeyFingerprint ===
      expired.publicKey.getFingerprint().toUpperCase(),
  );
  if (!retained) throw new Error("Missing retained key");
  const privateKey = await openpgp.readPrivateKey({
    armoredKey: retained.privateKeyArmored,
  });
  await expect(
    openpgp.decryptKey({ privateKey, passphrase: "synthetic-new-secret" }),
  ).resolves.toBeDefined();
}, 60_000);

it("binds a first-contact key to the claimed sender address", async () => {
  const key = await classical(BOB);
  await expect(
    inspectMailPublicKey(
      {
        armoredKey: key.publicKey.armor(),
        certifiedAddress: ALICE,
        forEncryption: true,
      },
      openpgp,
    ),
  ).rejects.toThrow("does not name");
});
