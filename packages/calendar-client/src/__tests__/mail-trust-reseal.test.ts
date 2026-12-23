import { expect, it, jest } from "@jest/globals";
import { webcrypto } from "node:crypto";
import {
  createE2eeModule,
  parseEncryptedJsonPayload,
  type CryptoProvider,
} from "@workspace/e2ee";
import { accountWithHistory } from "../../../e2ee/src/__tests__/account-key-fixture";
import { MailTrustStore } from "../../test-fixtures/mail-trust";
import { HttpClient } from "../http-client";
import {
  createMailTrustAnchor,
  MailTrustClient,
  resealMailTrustHistory,
  type PutMailTrustRequest,
} from "../mail-trust";
import { spyOnRequests } from "./spy-on-requests";

// Node WebCrypto has the same implementation with different DOM declarations.
const crypto = createE2eeModule(webcrypto as unknown as CryptoProvider);
const FINGERPRINTS: Record<string, string> = {
  "PUBLIC-A": "A".repeat(40),
  "PUBLIC-B": "B".repeat(40),
};
const ALICE = "alice@solace.test";
const OUTSIDE = "friend@example.test";

function versionOf(ciphertext: string | null | undefined) {
  return parseEncryptedJsonPayload((ciphertext ?? "").replace(/^mt1\./, ""))
    ?.version;
}

async function setup() {
  const retired = await crypto.generateAccountKey();
  const current = await accountWithHistory(crypto, retired);
  const store = new MailTrustStore();
  const write = jest.fn(async (body: PutMailTrustRequest) =>
    store.commit(body),
  );
  const anchors = new Map<string, string>();
  const device = (key: CryptoKey, name: string) => {
    const cipher = {
      encryptJson: async (value: unknown, aad: string) =>
        JSON.stringify(await crypto.encryptJsonPayload(key, value, aad)),
      decryptJson: async (encrypted: string, aad: string) => {
        const payload = parseEncryptedJsonPayload(encrypted);
        return payload
          ? crypto.decryptJsonPayload(key, payload, aad).catch(() => null)
          : null;
      },
    };
    const anchor = createMailTrustAnchor({
      accountId: "user-a",
      ...cipher,
      readCiphertext: async () => anchors.get(name) ?? null,
      writeCiphertext: async (value) => void anchors.set(name, value),
    });
    return new MailTrustClient({
      accountId: "user-a",
      isCurrent: () => true,
      ...cipher,
      read: store.read,
      readRecord: async (id) => {
        const record = store.records.get(id);
        if (!record) throw { statusCode: 404 };
        return record;
      },
      write,
      readAnchor: anchor.read,
      markEstablished: anchor.mark,
      inspectKey: async (armored) => ({
        fingerprint: FINGERPRINTS[armored] ?? "",
        publicKeyArmored: armored,
      }),
    });
  };
  const old = device(retired, "phone");
  await old.ensureRecipient(ALICE, "PUBLIC-A");
  await old.reviewExternalSigner(
    OUTSIDE,
    { fingerprint: "B".repeat(40), publicKeyArmored: "PUBLIC-B" },
    async () => "approve",
  );
  // Another device opened the mailbox before the account key changed, so its revision mark is old too.
  await device(retired, "laptop").hasSavedKey([ALICE]);
  write.mockClear();
  return {
    anchors,
    store,
    write,
    phone: device(current, "phone"),
    laptop: device(current, "laptop"),
    retiredOnly: device(retired, "phone"),
  };
}

