import {
  getMailSecurityNotice,
  getMailSignatureNotice,
  MAIL_ENCRYPTION_HINT,
  resolveMailMessageContext,
  resolveMailReadState,
  type MailSecurityNoticeInput,
} from "../encryption-notices";
import { getMailReadLimitNotice } from "../mail-mime-limits";
import { MailTrustBlockedError, mailSignerReviewError } from "../mail-key-continuity";

const mail = {
  messageState: "plain" as const,
  accountEncryptedAtRest: false,
  signatureVerificationState: "not_signed" as const,
  readState: "decrypted" as const,
};

describe("mail encryption notices", () => {
  it("explains save failures without leaking error text or suggesting a history reset", () => {
    const notice = (kind: "review_changed" | "capacity" | "update_required" | "rollback") =>
      mailSignerReviewError(new MailTrustBlockedError({ kind, email: "private@example.test" }));
    expect(notice("review_changed")).toContain("changed while you reviewed");
    expect(notice("capacity")).toContain("history is full");
    expect(notice("update_required")).toContain("Update Solace");
    expect(notice("rollback")).toContain("check your saved keys");
    expect(mailSignerReviewError(new Error("private response"))).not.toMatch(/private|reset|connection/i);
  });

  it("distinguishes a previous signing key without treating its claimed date as proof", () => {
    for (const senderKeyTrustState of [
      { kind: "pinned" },
      { kind: "self" },
      { kind: "unavailable", reason: "directory" },
      { kind: "unavailable", reason: "local" },
    ] as const) {
      const notice = getMailSecurityNotice({
        ...mail,
        messageState: "pgp_mime",
        signatureVerificationState: "verified_previous",
        senderKeyTrustState,
      });
      expect(notice.description).toContain("does not prove this message was sent before key rotation");
      expect(notice.description).toMatch(/previous (saved|local) key/);
      expect(notice.description).not.toContain("checked with the saved key");
      expect(notice.label).not.toContain("& verified");
    }
  });

  it("distinguishes an older rotated key from the current saved pin on key_changed", () => {
    const changed = {
      kind: "key_changed" as const,
      oldFingerprint: "A".repeat(40),
      newFingerprint: "B".repeat(40),
    };
    const current = getMailSecurityNotice({
      ...mail,
      messageState: "pgp_mime",
      signatureVerificationState: "verified",
      senderKeyTrustState: changed,
    });
    const previous = getMailSecurityNotice({
      ...mail,
      messageState: "pgp_mime",
      signatureVerificationState: "verified_previous",
      senderKeyTrustState: changed,
    });
    expect(current.description).toContain("Signature matches previous saved key.");
    expect(previous.description).toContain("Signature matches an older saved key.");
    expect(previous.description).toContain("checked against an older saved key");
    expect(previous.description).toContain("does not prove this message was sent before key rotation");
    expect(previous.tone).toBe("warning");
  });

  it("does not claim a previous saved key match when key history is unconfirmed", () => {
    for (const senderKeyTrustState of [
      undefined,
      { kind: "unavailable", reason: "history" },
      { kind: "missing" },
      { kind: "rollback" },
      { kind: "update_required" },
      { kind: "unpinned" },
      { kind: "not_applicable" },
    ] as const) {
      const notice = getMailSecurityNotice({
        ...mail,
        messageState: "pgp_mime",
        signatureVerificationState: "verified_previous",
        senderKeyTrustState,
      });
      expect(notice.description).toContain("Earlier signature check, key history unconfirmed.");
      expect(notice.description).toContain("does not prove this message was sent before key rotation");
      expect(notice.description).not.toContain("Signature matches previous saved key");
    }
  });
  it("does not treat a mailbox setting as proof that a plaintext message is encrypted", () => {
    const notice = getMailSecurityNotice({
      ...mail,
      accountEncryptedAtRest: true,
    });
    expect(notice.label).toBe("Mailbox encryption enabled");
    expect(notice.description).toContain(
      "No encrypted message body was detected in this message.",
    );
  });

  it("does not infer end-to-end origin or attachment protection from inline PGP", () => {
    const notice = getMailSecurityNotice({
      ...mail,
      messageState: "inline_pgp",
    });
    expect(notice.description).toContain(
      "Content and attachments outside that payload are not protected by it.",
    );
    expect(notice.description).not.toContain("sender encrypted");
  });

  it("states that incoming mail is encrypted after receipt when mailbox encryption is enabled", () => {
    const notice = getMailSecurityNotice({
      ...mail,
      messageState: "pgp_mime",
      accountEncryptedAtRest: true,
    });
    expect(notice.description).toContain(
      "Solace encrypts ordinary incoming mail after receipt.",
    );
  });

  it("keeps failed signature warnings visible when mailbox encryption is enabled", () => {
    const notice = getMailSecurityNotice({
      ...mail,
      messageState: "pgp_mime",
      accountEncryptedAtRest: true,
      signatureVerificationState: "failed",
    });
    expect(notice.label).toBe("PGP encrypted, signature check failed");
    expect(notice.tone).toBe("warning");
  });

  it("keeps missing-key signatures separate from verified signatures", () => {
    const unverified = getMailSecurityNotice({
      ...mail,
      messageState: "inline_pgp",
      signatureVerificationState: "unverified",
    });
    const verified = getMailSecurityNotice({
      ...mail,
      messageState: "inline_pgp",
      signatureVerificationState: "verified",
      senderKeyTrustState: { kind: "pinned" },
    });
    const unchecked = getMailSecurityNotice({
      ...mail,
      messageState: "inline_pgp",
      signatureVerificationState: "verified",
    });
    expect(unverified.label).toContain("not verified");
    expect(verified.label).toBe("PGP encrypted: signature matches saved key");
    expect(verified.tone).toBe("encrypted");
    expect(unchecked.label).toBe("PGP encrypted: sender key history unavailable");
    expect(unchecked.tone).toBe("warning");
  });

  it("does not invent an earlier signature check when an unsigned message lacks key history", () => {
    const notice = getMailSecurityNotice({
      ...mail,
      messageState: "pgp_mime",
      signatureVerificationState: "not_signed",
      senderKeyTrustState: { kind: "unavailable", reason: "history" },
    });
    expect(notice.description).not.toContain("Earlier signature");
    expect(notice.description).toContain("unsigned");
  });

  it("does not claim that a possible encrypted attachment protects the message body", () => {
    const notice = getMailSecurityNotice({
      ...mail,
      messageState: "unknown_encrypted",
      accountEncryptedAtRest: true,
    });
    expect(notice.label).toBe("Encryption unconfirmed");
    expect(notice.description).toContain(
      "does not establish encryption of the message body",
    );
  });

  it("does not claim plaintext mail was unencrypted in transit", () => {
    const notice = getMailSecurityNotice(mail);
    expect(notice.label).toBe("No message encryption detected");
    expect(notice.description).toContain("transport encryption");
    expect(notice.description).not.toContain("readable in transit");
  });

  it("does not claim successful encryption when local decryption failed", () => {
    expect(
      getMailSecurityNotice({
        ...mail,
        messageState: "inline_pgp",
        accountEncryptedAtRest: true,
        readState: "failed",
      }),
    ).toMatchObject({ label: "Decryption failed", tone: "warning" });
  });

  it("describes body and attachment protection after encrypted MIME is opened", () => {
    const notice = getMailSecurityNotice({ ...mail, messageState: "pgp_mime" });
    expect(notice.description).toContain(
      "The body and attachments inside the encrypted MIME payload are protected.",
    );
    expect(notice.description).not.toContain("readable");
  });

  it.each(["draft", "sent"] as const)(
    "explains device encryption for %s copies without assigning an encryption origin",
    (messageContext) => {
      const notice = getMailSecurityNotice({
        ...mail,
        messageState: "pgp_mime",
        accountEncryptedAtRest: true,
        messageContext,
      });
      expect(notice.description).toContain("on your device before saving them");
      expect(notice.description).not.toContain("after receipt");
    },
  );

  it("does not treat a Sent mailbox location as proof of encryption", () => {
    const notice = getMailSecurityNotice({ ...mail, messageContext: "sent" });
    expect(notice.label).toBe("No message encryption detected");
  });

  it("does not claim decryption before the payload has been opened", () => {
    expect(
      getMailSecurityNotice({
        ...mail,
        messageState: "pgp_mime",
        readState: "pending",
      }),
    ).toMatchObject({ label: "PGP content detected", tone: "plain" });
  });

  it("separates a reading limit from a cryptographic failure, including formatted web errors", () => {
    const error = new Error("Mail MIME exceeds its structural limit.");
    const notice = getMailReadLimitNotice(error);
    for (const readError of [error, notice]) {
      const readState = resolveMailReadState({
        error: readError,
        decrypted: false,
      });
      expect(readState).toBe("read_limit");
      expect(
        getMailSecurityNotice({ ...mail, messageState: "pgp_mime", readState }),
      ).toMatchObject({ label: "Reading limit reached", tone: "plain" });
    }
    expect(
      resolveMailReadState({
        error: new Error("Bad ciphertext"),
        decrypted: false,
      }),
    ).toBe("failed");
    expect(
      resolveMailReadState({
        error: null,
        decrypted: true,
        isDecrypting: true,
      }),
    ).toBe("pending");
    expect(resolveMailReadState({ error: null, decrypted: true })).toBe(
      "decrypted",
    );
  });

  it("uses message membership rather than the currently open folder for copy context", () => {
    const mailboxes = [{ id: "sent", role: "sent" }];
    expect(
      resolveMailMessageContext({ keywords: { $draft: true } }, mailboxes),
    ).toBe("draft");
    expect(
      resolveMailMessageContext({ mailboxIds: { sent: true } }, mailboxes),
    ).toBe("sent");
    expect(
      resolveMailMessageContext({ mailboxIds: { inbox: true } }, mailboxes),
    ).toBe("received");
  });

  it("uses factual encryption copy for every message and reader state", () => {
    expect(MAIL_ENCRYPTION_HINT).toContain("attachments");
    for (const messageState of [
      "plain",
      "inline_pgp",
      "pgp_mime",
      "internal_e2ee",
      "unknown_encrypted",
    ] as const) {
      for (const readState of [
        "pending",
        "decrypted",
        "read_limit",
        "failed",
      ] as const) {
        const notice = getMailSecurityNotice({
          ...mail,
          messageState,
          readState,
          accountEncryptedAtRest: true,
        });
        expect(`${notice.label} ${notice.description}`).not.toMatch(/\bmay\b/i);
      }
    }
    expect(MAIL_ENCRYPTION_HINT).not.toMatch(/\bmay\b/i);
  });
});

