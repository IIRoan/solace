import { accountWithHistory } from "./account-key-fixture";
import { webcrypto } from "node:crypto";
import { createE2eeModule } from "../e2ee-module";
import type { CryptoProvider } from "../crypto-provider";
import { getAccountKeyVersion } from "../account-key-ring";
import {
  decryptEntityName,
  isEncryptedJsonPayload,
  decryptEventContent,
} from "../payloads";
import { accountKeyRingCovers } from "../device-key";
import { stubArgon2id } from "./envelope-fixtures";

// Node's WebCrypto implements the shared provider with narrower platform types.
const crypto = webcrypto as unknown as CryptoProvider;
const e2ee = createE2eeModule(crypto, { argon2id: stubArgon2id });

it("refuses a current-format payload sealed to a retired root", async () => {
  const retired = await e2ee.generateAccountKey();
  const current = await accountWithHistory(e2ee, retired);
  const old = await e2ee.encryptJsonPayload(retired, "legacy", "secret");
  await expect(e2ee.decryptJsonPayload(current, old, "secret")).resolves.toBe(
    "legacy",
  );
  await expect(
    e2ee.decryptJsonPayload(current, { ...old, version: 2 }, "secret"),
  ).rejects.toThrow();
  await expect(
    e2ee.decryptJsonPayload(retired, { ...old, version: 2 }, "secret"),
  ).rejects.toThrow();
});

it("proves key continuity for the whole local history before it can be replaced", async () => {
  const local = await e2ee.generateAccountKey();
  const current = await accountWithHistory(e2ee, local);
  expect(await accountKeyRingCovers(e2ee, local, current)).toBe(true);
  expect(await accountKeyRingCovers(e2ee, current, current)).toBe(true);
  const divergent = await accountWithHistory(
    e2ee,
    await e2ee.generateAccountKey(),
  );
  expect(await accountKeyRingCovers(e2ee, local, divergent)).toBe(false);
  expect(await accountKeyRingCovers(e2ee, current, divergent)).toBe(false);
});

it("keeps legacy data readable while the retired account key cannot open new content", async () => {
  const old = await e2ee.generateAccountKey();
  const before = await e2ee.encryptJsonPayload(old, { title: "old" }, "event");
  const current = await accountWithHistory(e2ee, old);
  const after = await e2ee.encryptJsonPayload(
    current,
    { title: "new" },
    "event",
  );
  expect(current).not.toBe(old);
  expect(getAccountKeyVersion(current)).toBe(2);
  expect(await e2ee.decryptJsonPayload(current, before, "event")).toEqual({
    title: "old",
  });
  await expect(e2ee.decryptJsonPayload(old, after, "event")).rejects.toThrow();
  await expect(
    e2ee.decryptJsonPayload(current, before, "other"),
  ).rejects.toThrow();
});

it("restores the current and retired keys through a password envelope on another module", async () => {
  const old = await e2ee.generateAccountKey();
  const current = await accountWithHistory(e2ee, old);
  const search = await e2ee.generateBlindIndexKey();
  const envelope = await e2ee.createPasswordEnvelope(
    current,
    search,
    "test password",
  );
  expect(envelope.keyVersion).toBe(2);
  const other = createE2eeModule(crypto, { argon2id: stubArgon2id });
  const restored = await other.unwrapPasswordEnvelope(
    "test password",
    envelope,
  );
  expect(getAccountKeyVersion(restored.accountKey)).toBe(2);
  for (const key of [old, current]) {
    const payload = await e2ee.encryptJsonPayload(key, "readable", "content");
    expect(
      await other.decryptJsonPayload(restored.accountKey, payload, "content"),
    ).toBe("readable");
  }
  expect(
    await other.createBlindIndexTokens(
      restored.blindIndexKey,
      "stable import id",
    ),
  ).toEqual(await e2ee.createBlindIndexTokens(search, "stable import id"));
  await expect(
    other.unwrapPasswordEnvelope("wrong", envelope),
  ).rejects.toThrow();
});

