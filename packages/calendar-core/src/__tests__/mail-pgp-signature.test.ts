import { beforeAll, describe, expect, it, jest } from "@jest/globals";
import * as openpgp from "openpgp";
import {
  DEFAULT_MAIL_COMPOSE_SETTINGS,
  normalizeMailComposeSettings,
  parseMailComposeSettings,
} from "../mail-compose-settings";
import { parseDecryptedMailContent, readMailMimeSignedParts } from "../mail-mime-parser";
import {
  sealMailForSelf,
  sealOutgoingMessageBody,
  signOutgoingMailContent,
  SIGNED_MAIL_KEY_FILENAME,
  type MailSealer,
} from "../mail-outgoing-crypto";
import { inspectMailPublicKey, MAIL_PGP_KEY_GENERATION_PROFILE } from "../mail-pgp-key-inspection";
import {
  resolveSignedMailContent,
  signMailDetached,
  verifyMailMimeSignature,
} from "../mail-pgp-signature";

type Keys = { privateKey: openpgp.PrivateKey; publicKeyArmored: string };

async function generate(email: string, date?: Date): Promise<Keys> {
  const { privateKey, publicKey } = await openpgp.generateKey({
    ...MAIL_PGP_KEY_GENERATION_PROFILE,
    userIDs: [{ name: "Synthetic", email }],
    format: "object",
    date,
  });
  return { privateKey, publicKeyArmored: publicKey.armor() };
}

function sealerFor(keys: Keys) {
  const sign = jest.fn<NonNullable<MailSealer["sign"]>>((input) =>
    signMailDetached(input, { signingKey: keys.privateKey, isCurrent: () => true }, openpgp),
  );
  const encrypt = jest.fn<MailSealer["encrypt"]>(async (input) => ({ armoredMessage: `ARMOR(${input.plaintext.length})` }));
  const sealer: MailSealer = {
    selfPublicKeyArmored: keys.publicKeyArmored,
    isCurrent: () => true,
    encrypt,
    sign,
    upload: async () => ({ blobId: "sealed", size: 10 }),
  };
  return { sealer, sign, encrypt };
}

const content = { text: "Hello there  \nFrom here on", html: "<p>Hello <b>there</b></p>" };

let alice: Keys;
let mallory: Keys;
let entity: string;

beforeAll(async () => {
  alice = await generate("alice@solace.test");
  mallory = await generate("mallory@example.com");
  entity = await signOutgoingMailContent(content, sealerFor(alice).sealer);
});

function signedParts(raw: string) {
  const parts = readMailMimeSignedParts(raw);
  if (!parts) throw new Error("not signed");
  return parts;
}

