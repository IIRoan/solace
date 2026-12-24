import { webcrypto } from "node:crypto";
import { describe, expect, it } from "@jest/globals";
import { createMailboxNameCipher } from "../mail-mailbox-names";
import { MailServerError } from "../mail-jmap-validation";
import {
  buildMaskedAddressCreateCalls,
  buildMaskedAddressUpdateCall,
  MASKED_ADDRESS_DETAILS_AAD,
  MASKED_ADDRESS_LIMITS,
  MaskedAddressError,
  maskedAddressErrorMessage,
  maskedAddressStatus,
  maskedAddressStatusLabel,
  maskedAddressTitle,
  mergeMaskedAddressDraft,
  nextMaskedAddressExpiry,
  readMaskedAddresses,
  sealMaskedAddressDetails,
  validateMaskedAddressDraft,
} from "../mail-masked-addresses";

const aesGcm = {
  async encryptJsonPayload(key: CryptoKey, payload: unknown, aad?: string) {
    const iv = webcrypto.getRandomValues(new Uint8Array(12));
    const sealed = await webcrypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(aad) },
      key,
      new TextEncoder().encode(JSON.stringify(payload)),
    );
    return {
      version: 1,
      algorithm: "AES-GCM" as const,
      iv: Buffer.from(iv).toString("base64url"),
      ciphertext: Buffer.from(sealed).toString("base64url"),
    };
  },
  async decryptJsonPayload<T>(key: CryptoKey, payload: { iv: string; ciphertext: string }, aad?: string): Promise<T> {
    const opened = await webcrypto.subtle.decrypt(
      { name: "AES-GCM", iv: Buffer.from(payload.iv, "base64url"), additionalData: new TextEncoder().encode(aad) },
      key,
      Buffer.from(payload.ciphertext, "base64url"),
    );
    return JSON.parse(new TextDecoder().decode(opened));
  },
};
const newKey = () => webcrypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
const record = (fields: Record<string, unknown> = {}) => ({
  id: "m1",
  email: "x.y@solace.test",
  enable: true,
  description: null,
  createdAt: "2026-12-23T10:00:00Z",
  expiresAt: null,
  ...fields,
});

describe("masked address labels", () => {
  it("reach the server only as ciphertext and open on another device with the same key", async () => {
    const key = await newKey();
    const cipher = createMailboxNameCipher(aesGcm, key).withAad(MASKED_ADDRESS_DETAILS_AAD);
    const sealed = await sealMaskedAddressDetails({ label: " Shop ", note: "Order 12" }, null, cipher);
    expect(sealed).toMatch(/^enc1\./);
    expect(sealed).not.toContain("Shop");
    const otherDevice = createMailboxNameCipher(aesGcm, key).withAad(MASKED_ADDRESS_DETAILS_AAD);
    const [address] = await readMaskedAddresses({ list: [record({ description: sealed })] }, otherDevice);
    expect(address?.details).toEqual({ label: "Shop", note: "Order 12" });
  });

  it("open again at their longest, in any script", async () => {
    const cipher = createMailboxNameCipher(aesGcm, await newKey()).withAad(MASKED_ADDRESS_DETAILS_AAD);
    const details = { label: "漢".repeat(MASKED_ADDRESS_LIMITS.label), note: "漢".repeat(MASKED_ADDRESS_LIMITS.note) };
    const [address] = await readMaskedAddresses({ list: [record({ description: await sealMaskedAddressDetails(details, null, cipher) })] }, cipher);
    expect(address?.details).toEqual(details);
  });

  it("keep keys a newer client added", async () => {
    const cipher = createMailboxNameCipher(aesGcm, await newKey()).withAad(MASKED_ADDRESS_DETAILS_AAD);
    const newer = await cipher.seal(JSON.stringify({ label: "Shop", note: "", site: "shop.example" }));
    const [address] = await readMaskedAddresses({ list: [record({ description: newer })] }, cipher);
    const edited = await sealMaskedAddressDetails({ label: "Books", note: "" }, address?.details ?? null, cipher);
    expect(JSON.parse(await cipher.open(edited))).toEqual({ label: "Books", note: "", site: "shop.example" });
  });

  it("are never shown when the server wrote them, moved a folder name there or another key sealed them", async () => {
    const folders = createMailboxNameCipher(aesGcm, await newKey());
    const cipher = folders.withAad(MASKED_ADDRESS_DETAILS_AAD);
    const foreign = createMailboxNameCipher(aesGcm, await newKey()).withAad(MASKED_ADDRESS_DETAILS_AAD);
    const list = [
      record({ id: "plain", description: "Your bank" }),
      record({ id: "folder", description: await folders.seal('{"label":"Projects"}') }),
      record({ id: "foreign", description: await foreign.seal('{"label":"Other"}') }),
    ];
    const addresses = await readMaskedAddresses({ list }, cipher);
    expect(addresses.map((address) => address.details)).toEqual([null, null, null]);
    expect(maskedAddressTitle(addresses[0]!)).toBe("Label can't be opened");
    expect((await readMaskedAddresses({ list: [record({ description: "enc1.x" })] }, null))[0]?.details).toBeNull();
  });
});

