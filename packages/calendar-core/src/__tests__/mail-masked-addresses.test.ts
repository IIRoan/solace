import { webcrypto } from "node:crypto";
import { describe, expect, it } from "@jest/globals";
import type { Schema } from "@workspace/api-contracts";
import type { ApiErrorCode } from "../api-error";
import { createMailboxNameCipher } from "../mail-mailbox-names";
import {
  MASKED_ADDRESS_DETAILS_AAD,
  MASKED_ADDRESS_LIMITS,
  MaskedAddressError,
  maskedAddressErrorMessage,
  maskedAddressStatus,
  maskedAddressStatusLabel,
  maskedAddressTitle,
  mergeMaskedAddressDraft,
  nextMaskedAddressExpiry,
  openMaskedAddress,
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
const record = (fields: Partial<Schema<"MailMaskedAddress">> = {}) => ({
  id: "m1",
  email: "k7qd.maple@solace.test",
  enabled: true,
  encryptedDetails: null,
  expiresAt: null,
  ...fields,
});
const refused = (code?: ApiErrorCode) => ({ error: "Refused", message: "Said by the server", statusCode: 409, code });

describe("masked address labels", () => {
  it("reach the server only as ciphertext and open on another device with the same key", async () => {
    const key = await newKey();
    const cipher = createMailboxNameCipher(aesGcm, key).withAad(MASKED_ADDRESS_DETAILS_AAD);
    const sealed = await sealMaskedAddressDetails({ label: " Shop ", note: "Order 12" }, null, cipher);
    expect(sealed).toMatch(/^enc1\./);
    expect(sealed).not.toContain("Shop");
    const otherDevice = createMailboxNameCipher(aesGcm, key).withAad(MASKED_ADDRESS_DETAILS_AAD);
    const address = await openMaskedAddress(record({ encryptedDetails: sealed }), otherDevice);
    expect(address.details).toEqual({ label: "Shop", note: "Order 12" });
  });

  it("open again at their longest, in any script", async () => {
    const cipher = createMailboxNameCipher(aesGcm, await newKey()).withAad(MASKED_ADDRESS_DETAILS_AAD);
    const details = { label: "漢".repeat(MASKED_ADDRESS_LIMITS.label), note: "漢".repeat(MASKED_ADDRESS_LIMITS.note) };
    const sealed = await sealMaskedAddressDetails(details, null, cipher);
    // The API stores at most 4096 characters.
    expect(sealed.length).toBeLessThan(4_096);
    const address = await openMaskedAddress(record({ encryptedDetails: sealed }), cipher);
    expect(address.details).toEqual(details);
  });

  it("keep keys a newer client added", async () => {
    const cipher = createMailboxNameCipher(aesGcm, await newKey()).withAad(MASKED_ADDRESS_DETAILS_AAD);
    const newer = await cipher.seal(JSON.stringify({ label: "Shop", note: "", site: "shop.example" }));
    const { details } = await openMaskedAddress(record({ encryptedDetails: newer }), cipher);
    const edited = await sealMaskedAddressDetails({ label: "Books", note: "" }, details, cipher);
    expect(JSON.parse(await cipher.open(edited))).toEqual({ label: "Books", note: "", site: "shop.example" });
  });

  it("are never shown when the server wrote them, moved a folder name there or another key sealed them", async () => {
    const folders = createMailboxNameCipher(aesGcm, await newKey());
    const cipher = folders.withAad(MASKED_ADDRESS_DETAILS_AAD);
    const foreign = createMailboxNameCipher(aesGcm, await newKey()).withAad(MASKED_ADDRESS_DETAILS_AAD);
    for (const encryptedDetails of [
      "Your bank",
      await folders.seal('{"label":"Projects"}'),
      await foreign.seal('{"label":"Other"}'),
    ]) {
      const address = await openMaskedAddress(record({ encryptedDetails }), cipher);
      expect(address.details).toBeNull();
      expect(maskedAddressTitle(address)).toBe("Label can't be opened");
    }
    expect((await openMaskedAddress(record({ encryptedDetails: "enc1.x" }), null)).details).toBeNull();
  });
});

it("tells on, off and expired apart, whatever the switch says", async () => {
  const now = Date.parse("2026-12-24T00:00:00Z");
  const status = async (fields: Partial<Schema<"MailMaskedAddress">>) =>
    maskedAddressStatus(await openMaskedAddress(record(fields), null), now);
  expect(await status({})).toBe("on");
  expect(await status({ enabled: false })).toBe("off");
  expect(await status({ expiresAt: "2026-12-24T00:00:00Z" })).toBe("expired");
  expect(await status({ expiresAt: "2026-12-24T00:00:01Z" })).toBe("on");
});

it("checks lengths and words the limit for people", () => {
  expect(validateMaskedAddressDraft({ label: "Shop", note: "" })).toEqual({});
  expect(Object.keys(validateMaskedAddressDraft({ label: "x".repeat(MASKED_ADDRESS_LIMITS.label + 1), note: "x".repeat(MASKED_ADDRESS_LIMITS.note + 1) }))).toEqual(["label", "note"]);
  expect(maskedAddressErrorMessage(refused("MASKED_ADDRESS_LIMIT"), "Fallback")).toContain("reached the limit");
  expect(maskedAddressErrorMessage(refused("NOT_FOUND"), "Fallback")).toContain("deleted on another device");
  expect(maskedAddressErrorMessage(refused("RATE_LIMITED"), "Fallback")).toContain("Try again later");
  // An outdated device or a gateway answers with the same status and has nothing to do with the limit.
  expect(maskedAddressErrorMessage(refused("CONFLICT"), "Fallback")).toBe("Fallback");
  expect(maskedAddressErrorMessage(refused(), "Fallback")).toBe("Fallback");
  expect(maskedAddressErrorMessage(new Error("Offline"), "Fallback")).toBe("Fallback");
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
    nextMaskedAddressExpiry(dates.map((expiresAt, id) => ({ id: `${id}`, email: "", enabled: true, expiresAt, details: null })), now);
  expect(expiring()).toBe(false);
  expect(expiring(null, "2026-12-23T09:00:00Z")).toBe(false);
  expect(expiring("2026-12-23T09:00:00Z", "2026-12-23T12:00:00Z", "2026-12-23T11:00:00Z")).toBe(3_600_000);
  expect(expiring("2026-12-23T10:00:00.010Z")).toBe(1_000);
  expect(expiring("2027-12-23T10:00:00Z")).toBe(86_400_000);
});

it("names the last day of an address in the user's own time zone", () => {
  const address = { id: "m1", email: "x.y@solace.test", enabled: true, expiresAt: "2026-12-30T23:30:00Z", details: null };
  const before = Date.parse("2026-12-24T00:00:00Z");
  expect(maskedAddressStatusLabel(address, before, "Europe/Amsterdam")).toBe("On until 31 Dec 2026");
  expect(maskedAddressStatusLabel(address, before, "UTC")).toBe("On until 30 Dec 2026");
  expect(maskedAddressStatusLabel({ ...address, enabled: false }, before, "UTC")).toBe("Off");
  expect(maskedAddressStatusLabel(address, Date.parse("2027-01-01T00:00:00Z"), "UTC")).toBe("Expired 30 Dec 2026");
  expect(maskedAddressStatusLabel({ ...address, expiresAt: null }, before, "UTC")).toBe("On");
});