describe("first contact with a sender", () => {
  it("is ordinary information, not a warning, while changed or failed keys stay warnings", () => {
    const base = {
      ...mail,
      messageState: "pgp_mime" as const,
      signatureVerificationState: "verified" as const,
    };
    const firstContact = getMailSecurityNotice({
      ...base,
      senderKeyTrustState: { kind: "unpinned" },
    });
    expect(firstContact.tone).toBe("encrypted");
    expect(firstContact.label).toBe(
      "PGP encrypted: signature matches the sender's published key",
    );
    expect(firstContact.description).toContain("No key is saved for this sender yet.");
    expect(
      getMailSecurityNotice({
        ...base,
        senderKeyTrustState: {
          kind: "key_changed",
          oldFingerprint: "A".repeat(40),
          newFingerprint: "B".repeat(40),
        },
      }).tone,
    ).toBe("warning");
    expect(
      getMailSecurityNotice({
        ...base,
        signatureVerificationState: "failed",
        senderKeyTrustState: { kind: "unpinned" },
      }).tone,
    ).toBe("warning");
    expect(
      getMailSecurityNotice({ ...base, senderKeyTrustState: { kind: "missing" } }).tone,
    ).toBe("warning");
  });
});

it("reports detached signatures independently of encryption and only confirms a trusted match", () => {
  const confirmed = { ...mail, signatureVerificationState: "verified" as const, senderKeyTrustState: { kind: "pinned" as const } };
  expect(getMailSecurityNotice(confirmed).label).toBe("PGP-signed message");
  expect(getMailSignatureNotice(confirmed)?.confirmed).toBe(true);
  expect(getMailSignatureNotice(confirmed)?.caption).toBe("PGP verified");
  expect(getMailSignatureNotice(confirmed)?.description).toContain("matches saved key");
  expect(getMailSignatureNotice({ ...confirmed, readState: "pending" })).toBeNull();
  expect(getMailSignatureNotice({ ...confirmed, senderKeyTrustState: { kind: "unavailable", reason: "history" } })?.confirmed).toBe(false);
  expect(getMailSignatureNotice({ ...mail, signatureVerificationState: "attached_key" })?.confirmed).toBe(false);
  expect(getMailSignatureNotice({ ...mail, signatureVerificationState: "unverified" })?.label).toBe("PGP signature not verified");
  expect(getMailSignatureNotice(mail)).toBeNull();
});

