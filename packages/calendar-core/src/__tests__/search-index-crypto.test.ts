import { describe, expect, it, jest } from "@jest/globals";
import { base64ToBytes, base64UrlToBytes, setBase64Decoder } from "../byte-encoding";
import {
  bytesToBase64Url,
  decryptLocalFile,
  decryptLocalJson,
  decryptSearchShard,
  encryptLocalFile,
  encryptLocalJson,
  encryptSearchShard,
  exportLocalSearchIndexKey,
  generateLocalSearchIndexKey,
  importLocalSearchIndexKey,
} from "../search-index-crypto";

describe("private search shard crypto", () => {
  it.each([0, 1, 2, 3, 0x8001, 0x10003])("preserves base64url bytes across chunks (%i)", (size) => {
    const bytes = new Uint8Array(size);
    for (let offset = 0; offset < size; offset += 32768) crypto.getRandomValues(bytes.subarray(offset, offset + 32768));
    const encoded = bytesToBase64Url(bytes);
    expect(encoded).toBe(Buffer.from(bytes).toString("base64url"));
    expect(Buffer.from(base64UrlToBytes(encoded)).equals(bytes)).toBe(true);
  });

  it("uses the native decoder for base64url and keeps rejecting malformed input", () => {
    const decode = jest.fn((_value: string) => new Uint8Array([251, 255]).buffer);
    setBase64Decoder(decode);
    try {
      expect(base64UrlToBytes("-_8")).toEqual(new Uint8Array([251, 255]));
      expect(decode).toHaveBeenCalledWith("+/8=");
      expect(() => base64UrlToBytes("-@8")).toThrow();
      expect(decode).toHaveBeenCalledTimes(1);
    } finally {
      setBase64Decoder(null);
    }
  });

  it("decodes a file on the platform, and leaves what it refuses or could misread to atob", () => {
    const decode = jest.fn((value: string) => {
      if (value === "QR==") throw new Error("Trailing bits");
      return Uint8Array.from(Buffer.from(value, "base64")).buffer;
    });
    setBase64Decoder(decode);
    try {
      expect(base64ToBytes("+/8=")).toEqual(new Uint8Array([251, 255]));
      expect(base64ToBytes("QR==")).toEqual(new Uint8Array([65]));
      expect(decode).toHaveBeenCalledTimes(2);
      expect(base64ToBytes("QUJD\nREVG")).toEqual(new TextEncoder().encode("ABCDEF"));
      for (const malformed of ["Q===", "QQ=Q", "QU@D", "QUJDR"]) expect(() => base64ToBytes(malformed)).toThrow();
      expect(decode).toHaveBeenCalledTimes(2);
    } finally {
      setBase64Decoder(null);
    }
  });

  it("opens a sealed file only whole and in the place it was sealed for", async () => {
    const key = await generateLocalSearchIndexKey();
    const bytes = new TextEncoder().encode("Private attachment");
    const sealed = await encryptLocalFile(key, bytes, "file:user-1");
    expect(Buffer.from(sealed).includes("Private")).toBe(false);
    expect(new Uint8Array(await decryptLocalFile(key, sealed, "file:user-1"))).toEqual(new Uint8Array(bytes));
    await expect(decryptLocalFile(key, sealed, "file:user-2")).rejects.toThrow();
    await expect(decryptLocalFile(key, sealed.slice(0, -1), "file:user-1")).rejects.toThrow();
  });

  it("opens a sealed value only for the account it was sealed for", async () => {
    const key = await generateLocalSearchIndexKey();
    const payload = { documents: [{ id: "calendar:1", title: "Private café planning" }] };
    const sealed = await encryptLocalJson(key, payload, "title:user-1");
    expect(Buffer.from(sealed).includes("Private")).toBe(false);
    await expect(decryptLocalJson(key, sealed, "title:user-1")).resolves.toEqual(payload);
    await expect(decryptLocalJson(key, sealed, "title:user-2")).rejects.toThrow();
  });

  it("round-trips a shard spanning multiple base64 encoding chunks", async () => {
    const key = await generateLocalSearchIndexKey();
    const payload = { body: "café".repeat(18_000) };
    const shard = await encryptSearchShard(key, payload);
    expect(shard.ciphertext).toMatch(/^[A-Za-z0-9_-]+$/);
    await expect(decryptSearchShard(key, shard)).resolves.toEqual(payload);
  });

  it("round-trips a title shard without storing plaintext", async () => {
    const key = await generateLocalSearchIndexKey();
    const payload = {
      documents: [{ id: "calendar:1", title: "Private planning" }],
    };

    const shard = await encryptSearchShard(key, payload, {
      additionalData: "calendar:user-1",
      itemCount: 1,
    });

    expect(JSON.stringify(shard)).not.toContain("Private planning");
    await expect(
      decryptSearchShard<typeof payload>(key, shard, {
        additionalData: "calendar:user-1",
      }),
    ).resolves.toEqual(payload);
  });

  it("rejects shards when authenticated data does not match", async () => {
    const key = await generateLocalSearchIndexKey();
    const shard = await encryptSearchShard(
      key,
      { id: "mail:1" },
      { additionalData: "mail:account-1" },
    );

    await expect(
      decryptSearchShard(key, shard, { additionalData: "mail:other" }),
    ).rejects.toThrow();
  });

  it("exports and reimports extractable keys", async () => {
    const key = await generateLocalSearchIndexKey({ extractable: true });
    const exported = await exportLocalSearchIndexKey(key);
    const imported = await importLocalSearchIndexKey(exported);
    const shard = await encryptSearchShard(imported, { ok: true });

    await expect(decryptSearchShard(imported, shard)).resolves.toEqual({
      ok: true,
    });
  });
});