describe("signOutgoingMailContent", () => {
  it("builds RFC 3156 multipart/signed with the body, the public key and a detached signature whose micalg names its digest", async () => {
    expect(entity).toMatch(/^Content-Type: multipart\/signed; micalg=pgp-sha512; protocol="application\/pgp-signature"; boundary="solace_signed_[0-9a-f]{24}"\r\n\r\n/);
    expect(entity.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    const parts = signedParts(entity);
    expect(parts.content).toMatch(/^Content-Type: multipart\/mixed;/);
    expect(parts.content).toContain(`Content-Type: application/pgp-keys; name="${SIGNED_MAIL_KEY_FILENAME}"`);
    expect(parts.content).toContain("Content-Transfer-Encoding: base64");
    expect(parts.content).not.toContain("Hello there");
    const signature = await openpgp.readSignature({ armoredSignature: parts.armoredSignature });
    expect(signature.packets).toHaveLength(1);
    expect(signature.packets[0]?.hashAlgorithm).toBe(openpgp.enums.hash.sha512);
    const parsed = parseDecryptedMailContent(parts.content);
    expect(parsed.text).toBe("Hello there  \r\nFrom here on");
    expect(parsed.html).toBe("<p>Hello <b>there</b></p>");
    expect(new TextDecoder().decode(parsed.attachments[0]?.content).replace(/\r\n/g, "\n").trim()).toBe(alice.publicKeyArmored.trim());
  });

  it("refuses to sign without a signing function", async () => {
    const { sealer } = sealerFor(alice);
    await expect(signOutgoingMailContent(content, { ...sealer, sign: undefined })).rejects.toThrow("Signing is unavailable");
  });
});

describe("verifyMailMimeSignature", () => {
  it("verifies with the sender's known key", async () => {
    await expect(
      verifyMailMimeSignature({ signed: signedParts(entity), senderEmail: "alice@solace.test", senderPublicKeyArmored: alice.publicKeyArmored }, openpgp),
    ).resolves.toBe("verified");
  });

  it("falls back to the attached key only when its user ID names the sender", async () => {
    const signed = signedParts(entity);
    await expect(verifyMailMimeSignature({ signed, senderEmail: "Alice <ALICE@solace.test>" }, openpgp)).resolves.toBe("attached_key");
    await expect(verifyMailMimeSignature({ signed, senderEmail: "bob@solace.test" }, openpgp)).resolves.toBe("unverified");
    await expect(verifyMailMimeSignature({ signed }, openpgp)).resolves.toBe("unverified");
  });

  it("verifies this account's own mail signed before a rotation only through the earlier keys it is given", async () => {
    const rotated = await generate("alice@solace.test");
    const ownKeys = [await openpgp.readKey({ armoredKey: rotated.publicKeyArmored }), alice.privateKey.toPublic()];
    const signed = signedParts(entity);
    await expect(
      verifyMailMimeSignature({ signed, senderEmail: "alice@solace.test", senderPublicKeyArmored: rotated.publicKeyArmored }, openpgp),
    ).resolves.toBe("failed");
    await expect(
      verifyMailMimeSignature({ signed, senderEmail: "alice@solace.test", senderPublicKeyArmored: rotated.publicKeyArmored, ownKeys }, openpgp),
    ).resolves.toBe("verified_previous");
  });

  it("identifies a previous sender key while preserving current-key verification", async () => {
    const current = await generate("sender@solace.test");
    const previous = await generate("sender@solace.test");
    const senderPublicKeyArmored = `${current.publicKeyArmored}\n${previous.publicKeyArmored}`;
    for (const [keys, expected] of [[current, "verified"], [previous, "verified_previous"]] as const) {
      const raw = await signOutgoingMailContent(content, sealerFor(keys).sealer);
      await expect(verifyMailMimeSignature({ signed: signedParts(raw), senderPublicKeyArmored }, openpgp)).resolves.toBe(expected);
    }
  });

  it("rejects a signature from a revoked previous key and keeps its content readable", async () => {
    const current = await generate("sender@solace.test");
    const previous = await generate("sender@solace.test");
    const raw = await signOutgoingMailContent(content, sealerFor(previous).sealer);
    const revoked = await previous.privateKey.revoke();
    const result = await resolveSignedMailContent({
      plaintext: raw,
      signatureVerificationState: "not_signed",
      senderPublicKeyArmored: `${current.publicKeyArmored}\n${revoked.toPublic().armor()}`,
    }, openpgp);
    expect(result.signatureVerificationState).toBe("failed");
    expect(result.hasVerifiedSignature).toBe(false);
    expect(parseDecryptedMailContent(result.plaintext).text).toBe("Hello there  \r\nFrom here on");
  });

  it("rejects hard-revoked previous keys even when backdated, and handles soft revocation without promoting to current", async () => {
    const previous = await generate("sender@solace.test", new Date("2025-01-01T00:00:00Z"));
    const revokeDate = new Date("2026-01-01T00:00:00Z");
    const current = await generate("sender@solace.test", revokeDate);
    const signed = signedParts(entity);
    const signAt = async (date: Date) =>
      openpgp.sign({
        message: await openpgp.createMessage({ binary: new TextEncoder().encode(signed.signedText) }),
        signingKeys: previous.privateKey,
        detached: true,
        date,
      });
    const backdated = await signAt(new Date("2025-06-01T00:00:00Z"));
    const postRevoke = await signAt(new Date("2026-06-01T00:00:00Z"));
    const compromised = await previous.privateKey.revoke(
      { flag: openpgp.enums.reasonForRevocation.keyCompromised, string: "compromised" },
      revokeDate,
    );
    const superseded = await previous.privateKey.revoke(
      { flag: openpgp.enums.reasonForRevocation.keySuperseded, string: "rotated" },
      revokeDate,
    );
    await expect(verifyMailMimeSignature({
      signed: { ...signed, armoredSignature: backdated },
      senderPublicKeyArmored: `${current.publicKeyArmored}\n${compromised.toPublic().armor()}`,
    }, openpgp)).resolves.toBe("failed");
    await expect(verifyMailMimeSignature({
      signed: { ...signed, armoredSignature: postRevoke },
      senderPublicKeyArmored: `${current.publicKeyArmored}\n${superseded.toPublic().armor()}`,
    }, openpgp)).resolves.toBe("failed");
    await expect(verifyMailMimeSignature({
      signed: { ...signed, armoredSignature: backdated },
      senderPublicKeyArmored: `${current.publicKeyArmored}\n${superseded.toPublic().armor()}`,
    }, openpgp)).resolves.toBe("verified_previous");
  });

  it("does not promote a previous key because the signature claims a date before rotation", async () => {
    const previous = await generate("sender@solace.test", new Date("2025-01-01T00:00:00Z"));
    const current = await generate("sender@solace.test", new Date("2026-01-01T00:00:00Z"));
    const signed = signedParts(entity);
    const armoredSignature = await openpgp.sign({
      message: await openpgp.createMessage({ binary: new TextEncoder().encode(signed.signedText) }),
      signingKeys: previous.privateKey,
      detached: true,
      date: new Date("2025-06-01T00:00:00Z"),
    });
    await expect(verifyMailMimeSignature({
      signed: { ...signed, armoredSignature },
      senderPublicKeyArmored: `${current.publicKeyArmored}\n${previous.publicKeyArmored}`,
    }, openpgp)).resolves.toBe("verified_previous");
  });

  it("fails against a different known key", async () => {
    await expect(
      verifyMailMimeSignature({ signed: signedParts(entity), senderEmail: "alice@solace.test", senderPublicKeyArmored: mallory.publicKeyArmored }, openpgp),
    ).resolves.toBe("failed");
  });

  it.each([
    ["a body byte", (raw: string) => raw.replace(/(Content-Transfer-Encoding: base64\r\n\r\n)(.)/, (_, head: string, char: string) => `${head}${char === "A" ? "B" : "A"}`)],
    ["a part header", (raw: string) => raw.replace("Content-Type: text/plain; charset=utf-8", "Content-Type: text/plain; charset=latin1")],
    ["an added line", (raw: string) => raw.replace(/(Content-Transfer-Encoding: base64\r\n\r\n)/, "$1\r\n")],
  ])("detects a changed %s in the signed part", async (_label, tamper) => {
    const changed = tamper(entity);
    expect(changed).not.toBe(entity);
    await expect(
      verifyMailMimeSignature({ signed: signedParts(changed), senderEmail: "alice@solace.test", senderPublicKeyArmored: alice.publicKeyArmored }, openpgp),
    ).resolves.toBe("failed");
  });

  it("canonicalizes line ends, so LF-only decrypted text still verifies", async () => {
    const lf = entity.replace(/\r\n/g, "\n");
    const signed = signedParts(lf);
    expect(signed.signedText).not.toMatch(/[^\r]\n/);
    await expect(
      verifyMailMimeSignature({ signed, senderEmail: "alice@solace.test", senderPublicKeyArmored: alice.publicKeyArmored }, openpgp),
    ).resolves.toBe("verified");
  });

  it("fails a signature with more than one signature packet", async () => {
    const parts = signedParts(entity);
    const double = await openpgp.sign({
      message: await openpgp.createMessage({ binary: new TextEncoder().encode(parts.signedText) }),
      signingKeys: [alice.privateKey, mallory.privateKey],
      detached: true,
    });
    await expect(
      verifyMailMimeSignature({ signed: { ...parts, armoredSignature: double }, senderEmail: "alice@solace.test", senderPublicKeyArmored: alice.publicKeyArmored }, openpgp),
    ).resolves.toBe("failed");
  });

  it("ignores an attached key whose user ID is someone else", async () => {
    const forged = await signOutgoingMailContent(content, sealerFor(mallory).sealer);
    await expect(verifyMailMimeSignature({ signed: signedParts(forged), senderEmail: "alice@solace.test" }, openpgp)).resolves.toBe("unverified");
  });
});

describe("readMailMimeSignedParts", () => {
  const wrap = (body: string, type = 'multipart/signed; micalg=pgp-sha256; protocol="application/pgp-signature"; boundary="b"') =>
    `Content-Type: ${type}\r\n\r\n${body}`;
  const signaturePart = "Content-Type: application/pgp-signature\r\n\r\n-----BEGIN PGP SIGNATURE-----\r\n\r\nAAAA\r\n-----END PGP SIGNATURE-----\r\n";
  const textPart = "Content-Type: text/plain\r\n\r\nHi";

  it("returns null for content that is not PGP multipart/signed", () => {
    expect(readMailMimeSignedParts(textPart)).toBeNull();
    expect(readMailMimeSignedParts(wrap(`--b\r\n${textPart}\r\n--b--`, 'multipart/signed; protocol="application/pkcs7-signature"; boundary="b"'))).toBeNull();
  });

  it("splits exactly two parts and keeps part one byte for byte", () => {
    const parts = readMailMimeSignedParts(wrap(`preamble\r\n--b\r\n${textPart}\r\n--b \r\n${signaturePart}\r\n--b--\r\nepilogue`));
    expect(parts).toEqual({
      signedText: textPart,
      content: textPart,
      armoredSignature: "-----BEGIN PGP SIGNATURE-----\n\nAAAA\n-----END PGP SIGNATURE-----",
    });
  });

  it.each([
    ["a third part", wrap(`--b\r\n${textPart}\r\n--b\r\n${signaturePart}\r\n--b\r\n${textPart}\r\n--b--`)],
    ["a missing closing delimiter", wrap(`--b\r\n${textPart}\r\n--b\r\n${signaturePart}`)],
    ["a missing boundary", wrap(`--b\r\n${textPart}\r\n--b--`, 'multipart/signed; protocol="application/pgp-signature"')],
    ["a wrong signature type", wrap(`--b\r\n${textPart}\r\n--b\r\n${signaturePart.replace("pgp-signature", "octet-stream")}\r\n--b--`)],
    ["two armored signatures", wrap(`--b\r\n${textPart}\r\n--b\r\n${signaturePart}${signaturePart.slice(signaturePart.indexOf("-----BEGIN"))}\r\n--b--`)],
    ["an oversized signature", wrap(`--b\r\n${textPart}\r\n--b\r\nContent-Type: application/pgp-signature\r\n\r\n-----BEGIN PGP SIGNATURE-----\r\n${"A".repeat(40_000)}\r\n-----END PGP SIGNATURE-----\r\n--b--`)],
    ["a signature without armor", wrap(`--b\r\n${textPart}\r\n--b\r\nContent-Type: application/pgp-signature\r\n\r\nnot armor\r\n--b--`)],
  ])("rejects %s", (_label, raw) => {
    expect(() => readMailMimeSignedParts(raw)).toThrow();
  });
});

describe("resolveSignedMailContent", () => {
  it("reads the signed part and merges its signature state", async () => {
    const result = await resolveSignedMailContent(
      { plaintext: entity, signatureVerificationState: "not_signed", senderEmail: "alice@solace.test", senderPublicKeyArmored: alice.publicKeyArmored },
      openpgp,
    );
    expect(result).toMatchObject({ signatureVerificationState: "verified", hasVerifiedSignature: true });
    expect(result.plaintext).toBe(signedParts(entity).content);
  });

  it("keeps a failed outer layer failed", async () => {
    const result = await resolveSignedMailContent(
      { plaintext: entity, signatureVerificationState: "failed", senderEmail: "alice@solace.test", senderPublicKeyArmored: alice.publicKeyArmored },
      openpgp,
    );
    expect(result.signatureVerificationState).toBe("failed");
  });

  it("marks malformed signed mail failed and leaves it to the parser", async () => {
    const malformed = entity.slice(0, entity.lastIndexOf("--solace_signed_"));
    await expect(
      resolveSignedMailContent({ plaintext: malformed, signatureVerificationState: "not_signed", senderEmail: "alice@solace.test" }, openpgp),
    ).resolves.toEqual({ plaintext: malformed, signatureVerificationState: "failed", hasVerifiedSignature: false });
  });

  it("leaves unsigned mail and S/MIME untouched", async () => {
    const plain = "Content-Type: text/plain\r\n\r\nHi";
    await expect(
      resolveSignedMailContent({ plaintext: plain, signatureVerificationState: "verified" }, openpgp),
    ).resolves.toEqual({ plaintext: plain, signatureVerificationState: "verified", hasVerifiedSignature: true });
  });
});

describe("sealOutgoingMessageBody signing", () => {
  const getRecipientPublicKey = async (email: string) => `key:${email}`;
  const hasSavedRecipientKey = async () => false;

  it("sends signed PGP/MIME to outside recipients with a sealed Sent copy of the unsigned content", async () => {
    const { sealer, sign, encrypt } = sealerFor(alice);
    const body = await sealOutgoingMessageBody({
      recipients: ["bob@example.com"],
      senderEmail: "alice@solace.test",
      internalDomain: "solace.test",
      content,
      sealer,
      getRecipientPublicKey,
      hasSavedRecipientKey,
      sign: true,
    });
    expect(body).toMatchObject({ kind: "signed", encrypted: false, textBody: "", sentCopyCiphertext: { blobId: "sealed", size: 10 } });
    expect(body.signedMimeMessage).toMatch(/^Content-Type: multipart\/signed;/);
    expect(sign).toHaveBeenCalledTimes(1);
    expect(encrypt).toHaveBeenCalledTimes(1);
    expect(encrypt.mock.calls[0]?.[0].recipientPublicKeysArmored).toEqual([alice.publicKeyArmored]);
    expect(encrypt.mock.calls[0]?.[0].plaintext).not.toContain("multipart/signed");
  });

  it("never signs mail in the clear for a recipient whose key this device saved", async () => {
    const { sealer, sign, encrypt } = sealerFor(alice);
    await expect(
      sealOutgoingMessageBody({
        recipients: ["bob@example.com"],
        senderEmail: "alice@solace.test",
        internalDomain: "solace.test",
        content,
        sealer,
        getRecipientPublicKey,
        hasSavedRecipientKey: async () => true,
        sign: true,
      }),
    ).rejects.toThrow("saved encryption key");
    expect(sign).not.toHaveBeenCalled();
    expect(encrypt).not.toHaveBeenCalled();
  });

  it("keeps plaintext external mail unsigned when the setting is off", async () => {
    const { sealer, sign } = sealerFor(alice);
    const body = await sealOutgoingMessageBody({
      recipients: ["bob@example.com"],
      senderEmail: "alice@solace.test",
      internalDomain: "solace.test",
      content,
      sealer,
      getRecipientPublicKey,
      hasSavedRecipientKey,
    });
    expect(body.kind).toBe("plaintext");
    expect(sign).not.toHaveBeenCalled();
  });

  it("signs internal mail only inside its ciphertext", async () => {
    const { sealer, sign } = sealerFor(alice);
    const body = await sealOutgoingMessageBody({
      recipients: ["bob@solace.test"],
      senderEmail: "alice@solace.test",
      internalDomain: "solace.test",
      content,
      sealer,
      getRecipientPublicKey,
      hasSavedRecipientKey,
      sign: true,
    });
    expect(body.kind).toBe("inline");
    expect(sign).not.toHaveBeenCalled();
  });

  it("never signs drafts", async () => {
    const { sealer, sign, encrypt } = sealerFor(alice);
    await sealMailForSelf(content, sealer);
    expect(sign).not.toHaveBeenCalled();
    expect(encrypt.mock.calls[0]?.[0].plaintext).not.toContain("multipart/signed");
  });
});

describe("signOutgoingMail setting", () => {
  it("defaults off and keeps only booleans", () => {
    expect(DEFAULT_MAIL_COMPOSE_SETTINGS.signOutgoingMail).toBe(false);
    expect(parseMailComposeSettings(null).signOutgoingMail).toBe(false);
    expect(normalizeMailComposeSettings({ signOutgoingMail: "yes" }).signOutgoingMail).toBe(false);
    expect(normalizeMailComposeSettings({ signOutgoingMail: true }).signOutgoingMail).toBe(true);
  });
});

describe("outside sender key review", () => {
  const part = (armor: string, type = "application/octet-stream") =>
    [`Content-Type: ${type}`, 'Content-Disposition: attachment; filename="publickey - sender - 0123.asc"', "Content-Transfer-Encoding: base64", "", Buffer.from(armor).toString("base64")].join("\r\n");
  const mixed = (...parts: string[]) =>
    ['Content-Type: multipart/mixed; boundary="mixed"', "", "--mixed", "Content-Type: text/html", "", "<p>Message</p>", ...parts.flatMap((p) => ["--mixed", p]), "--mixed--"].join("\r\n");
  it("reports a nested signature as unverified because the signed part excludes the footer", async () => {
    const raw = mixed(entity, "Content-Type: text/plain\r\n\r\nMailing list footer");
    const result = await read(raw, "alice@solace.test", alice.publicKeyArmored);
    expect(result.signatureVerificationState).toBe("unverified");
    expect(result.attachedSenderKey).toBeUndefined();
  });

  const read = (plaintext: string, senderEmail = "mallory@example.com", senderPublicKeyArmored?: string) =>
    resolveSignedMailContent({ plaintext, senderEmail, senderPublicKeyArmored, signatureVerificationState: "not_signed" }, openpgp);

  it("offers a validated .asc file without claiming the unsigned message was signed", async () => {
    const raw = mixed(part(mallory.publicKeyArmored));
    const result = await read(raw, "MALLORY@example.com");
    expect(result.signatureVerificationState).toBe("not_signed");
    expect(result.hasVerifiedSignature).toBe(false);
    expect(result.attachedSenderKey?.fingerprint).toBe(mallory.privateKey.getFingerprint().toUpperCase());
    expect(parseDecryptedMailContent(result.plaintext).html).toBe("<p>Message</p>");
  });

  it("recognizes an encoded filename when only the decoded name indicates a key", async () => {
    const filename = Buffer.from("publickey - sender - 0123.asc").toString("base64");
    const file = part(mallory.publicKeyArmored).replace("publickey - sender - 0123.asc", "=?UTF-8?B?" + filename + "?=");
    expect((await read(mixed(file))).attachedSenderKey?.fingerprint).toBe(mallory.privateKey.getFingerprint().toUpperCase());
  });

  it("recognizes an unnamed armored attachment with whitespace in its disposition header", async () => {
    const file = part(mallory.publicKeyArmored).replace(
      'Content-Disposition: attachment; filename="publickey - sender - 0123.asc"',
      "Content-Disposition : attachment",
    );
    expect((await read(mixed(file))).attachedSenderKey?.publicKeyArmored).toBe(mallory.publicKeyArmored);
  });

  it("never substitutes an attachment when a saved key is present but unreadable", async () => {
    const signed = await signOutgoingMailContent(content, sealerFor(mallory).sealer);
    for (const saved of ["", "invalid"]) {
      const result = await read(signed, "mallory@example.com", saved);
      expect(result.hasVerifiedSignature).toBe(false);
      expect(result.attachedSenderKey).toBeUndefined();
      expect((await read(mixed(part(mallory.publicKeyArmored)), "mallory@example.com", saved)).attachedSenderKey).toBeUndefined();
    }
  });

  it("checks an older message's public key even if the stored attachment lost its type and extension", async () => {
    const file = part(mallory.publicKeyArmored).replace("publickey - sender - 0123.asc", "publickey - sender - 0123");
    const result = await read(mixed(file));
    expect(result.attachedSenderKey?.fingerprint).toBe(mallory.privateKey.getFingerprint().toUpperCase());
    expect(result.signatureVerificationState).toBe("not_signed");
    expect((await read(mixed(file, part(alice.publicKeyArmored)))).attachedSenderKey).toBeUndefined();
    expect((await read(mixed(file), "different@example.com")).attachedSenderKey).toBeUndefined();
  });

  it("checks a binary public-key attachment without offering private or multiple keys", async () => {
    const binary = (bytes: Uint8Array) =>
      part("", "application/pgp-keys") + Buffer.from(bytes).toString("base64");
    const pub = mallory.privateKey.toPublic().write();
    expect((await read(mixed(binary(pub)))).attachedSenderKey?.fingerprint).toBe(mallory.privateKey.getFingerprint().toUpperCase());
    expect((await read(mixed(binary(mallory.privateKey.write())))).attachedSenderKey).toBeUndefined();
    expect((await read(mixed(binary(Buffer.concat([pub, alice.privateKey.toPublic().write()]))))).attachedSenderKey).toBeUndefined();
  });

  it("offers the actual signing key only after successful detached verification", async () => {
    const raw = await signOutgoingMailContent(content, sealerFor(mallory).sealer);
    const result = await read(raw);
    expect(result.signatureVerificationState).toBe("attached_key");
    expect(result.hasVerifiedSignature).toBe(false);
    expect(result.attachedSenderKey?.publicKeyArmored).toBe(mallory.publicKeyArmored);
    const tampered = await read(raw.replace("text/html", "text/plain"));
    expect(tampered.signatureVerificationState).toBe("failed");
    expect(tampered.attachedSenderKey).toBeUndefined();
    const known = await read(raw, "mallory@example.com", mallory.publicKeyArmored);
    expect(known.signatureVerificationState).toBe("verified");
    expect(known.attachedSenderKey).toBeUndefined();
    const conflict = await read(raw, "mallory@example.com", alice.publicKeyArmored);
    expect(conflict.signatureVerificationState).toBe("failed");
    expect(conflict.attachedSenderKey).toBeUndefined();
    expect(conflict.replacementSenderKey?.publicKeyArmored).toBe(mallory.publicKeyArmored);
    expect(tampered.replacementSenderKey).toBeUndefined();
    const conflictingLayers = await resolveSignedMailContent({
      plaintext: raw, senderEmail: "mallory@example.com", senderPublicKeyArmored: alice.publicKeyArmored,
      signatureVerificationState: "verified",
    }, openpgp);
    expect(conflictingLayers.signatureVerificationState).toBe("failed");
    expect(conflictingLayers.hasVerifiedSignature).toBe(false);
    expect(conflictingLayers.replacementSenderKey).toBeUndefined();
  });

  it("can check an old signature after the saved signer expires without accepting an expired attachment", async () => {
    const email = "former@example.com";
    const { privateKey, publicKey } = await openpgp.generateKey({
      ...MAIL_PGP_KEY_GENERATION_PROFILE, userIDs: [{ email }], format: "object",
      date: new Date("2020-01-01"), keyExpirationTime: 3600,
    });
    const data = new TextEncoder().encode("An old message");
    const armoredSignature = await openpgp.sign({
      message: await openpgp.createMessage({ binary: data }), signingKeys: privateKey, detached: true,
      date: new Date("2020-01-01T00:15:00Z"),
    });
    const input = { armoredKey: publicKey.armor(), certifiedAddress: email, forEncryption: false };
    await expect(inspectMailPublicKey(input, openpgp)).rejects.toThrow();
    const saved = await inspectMailPublicKey({ ...input, savedSigner: true }, openpgp);
    await expect(inspectMailPublicKey({ ...input, savedSigner: true, certifiedAddress: "other@example.com" }, openpgp)).rejects.toThrow();
    expect(await verifyMailMimeSignature({
      senderEmail: email, senderPublicKeyArmored: saved.publicKeyArmored,
      signed: { signedText: "An old message", content: "An old message", armoredSignature },
    }, openpgp)).toBe("verified");
  });

  it("rejects private, invalid, mismatched, expired, revoked and ambiguous certificates", async () => {
    const expired = await openpgp.generateKey({
      ...MAIL_PGP_KEY_GENERATION_PROFILE, userIDs: [{ email: "mallory@example.com" }],
      date: new Date("2020-01-01"), keyExpirationTime: 60,
    });
    for (const raw of [
      mixed(part(mallory.privateKey.armor())), mixed(part("bad", "application/pgp-keys")),
      mixed(part(alice.publicKeyArmored)), mixed(part(expired.publicKey)),
      mixed(part((await mallory.privateKey.revoke()).toPublic().armor())),
      mixed(part(mallory.publicKeyArmored), part(alice.publicKeyArmored)),
      mixed(part(mallory.publicKeyArmored + alice.publicKeyArmored)),
      mixed(part(mallory.publicKeyArmored), part("bad", "application/pgp-signature")),
    ]) {
      const result = await read(raw);
      expect(result.attachedSenderKey).toBeUndefined();
      expect(result.hasVerifiedSignature).toBe(false);
      expect(result.plaintext).toBe(raw);
    }
  });
});
