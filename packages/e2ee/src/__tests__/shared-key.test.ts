import { describe, expect, it } from "@jest/globals";
import { webcrypto } from "node:crypto";
import type { CryptoProvider } from "../crypto-provider";
import { AES_GCM_KEY_BYTES } from "@workspace/calendar-core/crypto-policy";
import { createE2eeModule, setBase64Decoder } from "../e2ee-module";

// Node's WebCrypto matches the provider at runtime; only the DOM-shaped declarations differ.
const e2ee = createE2eeModule(webcrypto as unknown as CryptoProvider);
const AAD = "list-item:v1:0123456789abcdef0123456789abcdef";

describe("importSharedKey", () => {
  it("shares concurrent imports only while the bytes match", async () => {
    const raw = e2ee.generateSharedKey();
    const [first, second] = await Promise.all([e2ee.importSharedKey(raw), e2ee.importSharedKey(raw)]);
    expect(second).toBe(first);
    raw.fill(0);
    expect(await e2ee.importSharedKey(raw)).not.toBe(first);
  });

  it("opens what the same shared key sealed and nothing else", async () => {
    const key = await e2ee.importSharedKey(new Uint8Array(32).fill(1));
    const sealed = await e2ee.encryptJsonPayload(key, { title: "Picnic" }, AAD);

    await expect(e2ee.decryptJsonPayload(await e2ee.importSharedKey(new Uint8Array(32).fill(1)), sealed, AAD)).resolves.toEqual({ title: "Picnic" });
    await expect(e2ee.decryptJsonPayload(await e2ee.importSharedKey(new Uint8Array(32).fill(2)), sealed, AAD)).rejects.toThrow();
    await expect(e2ee.decryptJsonPayload(key, sealed, `${AAD}x`)).rejects.toThrow();
  });

  it("opens ciphertext through a platform's base64 decoder when one is set", async () => {
    const key = await e2ee.importSharedKey(new Uint8Array(32).fill(1));
    const sealed = await e2ee.encryptJsonPayload(key, { title: "Picnic" }, AAD);
    const decoded: string[] = [];
    setBase64Decoder((base64) => {
      decoded.push(base64);
      return new Uint8Array(Buffer.from(base64, "base64")).buffer;
    });
    try {
      await expect(e2ee.decryptJsonPayload(key, sealed, AAD)).resolves.toEqual({ title: "Picnic" });
    } finally {
      setBase64Decoder(null);
    }
    expect(decoded).toHaveLength(2);
    expect(decoded.every((base64) => base64.length % 4 === 0 && !/[-_]/.test(base64))).toBe(true);
  });

  it("makes fresh keys of the policy's AES-GCM size and refuses any other size", async () => {
    const first = e2ee.generateSharedKey();
    expect(first).toHaveLength(AES_GCM_KEY_BYTES);
    expect(e2ee.generateSharedKey()).not.toEqual(first);
    await expect(e2ee.importSharedKey(new Uint8Array(16))).rejects.toThrow("A shared key has the wrong size.");
  });
});