it("lists the newest address first and refuses a malformed answer", async () => {
  const list = [record(), record({ id: "m2", createdAt: "2026-12-24T10:00:00Z" })];
  expect((await readMaskedAddresses({ list }, null)).map((address) => address.id)).toEqual(["m2", "m1"]);
  await expect(readMaskedAddresses({ list: [{ id: 4 }] }, null)).rejects.toThrow();
});

it("tells on, off and expired apart, whatever the switch says", async () => {
  const now = Date.parse("2026-12-24T00:00:00Z");
  const status = async (fields: Record<string, unknown>) => {
    const [address] = await readMaskedAddresses({ list: [record(fields)] }, null);
    return maskedAddressStatus(address!, now);
  };
  expect(await status({})).toBe("on");
  expect(await status({ enable: false })).toBe("off");
  expect(await status({ expiresAt: "2026-12-24T00:00:00Z" })).toBe("expired");
  expect(await status({ expiresAt: "2026-12-24T00:00:01Z" })).toBe("on");
});

it("sends the server nothing about the site: only sealed details, an expiry without fractions, or the switch", () => {
  const now = Date.parse("2026-12-23T10:00:00.123Z");
  expect(buildMaskedAddressCreateCalls("acc", { sealedDetails: null, expiry: "never", now })[0]?.[1]).toEqual({ accountId: "acc", create: { new: {} } });
  expect(buildMaskedAddressCreateCalls("acc", { sealedDetails: "enc1.a.b", expiry: "week", now })[0]?.[1]).toEqual({
    accountId: "acc",
    create: { new: { description: "enc1.a.b", expiresAt: "2026-12-30T10:00:00Z" } },
  });
  expect(buildMaskedAddressUpdateCall("acc", "m1", { enabled: false })[1]).toEqual({ accountId: "acc", update: { m1: { enable: false } } });
});

it("checks lengths and words the limit for people", () => {
  expect(validateMaskedAddressDraft({ label: "Shop", note: "" })).toEqual({});
  expect(Object.keys(validateMaskedAddressDraft({ label: "x".repeat(MASKED_ADDRESS_LIMITS.label + 1), note: "x".repeat(MASKED_ADDRESS_LIMITS.note + 1) }))).toEqual(["label", "note"]);
  expect(maskedAddressErrorMessage(new MailServerError("quota", "overQuota"), "Fallback")).toContain("limit");
  expect(maskedAddressErrorMessage(new MailServerError("gone", "notFound"), "Fallback")).toContain("deleted on another device");
  expect(maskedAddressErrorMessage(new MailServerError("forbidden", "forbidden"), "Fallback")).toBe("Fallback");
  expect(maskedAddressErrorMessage(new Error("overQuota"), "Fallback")).toBe("Fallback");
  expect(maskedAddressErrorMessage(new MaskedAddressError("Said by Solace itself."), "Fallback")).toBe("Said by Solace itself.");
});

it("keeps what another device changed meanwhile, field by field", () => {
  const opened = { label: "Shop", note: "Old note" };
  const stored = { label: "Shop", note: "Note from the phone" };
  expect(mergeMaskedAddressDraft(stored, opened, { label: "Bookshop", note: "Old note" })).toEqual({ label: "Bookshop", note: "Note from the phone" });
  expect(mergeMaskedAddressDraft(stored, opened, { label: "Shop", note: "" })).toEqual({ label: "Shop", note: "" });
});

it("waits for the next expiry only, at most a day", () => {
  const now = Date.parse("2026-12-23T10:00:00Z");
  const expiring = (...dates: (string | null)[]) =>
    nextMaskedAddressExpiry(dates.map((expiresAt, id) => ({ id: `${id}`, email: "", enabled: true, createdAt: "", expiresAt, details: null })), now);
  expect(expiring()).toBe(false);
  expect(expiring(null, "2026-12-23T09:00:00Z")).toBe(false);
  expect(expiring("2026-12-23T09:00:00Z", "2026-12-23T12:00:00Z", "2026-12-23T11:00:00Z")).toBe(3_600_000);
  expect(expiring("2026-12-23T10:00:00.010Z")).toBe(1_000);
  expect(expiring("2027-12-23T10:00:00Z")).toBe(86_400_000);
});

it("names the last day of an address in the user's own time zone", () => {
  const address = { id: "m1", email: "x.y@solace.test", enabled: true, createdAt: "", expiresAt: "2026-12-30T23:30:00Z", details: null };
  const before = Date.parse("2026-12-24T00:00:00Z");
  expect(maskedAddressStatusLabel(address, before, "Europe/Amsterdam")).toBe("On until 31 Dec 2026");
  expect(maskedAddressStatusLabel(address, before, "UTC")).toBe("On until 30 Dec 2026");
  expect(maskedAddressStatusLabel({ ...address, enabled: false }, before, "UTC")).toBe("Off");
  expect(maskedAddressStatusLabel(address, Date.parse("2027-01-01T00:00:00Z"), "UTC")).toBe("Expired 30 Dec 2026");
  expect(maskedAddressStatusLabel({ ...address, expiresAt: null }, before, "UTC")).toBe("On");
});