it("stores only ciphertext for a local symmetric device key and binds the two key purposes", async () => {
  const account = await accountWithHistory(
    e2ee,
    await e2ee.generateAccountKey(),
  );
  const search = await e2ee.generateBlindIndexKey();
  const local = await e2ee.generateDeviceWrappingKey();
  expect(local.extractable).toBe(false);
  const wrappedAccount = await e2ee.wrapSymmetricKey(account, local);
  const wrappedSearch = await e2ee.wrapSymmetricKey(search, local);
  const restored = await e2ee.unwrapAccountKey(wrappedAccount, local);
  expect(getAccountKeyVersion(restored)).toBe(2);
  const data = await e2ee.encryptJsonPayload(account, "private");
  expect(await e2ee.decryptJsonPayload(restored, data)).toBe("private");
  await expect(e2ee.unwrapAccountKey(wrappedSearch, local)).rejects.toThrow();
  await expect(
    e2ee.unwrapBlindIndexKey(wrappedAccount, local),
  ).rejects.toThrow();
  const wrong = await e2ee.generateDeviceWrappingKey();
  await expect(e2ee.unwrapAccountKey(wrappedAccount, wrong)).rejects.toThrow();
});

it("still reads RSA device copies and legacy password envelopes", async () => {
  const account = await e2ee.generateAccountKey();
  const search = await e2ee.generateBlindIndexKey();
  const rsa = await globalThis.crypto.subtle.generateKey(
    {
      name: "RSA-OAEP",
      modulusLength: 4096,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    false,
    ["wrapKey", "unwrapKey"],
  );
  const bytes = await globalThis.crypto.subtle.wrapKey(
    "raw",
    account,
    rsa.publicKey,
    { name: "RSA-OAEP" },
  );
  const wrapped = Buffer.from(bytes).toString("base64url");
  const restored = await e2ee.unwrapAccountKey(wrapped, rsa.privateKey);
  const data = await e2ee.encryptJsonPayload(account, "legacy");
  expect(await e2ee.decryptJsonPayload(restored, data)).toBe("legacy");
  await expect(
    e2ee.wrapSymmetricKey(
      await accountWithHistory(e2ee, account),
      rsa.publicKey,
    ),
  ).rejects.toThrow("require local AES");
  await expect(e2ee.wrapSymmetricKey(account, rsa.publicKey)).rejects.toThrow(
    "require local AES",
  );
  const envelope = await e2ee.createPasswordEnvelope(
    account,
    search,
    "legacy password",
  );
  const fromPassword = await e2ee.unwrapPasswordEnvelope(
    "legacy password",
    envelope,
  );
  expect(getAccountKeyVersion(fromPassword.accountKey)).toBe(1);
  expect(await e2ee.decryptJsonPayload(fromPassword.accountKey, data)).toBe(
    "legacy",
  );
});

it.each([0, -1, 1.5, NaN, Infinity])(
  "rejects invalid ciphertext version %s without trying retired keys",
  async (version) => {
    const old = await e2ee.generateAccountKey();
    const current = await accountWithHistory(e2ee, old);
    const payload = {
      ...(await e2ee.encryptJsonPayload(old, "legacy")),
      version,
    };
    expect(isEncryptedJsonPayload(payload)).toBe(false);
    await expect(e2ee.decryptJsonPayload(current, payload)).rejects.toThrow(
      "Invalid encrypted content version",
    );
  },
);

it.each(["calendar", "category"] as const)(
  "keeps legacy %s names readable but refuses a retired key for a new name format",
  async (kind) => {
    const old = await e2ee.generateAccountKey();
    const current = await accountWithHistory(e2ee, old);
    for (const [key, version, expected] of [
      [old, 1, "Private name"],
      [current, 2, "Private name"],
      [old, 2, null],
    ] as const) {
      const encryptedName = JSON.stringify(
        await e2ee.encryptJsonPayload(
          key,
          { name: "Private name" },
          `${kind}-name:v${version}`,
        ),
      );
      await expect(
        decryptEntityName(e2ee, { accountKey: current }, kind, {
          encryptedName,
          encryptionKeyVersion: version,
        }),
      ).resolves.toBe(expected);
    }
  },
);

it("retains pre-migration row-bound event content", async () => {
  const old = await e2ee.generateAccountKey();
  const current = await accountWithHistory(e2ee, old);
  const encryptedContent = JSON.stringify(
    await e2ee.encryptJsonPayload(
      old,
      { title: "Legacy event" },
      "event-content:v2:event-opaque",
    ),
  );
  await expect(
    decryptEventContent(
      e2ee,
      { accountKey: current },
      { id: "event-opaque", encryptedContent, encryptionKeyVersion: 2 },
      true,
    ),
  ).resolves.toMatchObject({ title: "Legacy event" });
});
