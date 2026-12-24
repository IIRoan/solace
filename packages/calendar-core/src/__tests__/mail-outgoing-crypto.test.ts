import { describe, expect, it, jest } from "@jest/globals";
import { UntrustedMailDomainError } from "../mail-addresses";
import type { ScopedOutgoingJmapMessage } from "../mail-jmap-email-set";
import {
  sealMailForSelf,
  sealOutgoingMessageBody,
  sendJmapMailCommand,
  type MailSealer,
} from "../mail-outgoing-crypto";

function createSealer() {
  const encrypt = jest.fn<MailSealer["encrypt"]>(async (input) => ({
    armoredMessage: `ARMOR(${input.recipientPublicKeysArmored.join("+")})`,
  }));
  const upload = jest.fn<MailSealer["upload"]>(async () => ({
    blobId: "sealed-blob",
    size: 321,
  }));
  return {
    encrypt,
    upload,
    sealer: {
      isCurrent: () => true,
      selfPublicKeyArmored: "self-key",
      encrypt,
      upload,
    },
  };
}

const getRecipientPublicKey = jest.fn(async (email: string) => `key:${email}`);
const hasSavedRecipientKey = jest.fn(async (_recipients: string[]) => false);
const attachment = {
  filename: "notes.txt",
  contentType: "text/plain",
  content: new Uint8Array([104, 105]),
};

describe("sealMailForSelf", () => {
  it("encrypts text, HTML and attachments as one MIME body to the account's own key only", async () => {
    const { encrypt, upload, sealer } = createSealer();

    await expect(
      sealMailForSelf(
        {
          text: "Draft body",
          html: "<p>Draft body</p>",
          attachments: [attachment],
        },
        sealer,
      ),
    ).resolves.toEqual({ blobId: "sealed-blob", size: 321 });

    expect(encrypt).toHaveBeenCalledTimes(1);
    const { plaintext, recipientPublicKeysArmored } = encrypt.mock.calls[0][0];
    expect(recipientPublicKeysArmored).toEqual(["self-key"]);
    expect(plaintext).toContain("multipart/mixed");
    expect(plaintext).toContain("Draft body");
    expect(plaintext).toContain("<p>Draft body</p>");
    expect(plaintext).toContain('filename="notes.txt"');
    expect(upload).toHaveBeenCalledWith("ARMOR(self-key)");
  });
});

describe("sendJmapMailCommand", () => {
  const sender = {
    identityId: "identity",
    fromEmail: "owner@solace.test",
    fromName: "Owner",
    draftsMailboxId: "drafts",
    sentMailboxId: "sent",
  };
  const command = { to: "leave@news.example", subject: "stop", body: "Please unsubscribe me." };

  it("submits the command in plaintext with a Sent copy sealed to the sender alone", async () => {
    const { encrypt, sealer } = createSealer();
    const session = { id: "synthetic-session" };
    const ensureEncryptOnAppendDisabled = jest.fn(async (_session: typeof session) => undefined);
    const sendMessage = jest.fn(async (_session: typeof session, _input: ScopedOutgoingJmapMessage) => undefined);

    await sendJmapMailCommand(
      { client: { ensureEncryptOnAppendDisabled, sendMessage }, session, accountId: "command-owner", createSealer: async () => sealer },
      sender,
      "unsubscribe:opaque-message",
      command,
    );

    expect(ensureEncryptOnAppendDisabled).toHaveBeenCalledWith(session);
    expect(encrypt.mock.calls[0]?.[0].recipientPublicKeysArmored).toEqual(["self-key"]);
    expect(sendMessage).toHaveBeenCalledWith(
      session,
      expect.objectContaining({
        ...sender,
        to: ["leave@news.example"],
        subject: "stop",
        textBody: "Please unsubscribe me.",
        sentCopyCiphertext: { blobId: "sealed-blob", size: 321 },
        sendScope: expect.stringMatching(/^action:/),
      }),
    );
  });

  it("refuses to send without a mail account", async () => {
    const sendMessage = jest.fn(async () => undefined);
    await expect(
      sendJmapMailCommand(
        { client: { ensureEncryptOnAppendDisabled: async () => undefined, sendMessage }, session: {}, accountId: null, createSealer: () => createSealer().sealer },
        sender,
        "unsubscribe:opaque-message",
        command,
      ),
    ).rejects.toThrow("Your mailbox is not connected.");
    expect(sendMessage).not.toHaveBeenCalled();
  });
});

