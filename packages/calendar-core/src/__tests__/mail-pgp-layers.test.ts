import { describe, expect, it } from "@jest/globals";

import {
  decryptMailLayers,
  decryptPgpMessageLayers,
  getPgpMimeEnvelopeContentType,
  MAX_PGP_ENVELOPE_BYTES,
  MAX_PGP_DECRYPT_BYTES,
  isCompleteArmoredPgpMessage,
  mergeSignatureVerificationState,
  PGP_MESSAGE_BEGIN,
  PGP_MESSAGE_END,
  resolveLayerSignatureVerificationState,
  resolveNestedPgpMimeCiphertext,
  splitEmbeddedPgp,
} from "../mail-pgp-layers";

describe("mail pgp layer helpers", () => {
  it("bounds both OpenPGP operations and decodes binary results", async () => {
    const result = await decryptMailLayers(
      {
        armoredMessage: "sealed",
        decryptionKeys: ["private"],
        verificationKeys: undefined,
        extractMimeCiphertext: () => null,
        decodePlaintext: (bytes) => new TextDecoder().decode(bytes),
      },
      {
        async readMessage({ armoredMessage, config }) {
          expect(config.maxDecompressedMessageSize).toBe(MAX_PGP_DECRYPT_BYTES);
          return armoredMessage;
        },
        async decrypt({ message, config, decryptionKeys, format }) {
          expect(format).toBe("binary");
          expect(message).toBe("sealed");
          expect(decryptionKeys).toEqual(["private"]);
          expect(config.maxDecompressedMessageSize).toBe(MAX_PGP_DECRYPT_BYTES);
          return { data: new Uint8Array([65]), signatures: [] };
        },
      },
    );
    expect(result.plaintext).toBe("A");
  });

  it("bounds root-envelope header inspection before either MIME decoder is called", () => {
    const headers = 'Content-Type: multipart/encrypted; boundary="x"\n' + "X-Other: a\n".repeat(100_000);
    expect(getPgpMimeEnvelopeContentType(headers + "\n--x--")).toBeNull();
    expect(getPgpMimeEnvelopeContentType("plain paragraph ".repeat(100_000) + "\n\nbody")).toBeNull();
    expect(getPgpMimeEnvelopeContentType('Content-Type: multipart/encrypted; boundary="x"\n\n--x--')).toBe('multipart/encrypted; boundary="x"');
  });

  it("detects complete armored envelopes", () => {
    expect(isCompleteArmoredPgpMessage(`${PGP_MESSAGE_BEGIN}\nabc`)).toBe(
      false,
    );
    expect(
      isCompleteArmoredPgpMessage(
        `${PGP_MESSAGE_BEGIN}\nabc\n${PGP_MESSAGE_END}`,
      ),
    ).toBe(true);
  });

  it("merges signature states with failed taking priority", () => {
    expect(mergeSignatureVerificationState("verified", "failed")).toBe(
      "failed",
    );
    expect(mergeSignatureVerificationState("unverified", "verified")).toBe(
      "verified",
    );
    expect(mergeSignatureVerificationState("not_signed", "unverified")).toBe(
      "unverified",
    );
  });

  it("resolves per-layer signature verification", async () => {
    await expect(
      resolveLayerSignatureVerificationState({
        signatures: undefined,
        hasVerificationKey: true,
      }),
    ).resolves.toBe("not_signed");

    await expect(
      resolveLayerSignatureVerificationState({
        signatures: [{ verified: Promise.resolve(true) }],
        hasVerificationKey: false,
      }),
    ).resolves.toBe("unverified");

    await expect(
      resolveLayerSignatureVerificationState({
        signatures: [{ verified: Promise.resolve(true) }],
        hasVerificationKey: true,
      }),
    ).resolves.toBe("verified");

    await expect(
      resolveLayerSignatureVerificationState({
        signatures: [{ verified: Promise.reject(new Error("bad sig")) }],
        hasVerificationKey: true,
      }),
    ).resolves.toBe("failed");
  });

  it("distinguishes a verified previous key from the current key", async () => {
    for (const [keyId, expected] of [["current", "verified"], ["previous", "verified_previous"]] as const) {
      await expect(resolveLayerSignatureVerificationState({
        signatures: [{ verified: Promise.resolve(true), keyID: { toHex: () => keyId } }],
        hasVerificationKey: true,
        currentVerificationKeyIds: ["current"],
      })).resolves.toBe(expected);
    }
  });

  it("never promotes an invalid previous signature or hides a previous-key layer", async () => {
    await expect(resolveLayerSignatureVerificationState({
      signatures: [{ verified: Promise.reject(new Error("invalid")), keyID: { toHex: () => "previous" } }],
      hasVerificationKey: true,
      currentVerificationKeyIds: ["current"],
    })).resolves.toBe("failed");
    expect(mergeSignatureVerificationState("verified_previous", "verified")).toBe("verified_previous");
    expect(mergeSignatureVerificationState("verified", "verified_previous")).toBe("verified_previous");
    expect(mergeSignatureVerificationState("verified_previous", "failed")).toBe("failed");
  });

  it("keeps a mixed current and previous signature historical, and cannot classify a missing signer ID", async () => {
    await expect(resolveLayerSignatureVerificationState({
      signatures: ["current", "previous"].map((id) => ({ verified: Promise.resolve(true), keyID: { toHex: () => id } })),
      hasVerificationKey: true,
      currentVerificationKeyIds: ["current"],
    })).resolves.toBe("verified_previous");
    await expect(resolveLayerSignatureVerificationState({
      signatures: [{ verified: Promise.resolve(true) }],
      hasVerificationKey: true,
      currentVerificationKeyIds: ["current"],
    })).resolves.toBe("unverified");
  });
});