it("moves saved keys and both devices' revision marks off the retired account key", async () => {
  const { anchors, store, write, phone, laptop } = await setup();
  const replayed = store.row;
  const replayedRecords = new Map(store.records);
  expect(versionOf(replayed)).toBe(1);

  await phone.resealHistory();

  expect(write).toHaveBeenCalledTimes(1);
  expect(
    [store.row, ...store.records.values(), anchors.get("phone")].map(versionOf),
  ).toEqual([2, 2, 2, 2]);
  expect(await phone.lookupVerificationKey(ALICE)).toBe("PUBLIC-A");
  expect(await phone.hasExternalSigner(OUTSIDE)).toBe(true);
  await phone.resealHistory();
  expect(write).toHaveBeenCalledTimes(1);

  // The server has nothing left to count, but opening Mail on the laptop still renews its own mark.
  expect(versionOf(anchors.get("laptop"))).toBe(1);
  await laptop.renewRevisionMark();
  expect(versionOf(anchors.get("laptop"))).toBe(2);
  expect(await laptop.lookupVerificationKey(ALICE)).toBe("PUBLIC-A");

  // A server that puts the old history back is refused on both devices, and nothing freshens it.
  store.row = replayed;
  store.records.clear();
  replayedRecords.forEach((value, id) => store.records.set(id, value));
  for (const client of [phone, laptop])
    await expect(client.resealHistory()).rejects.toMatchObject({
      problem: { kind: "rollback" },
    });
  expect(store.row).toBe(replayed);
  expect(write).toHaveBeenCalledTimes(1);
});

it("leaves a newer change by another device in place and finishes on the next start", async () => {
  const { store, write, phone, laptop } = await setup();
  write.mockImplementationOnce(async (body) => {
    await laptop.ensureRecipient("carol@solace.test", "PUBLIC-B");
    return store.commit(body);
  });
  await expect(phone.resealHistory()).rejects.toMatchObject({
    statusCode: 409,
  });
  expect(await phone.hasSavedKey(["carol@solace.test"])).toBe(true);
  await phone.resealHistory();
  expect([store.row, ...store.records.values()].map(versionOf)).toEqual([
    2, 2, 2, 2,
  ]);
  expect(await phone.lookupVerificationKey("carol@solace.test")).toBe(
    "PUBLIC-B",
  );
});

it("never saves a replayed history as the newest one while this device cannot read its revision mark", async () => {
  const { anchors, store, write, phone } = await setup();
  const old = store.row;
  anchors.set("phone", "unreadable");
  await phone.resealHistory();
  expect(write).not.toHaveBeenCalled();
  expect(store.row).toBe(old);
});

it("moves every other saved key when one no longer opens, and leaves that one as it is", async () => {
  const { store, write, phone } = await setup();
  const [damaged] = store.records.keys();
  if (!damaged) throw new Error("Missing saved key");
  const payload = parseEncryptedJsonPayload(store.records.get(damaged) ?? "");
  const ciphertext = JSON.stringify({ ...payload, ciphertext: "damaged" });
  store.records.set(damaged, ciphertext);

  await phone.resealHistory();
  await phone.resealHistory();

  expect(write).toHaveBeenCalledTimes(1);
  expect(store.records.get(damaged)).toBe(ciphertext);
  expect(versionOf(store.row)).toBe(2);
  expect([...store.records.values()].map(versionOf).sort()).toEqual([1, 2]);
  expect(await phone.hasSavedKey([ALICE])).toBe(true);
});

it("writes nothing from a session that only holds the retired key", async () => {
  const { write, retiredOnly } = await setup();
  await retiredOnly.resealHistory();
  expect(write).not.toHaveBeenCalled();
});

it("moves the history when the server counts records under the retired key, and otherwise only renews this device's mark", async () => {
  const client = new HttpClient({ baseURL: "http://api.test", retries: 0 });
  const get = spyOnRequests(client, "get");
  const trust = {
    resealHistory: jest.fn(async () => undefined),
    renewRevisionMark: jest.fn(async () => undefined),
  };
  const answer = (accountKeyVersion: number, generationOne: number, total = 2) =>
    get.mockResolvedValueOnce({
      accountKeyVersion,
      counts: [
        { kind: "calendarName", total: 4, generationOne: 4, unclassified: 0 },
        { kind: "mailTrustRecords", total, generationOne, unclassified: 0 },
      ],
    } as never);
  answer(1, 2);
  await resealMailTrustHistory(client, trust);
  answer(2, 0, 0);
  await resealMailTrustHistory(client, trust);
  expect(trust.renewRevisionMark).not.toHaveBeenCalled();
  answer(2, 0);
  await resealMailTrustHistory(client, trust);
  expect(trust.renewRevisionMark).toHaveBeenCalledTimes(1);
  expect(trust.resealHistory).not.toHaveBeenCalled();
  answer(2, 1);
  await resealMailTrustHistory(client, trust);
  expect(trust.resealHistory).toHaveBeenCalledTimes(1);
});