describe("sealOutgoingMessageBody", () => {
  it("uses the sender's own key for any of their plus addresses", async () => {
    const { encrypt, sealer } = createSealer();
    await sealOutgoingMessageBody({
      recipients: ["alice+notes@solace.onl", "bob+team@solace.onl"],
      senderEmail: "alice+orders@solace.onl",
      internalDomain: "solace.onl",
      content: { text: "Hello" },
      sealer,
      getRecipientPublicKey,
      hasSavedRecipientKey,
    });
    expect(encrypt.mock.calls[0]?.[0].recipientPublicKeysArmored).toEqual(["self-key", "key:bob+team@solace.onl"]);
  });

  it("never looks up the account behind a masked address", async () => {
    const { encrypt, sealer } = createSealer();
    getRecipientPublicKey.mockClear();
    await expect(
      sealOutgoingMessageBody({
        recipients: ["33mlvoaoncwjahoj.aa48g7xuzj6gnzvlsmlj1l9s@solace.test"],
        senderEmail: "alice@solace.test",
        internalDomain: "solace.test",
        content: { text: "Hello" },
        sealer,
        getRecipientPublicKey,
        hasSavedRecipientKey,
      }),
    ).rejects.toThrow("is a masked address");
    expect(getRecipientPublicKey).not.toHaveBeenCalled();
    expect(encrypt).not.toHaveBeenCalled();
  });

  it("submits external mail in plaintext and seals its Sent copy to the sender alone", async () => {
    const { encrypt, upload, sealer } = createSealer();

    const body = await sealOutgoingMessageBody({
      recipients: ["bob@solace.onl", "friend@example.com"],
      senderEmail: "alice@solace.onl",
      internalDomain: "solace.onl",
      content: {
        text: "Hello",
        html: "<p>Hello</p>",
        attachments: [attachment],
      },
      sealer,
      getRecipientPublicKey,
      hasSavedRecipientKey,
    });

    expect(body).toMatchObject({
      kind: "plaintext",
      contentFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
      isCurrent: sealer.isCurrent,
      textBody: "Hello",
      encrypted: false,
      sentCopyCiphertext: { blobId: "sealed-blob", size: 321 },
    });
    expect(encrypt).toHaveBeenCalledWith({
      plaintext: expect.stringContaining('filename="notes.txt"'),
      recipientPublicKeysArmored: ["self-key"],
    });
    expect(upload).toHaveBeenCalledTimes(1);
    expect(getRecipientPublicKey).not.toHaveBeenCalled();
  });

  it("encrypts internal mail to every recipient plus the sender, so the Sent copy stays readable", async () => {
    const { encrypt, sealer } = createSealer();

    const body = await sealOutgoingMessageBody({
      recipients: ["bob@solace.onl", "alice@solace.onl"],
      senderEmail: "Alice@solace.onl",
      internalDomain: "solace.onl",
      content: { text: "Secret" },
      sealer,
      getRecipientPublicKey,
      hasSavedRecipientKey,
    });

    expect(body).toMatchObject({
      kind: "inline",
      contentFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
      isCurrent: sealer.isCurrent,
      textBody: "ARMOR(self-key+key:bob@solace.onl)",
      encrypted: true,
      sentCopyCiphertext: null,
    });
    expect(encrypt).toHaveBeenCalledWith({
      plaintext: "Secret",
      recipientPublicKeysArmored: ["self-key", "key:bob@solace.onl"],
    });
    expect(getRecipientPublicKey).not.toHaveBeenCalledWith("alice@solace.onl");
  });

  it("refuses unencrypted mail to a recipient whose key this device saved, before anything is sealed", async () => {
    const { encrypt, upload, sealer } = createSealer();
    const saved = jest.fn(async (_recipients: string[]) => true);

    await expect(
      sealOutgoingMessageBody({
        recipients: ["pinned@elsewhere.example", "friend@example.com"],
        senderEmail: "alice@solace.onl",
        internalDomain: "solace.onl",
        content: { text: "Hello" },
        sealer,
        getRecipientPublicKey,
        hasSavedRecipientKey: saved,
      }),
    ).rejects.toThrow(
      "Someone on this message has a saved encryption key, so it can't be sent unencrypted.",
    );
    expect(saved).toHaveBeenCalledWith([
      "pinned@elsewhere.example",
      "friend@example.com",
    ]);
    expect(encrypt).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });

  it.each([
    { recipient: "friend@example.com", kind: "plaintext" },
    { recipient: "bob@solace.onl", kind: "inline" },
  ])("reports $kind mail ready before sealing it, and stops when the editor refuses", async ({ recipient, kind }) => {
    const { encrypt, upload, sealer } = createSealer();
    const input = {
      recipients: [recipient],
      senderEmail: "alice@solace.onl",
      internalDomain: "solace.onl",
      content: { text: "Hello" },
      sealer,
      getRecipientPublicKey,
      hasSavedRecipientKey,
    };
    const refuse = () => {
      throw new Error("closed");
    };
    await expect(sealOutgoingMessageBody({ ...input, onRecipientsReady: refuse })).rejects.toThrow("closed");
    expect(encrypt).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();

    const onRecipientsReady = jest.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(encrypt).not.toHaveBeenCalled();
    });
    await expect(sealOutgoingMessageBody({ ...input, onRecipientsReady })).resolves.toMatchObject({ kind });
    expect(onRecipientsReady).toHaveBeenCalledTimes(1);
  });

  it("never reports ready when a recipient's key is refused", async () => {
    const { sealer } = createSealer();
    const onRecipientsReady = jest.fn();
    await expect(
      sealOutgoingMessageBody({
        recipients: ["bob@solace.onl"],
        senderEmail: "alice@solace.onl",
        internalDomain: "solace.onl",
        content: { text: "Hello" },
        sealer,
        getRecipientPublicKey: async () => {
          throw new Error("key changed");
        },
        hasSavedRecipientKey,
        onRecipientsReady,
      }),
    ).rejects.toThrow("key changed");
    expect(onRecipientsReady).not.toHaveBeenCalled();
  });

  it("still sends mixed mail when only a Solace recipient has a saved key", async () => {
    const { sealer } = createSealer();
    const saved = jest.fn(async (recipients: string[]) =>
      recipients.includes("bob@solace.onl"),
    );

    const body = await sealOutgoingMessageBody({
      recipients: ["bob@solace.onl", "friend@example.com"],
      senderEmail: "alice@solace.onl",
      internalDomain: "solace.onl",
      content: { text: "Hello" },
      sealer,
      getRecipientPublicKey,
      hasSavedRecipientKey: saved,
    });

    expect(body).toMatchObject({ kind: "plaintext", encrypted: false });
    expect(saved).toHaveBeenCalledWith(["friend@example.com"]);
  });

  it("refuses to decide encryption without a mail domain", async () => {
    const { encrypt, sealer } = createSealer();

    await expect(
      sealOutgoingMessageBody({
        recipients: ["bob@solace.onl"],
        senderEmail: "alice@solace.onl",
        internalDomain: " ",
        content: { text: "Hello" },
        sealer,
        getRecipientPublicKey,
        hasSavedRecipientKey,
      }),
    ).rejects.toThrow(UntrustedMailDomainError);
    expect(encrypt).not.toHaveBeenCalled();
  });

  it("carries sealed attachment MIME through raw import so delivery recognizes encryption", async () => {
    const { encrypt, upload, sealer } = createSealer();

    const body = await sealOutgoingMessageBody({
      recipients: ["bob@solace.onl"],
      senderEmail: "alice@solace.onl",
      internalDomain: "solace.onl",
      content: { text: "See attached", attachments: [attachment] },
      sealer,
      getRecipientPublicKey,
      hasSavedRecipientKey,
    });

    expect(body).toMatchObject({
      kind: "import",
      contentFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
      isCurrent: sealer.isCurrent,
      textBody: "",
      encrypted: true,
      pgpMimeMessage: "ARMOR(self-key+key:bob@solace.onl)",
      sentCopyCiphertext: null,
    });
    expect(encrypt.mock.calls[0][0].plaintext).toContain("multipart/mixed");
    expect(encrypt.mock.calls[0][0].plaintext).toContain(
      'filename="notes.txt"',
    );
    expect(upload).not.toHaveBeenCalled();
  });
});

