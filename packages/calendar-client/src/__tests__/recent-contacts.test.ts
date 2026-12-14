import { describe, expect, it, jest } from "@jest/globals";
import type { RecentContactsPayload } from "@workspace/calendar-core";
import { readRecentContacts, writeRecentContacts } from "../recent-contacts";

const accountKey = {} as CryptoKey;
const sealed = { version: 1, algorithm: "AES-GCM", iv: "iv", ciphertext: "ciphertext" };
const payload: RecentContactsPayload = {
  version: 1,
  contacts: [
    {
      email: "alice@example.com",
      displayName: "Alice",
      lastUsedAt: "2026-06-19T10:00:00.000Z",
      useCount: 1,
      contexts: ["mail"],
    },
  ],
};

function fakeApi(encryptedContent: string | null = JSON.stringify(sealed)) {
  return {
    getRecentContacts: jest.fn(async () =>
      encryptedContent === null ? null : { encryptedContent, encryptionKeyVersion: 1 },
    ),
    putRecentContacts: jest.fn(async () => undefined),
  };
}

function fakeCrypto(open: () => Promise<unknown> = async () => payload) {
  return {
    decryptJsonPayload: jest.fn(open),
    encryptJsonPayload: jest.fn(async () => sealed),
  };
}

describe("readRecentContacts", () => {
  it("opens the stored record with the account key", async () => {
    const e2ee = fakeCrypto();
    await expect(readRecentContacts(fakeApi() as never, accountKey, e2ee as never)).resolves.toEqual(payload);
    expect(e2ee.decryptJsonPayload).toHaveBeenCalledWith(accountKey, sealed, "recent-contacts:v1");
  });

  it.each([
    ["nothing is stored", fakeApi(null), fakeCrypto()],
    ["the stored record is not sealed", fakeApi(JSON.stringify({ version: 1 })), fakeCrypto()],
    ["the record does not open", fakeApi(), fakeCrypto(async () => { throw new Error("bad key"); })],
  ])("is empty when %s", async (_label, api, e2ee) => {
    await expect(readRecentContacts(api as never, accountKey, e2ee as never)).resolves.toEqual({
      version: 1,
      contacts: [],
    });
  });
});

describe("writeRecentContacts", () => {
  it("seals the payload with the account key and stores it", async () => {
    const api = fakeApi();
    const e2ee = fakeCrypto();
    await writeRecentContacts(api as never, accountKey, e2ee as never, payload);
    expect(e2ee.encryptJsonPayload).toHaveBeenCalledWith(accountKey, payload, "recent-contacts:v1");
    expect(api.putRecentContacts).toHaveBeenCalledWith({
      encryptedContent: JSON.stringify(sealed),
      encryptionKeyVersion: 1,
    });
  });
});