it("explains why a saved key cannot confirm an unsigned message", () => {
  const unsigned = { ...mail, senderKeyTrustState: { kind: "pinned" as const } };
  expect(getMailSignatureNotice(unsigned)).toMatchObject({
    caption: "Unsigned",
    confirmed: false,
    description: expect.stringContaining("no PGP signature"),
  });
  expect(getMailSignatureNotice({ ...unsigned, readState: "pending" })).toBeNull();
  expect(getMailSignatureNotice({ ...unsigned, signatureVerificationState: "failed" })?.confirmed).toBe(false);
  expect(getMailSecurityNotice(unsigned)).toEqual(getMailSecurityNotice(mail));
});

describe("encrypted mail without a signature", () => {
  const sender = "alice@solace.test";
  const passed = (domain: string) => [
    `mx.solace.test; dkim=pass header.d=${domain}; dmarc=pass header.from=${domain} policy.dmarc=reject`,
  ];
  const message = { from: [{ email: sender }], to: [{ email: "bob@solace.test" }] };
  const unsigned: MailSecurityNoticeInput = {
    ...mail,
    messageState: "pgp_mime",
    accountEncryptedAtRest: true,
    senderKeyTrustState: { kind: "unpinned" },
    message,
  };
  const quiet = (input: MailSecurityNoticeInput) => {
    expect(getMailSecurityNotice(input).tone).toBe("encrypted");
    return getMailSignatureNotice(input);
  };

  it.each([
    ["never saved", { kind: "unpinned" }],
    ["saved", { kind: "pinned" }],
    ["your own", { kind: "self" }],
  ] as const)("warns that the sender is not confirmed when a Solace address is %s", (_name, senderKeyTrustState) => {
    const input = { ...unsigned, senderKeyTrustState };
    const notice = getMailSecurityNotice(input);
    expect(notice).toMatchObject({ label: "Encrypted, not signed", tone: "warning" });
    expect(notice.description).toContain("has no signature, so the sender is not confirmed");
    expect(notice.description).toContain("when every recipient, including Bcc, has a Solace account");
    expect(notice.description).not.toMatch(/forg|fake|\bmay\b/i);
    expect(getMailSignatureNotice(input)).toMatchObject({ label: "Not signed", tone: "warning", confirmed: false });
  });

  it("does not call unencrypted mail from a Solace address encrypted", () => {
    expect(getMailSecurityNotice({ ...unsigned, messageState: "plain" })).toMatchObject({ label: "Not signed", tone: "warning" });
  });

  it("warns when any of several From addresses is a Solace address", () => {
    const from = [{ email: "sam@example.com" }, { email: sender }];
    expect(getMailSecurityNotice({ ...unsigned, message: { ...message, from } }).tone).toBe("warning");
  });

  it("stays quiet about outside mail, which the server encrypts after receipt", () => {
    const outside = { ...message, from: [{ email: "sam@example.com" }] };
    for (const email of ["sam@example.com", "alice@solace.test.example.com", "alice@notsolace.test"])
      expect(
        quiet({ ...unsigned, senderKeyTrustState: { kind: "not_applicable" }, message: { ...message, from: [{ email }] } }),
      ).toBeNull();
    expect(quiet({ ...unsigned, senderKeyTrustState: { kind: "pinned" }, message: outside })).toMatchObject({
      caption: "Unsigned",
      tone: "plain",
    });
  });

  it("names Solace's own mail automatic only when the server verified its address", () => {
    const system = { ...message, from: [{ email: "noreply@solace.test" }] };
    const verified = { ...system, "header:Authentication-Results:asText:all": passed("solace.test") };
    expect(quiet({ ...unsigned, message: verified })).toMatchObject({
      caption: "Automatic message, not signed",
      tone: "plain",
      confirmed: false,
      description: expect.stringContaining("the sender is not confirmed"),
    });
    expect(getMailSecurityNotice({ ...unsigned, message: system }).tone).toBe("warning");
    expect(
      getMailSecurityNotice({ ...unsigned, message: { ...verified, from: [{ email: "alice@solace.test" }] } }).tone,
    ).toBe("warning");
  });

  it("names an automatic reply without confirming who sent it", () => {
    for (const value of ["auto-replied", " Auto-Generated; owner-email=\"a@solace.test\""]) {
      expect(quiet({ ...unsigned, message: { ...message, "header:Auto-Submitted:asText": value } })).toMatchObject({
        caption: "Automatic message, not signed",
        confirmed: false,
        description: expect.stringContaining("the sender is not confirmed"),
      });
    }
    for (const value of ["no", " No", "", null])
      expect(
        getMailSecurityNotice({ ...unsigned, message: { ...message, "header:Auto-Submitted:asText": value } }).tone,
      ).toBe("warning");
  });

  it("explains mail that also left Solace, which is unsigned by default, once the server verified the sender", () => {
    const mixed = { ...message, cc: [{ email: "sam@example.com" }] };
    expect(
      quiet({ ...unsigned, message: { ...mixed, "header:Authentication-Results:asText:all": passed("solace.test") } }),
    ).toMatchObject({ caption: "Unsigned", tone: "plain", description: expect.stringContaining("someone outside Solace") });
    expect(getMailSecurityNotice({ ...unsigned, message: mixed }).tone).toBe("warning");
  });

  it("leaves signed mail, key warnings and unread mail as they were", () => {
    for (const extra of [
      { signatureVerificationState: "verified", senderKeyTrustState: { kind: "pinned" } },
      { signatureVerificationState: "verified", senderKeyTrustState: { kind: "self" } },
      { signatureVerificationState: "failed" },
      { senderKeyTrustState: { kind: "missing" } },
      { readState: "pending" },
    ] as const) {
      const { message: _message, ...before } = { ...unsigned, ...extra };
      expect(getMailSecurityNotice({ ...unsigned, ...extra })).toEqual(getMailSecurityNotice(before));
    }
    expect(getMailSignatureNotice({ ...unsigned, readState: "pending" })).toBeNull();
  });
});