describe("outgoing snapshot boundaries", () => {
  it("changes the content fingerprint for actual text, HTML or attachment byte edits", async () => {
    const { fingerprintMailContent } = await import("../mail-outgoing-crypto");
    const base = {
      text: "body",
      html: "<p>body</p>",
      attachments: [attachment],
    };
    const fingerprint = await fingerprintMailContent(base, () => true);
    for (const content of [
      { ...base, text: "other" },
      { ...base, html: "<p>other</p>" },
      {
        ...base,
        attachments: [{ ...attachment, content: new Uint8Array([104, 106]) }],
      },
    ])
      expect(await fingerprintMailContent(content, () => true)).not.toBe(
        fingerprint,
      );
  });

  it("refuses a stale snapshot before encrypting and after an awaited lookup", async () => {
    const { encrypt, sealer } = createSealer();
    let current = false;
    const guarded = { ...sealer, isCurrent: () => current };
    const input = {
      recipients: ["bob@solace.onl"],
      senderEmail: "alice@solace.onl",
      internalDomain: "solace.onl",
      content: { text: "body" },
      sealer: guarded,
      getRecipientPublicKey: async () => {
        current = false;
        return "peer-key";
      },
      hasSavedRecipientKey,
    };
    await expect(sealOutgoingMessageBody(input)).rejects.toThrow(
      "mailbox changed",
    );
    expect(encrypt).not.toHaveBeenCalled();
    current = true;
    await expect(sealOutgoingMessageBody(input)).rejects.toThrow(
      "mailbox changed",
    );
    expect(encrypt).not.toHaveBeenCalled();
  });

  it("checks the snapshot again after encryption before uploading", async () => {
    const { upload, sealer } = createSealer();
    let current = true;
    const guarded = {
      ...sealer,
      isCurrent: () => current,
      encrypt: async () => {
        current = false;
        return { armoredMessage: "ciphertext" };
      },
    };
    await expect(sealMailForSelf({ text: "body" }, guarded)).rejects.toThrow(
      "mailbox changed",
    );
    expect(upload).not.toHaveBeenCalled();
  });

  it("rejects an encrypted variant at the plaintext upload boundary", async () => {
    const { uploadPlaintextMailAttachments } =
      await import("../mail-outgoing-crypto");
    const upload = jest.fn(async () => "uploaded");
    const encrypted = {
      kind: "import" as const,
      textBody: "",
      encrypted: true as const,
      pgpMimeMessage: "ciphertext",
      contentFingerprint: "a".repeat(64),
      isCurrent: () => true,
      sentCopyCiphertext: null,
    };
    // @ts-expect-error Encrypted variants cannot enter the plaintext attachment upload boundary.
    const blockedUpload = uploadPlaintextMailAttachments(encrypted, upload);
    await expect(blockedUpload).rejects.toThrow("cannot upload plaintext");
    expect(upload).not.toHaveBeenCalled();
  });
});