describe("nested encrypted MIME boundary", () => {
  const ciphertext = `${PGP_MESSAGE_BEGIN}\nSYNTHETIC\n${PGP_MESSAGE_END}`;
  const control = { type: "application/pgp-encrypted", body: "Version: 1\r\n" };
  const payload = { type: "application/octet-stream", body: ciphertext };

  it("accepts exactly the PGP control and ciphertext parts, including legacy missing protocol", () => {
    for (const contentType of [
      'multipart/encrypted; protocol="application/pgp-encrypted"',
      "multipart/encrypted",
    ]) {
      expect(
        resolveNestedPgpMimeCiphertext({
          contentType,
          parts: [control, payload],
        }),
      ).toBe(ciphertext);
    }
  });

  it("does not treat a normal MIME attachment as another cryptographic layer", () => {
    expect(
      resolveNestedPgpMimeCiphertext({
        contentType: "multipart/mixed",
        parts: [control, payload],
      }),
    ).toBeNull();
  });

  it.each([
    [control],
    [{ ...control, body: "Version: 2" }, payload],
    [control, { ...payload, type: "text/plain" }],
    [control, { ...payload, body: "SYNTHETIC plaintext" }],
    [control, payload, payload],
  ])("rejects malformed encrypted MIME parts", (...parts) => {
    expect(() =>
      resolveNestedPgpMimeCiphertext({
        contentType: "multipart/encrypted",
        parts,
      }),
    ).toThrow();
  });
});

describe("mail decryption byte budgets", () => {
  it("allows a server-sized ciphertext envelope above64MiB while keeping decompression bounded", async () => {
    const ciphertext = "x".repeat(75_000_000);
    const result = await decryptPgpMessageLayers({ armoredMessage:ciphertext, decryptLayer:async () => ({plaintext:"Readable body",hasVerificationKey:false}), extractMimeCiphertext:() => null });
    expect(result.plaintext).toBe("Readable body");
  });

  it("finds one complete armored message between readable text", () => {
    const armored = `${PGP_MESSAGE_BEGIN}\n\nabc\n${PGP_MESSAGE_END}`;
    expect(splitEmbeddedPgp(`Hello,\n${armored}\n-- \nList footer`)).toEqual({ armored, before: "Hello,\n", after: "\n-- \nList footer" });
    for (const text of [null, "Hello", armored, `\n${armored}\n`, `Hi\n${armored}\n${armored}`, `Hi\n${PGP_MESSAGE_BEGIN} abc`, `Hi ${PGP_MESSAGE_END}\n${armored}`]) {
      expect(splitEmbeddedPgp(text)).toBeNull();
    }
  });

  it("finds an armored message only on lines of its own", () => {
    const armored = `${PGP_MESSAGE_BEGIN}\r\n\r\nabc\r\n${PGP_MESSAGE_END}`;
    expect(splitEmbeddedPgp(`Hello,\r\n${armored} \r\nBye`)).toEqual({ armored, before: "Hello,\r\n", after: " \r\nBye" });
    expect(splitEmbeddedPgp(`${armored}\r\nBye`)?.before).toBe("");
    expect(splitEmbeddedPgp(`Hello,\r\n${armored}`)?.after).toBe("");
    for (const text of [`Hello${armored}\r\nBye`, `Hello ${armored}\r\nBye`, `Hello\r\n${armored}Bye`, `Hello\r\n${armored} Bye`]) {
      expect(splitEmbeddedPgp(text)).toBeNull();
    }
  });

  it("refuses oversized input before decryption and oversized plaintext before parsing", async () => {
    let decrypts = 0;
    const input = { decryptLayer:async () => { decrypts += 1; return {plaintext:"x".repeat(MAX_PGP_DECRYPT_BYTES + 1),hasVerificationKey:false}; }, extractMimeCiphertext:() => null };
    await expect(decryptPgpMessageLayers({...input,armoredMessage:"x".repeat(MAX_PGP_ENVELOPE_BYTES + 1)})).rejects.toThrow("size limit");
    expect(decrypts).toBe(0);
    await expect(decryptPgpMessageLayers({...input,armoredMessage:"bounded"})).rejects.toThrow("size limit");
    expect(decrypts).toBe(1);
  });
});
