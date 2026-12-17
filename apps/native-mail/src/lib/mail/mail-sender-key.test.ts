import { activateSessionData, suspendSessionData } from "@workspace/native-core/lib/session-data-lifecycle";
import {
  decryptMailMessage,
  decryptPgpMimeMessage,
  ensureVaultLoaded,
} from "./mail-crypto";
import { mailApiService } from "@workspace/native-core/lib/api";
import {
  clearSenderKeyCache,
  decryptEncryptedMessage,
  resolveSenderVerification,
} from "./mail-sender-key";
import {
  classifyMessageEncryption,
  resolveInlinePgpArmoredCiphertext,
} from "./message-security";
import type { MailRuntime } from "./mail-runtime";
import type { JmapEmailMessage } from "./types";

jest.mock("./mail-crypto", () => ({
  ensureVaultLoaded: jest.fn(),
  decryptMailMessage: jest.fn(),
  decryptPgpMimeMessage: jest.fn(),
}));

// Key continuity is covered by mail-trust.test.ts; here the directory key is the saved key.
jest.mock("./mail-trust", () => ({
  inspectExternalMailSender: async () => ({ senderKeyTrustState: { kind: "not_applicable" } }),
  inspectPinnedMailSender: async (
    _email: string,
    lookup: () => Promise<string>,
  ) => ({
    senderPublicKeyArmored: await lookup().catch(() => undefined),
    senderKeyTrustState: { kind: "pinned" },
  }),
}));
jest.mock("@workspace/native-core/lib/api", () => ({
  mailApiService: { getRecipientKey: jest.fn() },
}));
const getRecipientKey = jest.mocked(mailApiService.getRecipientKey);

jest.mock("./message-security", () => ({
  classifyMessageEncryption: jest.fn(),
  resolveInlinePgpArmoredCiphertext: jest.fn(),
}));

function createRuntime(
  overrides: Partial<MailRuntime> = {},
): MailRuntime {
  return {
    config: {
      defaultDomain: "solace.onl",
      discoveryBaseUrl: "https://mail.solace.onl",
      signupEnabled: true,
      oauth: {} as MailRuntime["config"]["oauth"],
    },
    client: {} as MailRuntime["client"],
    session: { username: "alice@solace.onl" } as MailRuntime["session"],
    accountId: "acc-1",
    mailboxes: [],
    identities: [{ id: "identity-1", email: "alice@solace.onl", name: "Alice" }],
    pickerIdentities: [
      { id: "identity-1", email: "alice@solace.onl", name: "Alice" },
    ],
    encryptedAtRest: false,
    mailServerPolicy: {} as MailRuntime["mailServerPolicy"],
    ...overrides,
  };
}

describe("resolveSenderVerification", () => {
  beforeEach(() => {
    activateSessionData("synthetic-user");
    jest.clearAllMocks();
    clearSenderKeyCache();
    (ensureVaultLoaded as jest.Mock).mockResolvedValue({
      vault: { publicKeyArmored: "self-public-key" },
    });
    (getRecipientKey as jest.Mock).mockResolvedValue({
      publicKeyArmored: "bob-public-key",
    });
  });

  it("returns the vault public key for the current user", async () => {
    const { senderPublicKeyArmored: key } = await resolveSenderVerification(
      createRuntime(),
      "Alice@Solace.Onl",
    );

    expect(key).toBe("self-public-key");
    expect(ensureVaultLoaded).toHaveBeenCalled();
    expect(getRecipientKey).not.toHaveBeenCalled();
  });

  it("looks up the directory key for another internal sender", async () => {
    const { senderPublicKeyArmored: key } = await resolveSenderVerification(
      createRuntime(),
      "bob@solace.onl",
    );

    expect(key).toBe("bob-public-key");
    expect(getRecipientKey).toHaveBeenCalledWith("bob@solace.onl");
    expect(ensureVaultLoaded).not.toHaveBeenCalled();
  });

  it("returns no key for external senders", async () => {
    const { senderPublicKeyArmored: key } = await resolveSenderVerification(
      createRuntime(),
      "friend@example.com",
    );

    expect(key).toBeUndefined();
    expect(getRecipientKey).not.toHaveBeenCalled();
    expect(ensureVaultLoaded).not.toHaveBeenCalled();
  });

  it("returns no key when the sender address is missing", async () => {
    expect(
      (await resolveSenderVerification(createRuntime(), undefined))
        .senderPublicKeyArmored,
    ).toBeUndefined();
  });

  it("returns no key when the directory lookup fails", async () => {
    (getRecipientKey as jest.Mock).mockRejectedValue(new Error("not found"));

    expect(
      (await resolveSenderVerification(createRuntime(), "bob@solace.onl"))
        .senderPublicKeyArmored,
    ).toBeUndefined();
  });

  it("looks a sender up once however many messages they sent", async () => {
    const runtime = createRuntime();

    const keys = await Promise.all([
      resolveSenderVerification(runtime, "bob@solace.onl"),
      resolveSenderVerification(runtime, "Bob@Solace.Onl"),
    ]);
    await resolveSenderVerification(runtime, "bob@solace.onl");

    expect(keys.map((result) => result.senderPublicKeyArmored)).toEqual([
      "bob-public-key",
      "bob-public-key",
    ]);
    expect(getRecipientKey).toHaveBeenCalledTimes(1);
  });

  it("retries a failed lookup on the next message", async () => {
    (getRecipientKey as jest.Mock).mockRejectedValueOnce(new Error("offline"));
    const runtime = createRuntime();

    expect(
      (await resolveSenderVerification(runtime, "bob@solace.onl"))
        .senderPublicKeyArmored,
    ).toBeUndefined();
    expect(
      (await resolveSenderVerification(runtime, "bob@solace.onl"))
        .senderPublicKeyArmored,
    ).toBe("bob-public-key");
    expect(getRecipientKey).toHaveBeenCalledTimes(2);
  });
});

describe("decryptEncryptedMessage", () => {
  beforeEach(() => {
    activateSessionData("synthetic-user");
    clearSenderKeyCache();
    jest.clearAllMocks();
    (getRecipientKey as jest.Mock).mockResolvedValue({
      publicKeyArmored: "bob-public-key",
    });
    (decryptMailMessage as jest.Mock).mockResolvedValue({
      plaintext: "hello",
      signatureVerificationState: "verified",
    });
    (decryptPgpMimeMessage as jest.Mock).mockResolvedValue({
      plaintext: "hello mime",
      signatureVerificationState: "verified",
    });
    (resolveInlinePgpArmoredCiphertext as jest.Mock).mockResolvedValue(
      "-----BEGIN PGP MESSAGE-----",
    );
  });

  it("passes the sender key and address into inline PGP decrypt", async () => {
    (classifyMessageEncryption as jest.Mock).mockReturnValue("inline_pgp");
    const runtime = createRuntime();
    const message = {
      id: "msg-1",
      from: [{ email: "bob@solace.onl" }],
    } as JmapEmailMessage;

    await decryptEncryptedMessage(runtime, message);

    expect(decryptMailMessage).toHaveBeenCalledWith(
      "msg-1",
      "-----BEGIN PGP MESSAGE-----",
      "bob-public-key",
      undefined,
      "bob@solace.onl",
      false,
    );
  });

  it("passes the sender key and address into PGP/MIME decrypt", async () => {
    (classifyMessageEncryption as jest.Mock).mockReturnValue("pgp_mime");
    const runtime = createRuntime();
    const message = {
      id: "msg-2",
      from: [{ email: "bob@solace.onl" }],
      bodyStructure: { type: "multipart/encrypted" },
    } as JmapEmailMessage;

    await decryptEncryptedMessage(runtime, message);

    expect(decryptPgpMimeMessage).toHaveBeenCalledWith(
      runtime,
      "msg-2",
      message.bodyStructure,
      "bob-public-key",
      undefined,
      "bob@solace.onl",
      false,
    );
  });

  it("lets only this account's own mail verify with its earlier keys, even when another sender is pinned to the same key", async () => {
    (classifyMessageEncryption as jest.Mock).mockReturnValue("inline_pgp");
    (ensureVaultLoaded as jest.Mock).mockResolvedValue({
      vault: { publicKeyArmored: "self-public-key" },
    });
    (getRecipientKey as jest.Mock).mockResolvedValue({
      publicKeyArmored: "self-public-key",
    });
    const runtime = createRuntime();

    await decryptEncryptedMessage(runtime, {
      id: "own",
      from: [{ email: "alice@solace.onl" }],
    } as JmapEmailMessage);
    await decryptEncryptedMessage(runtime, {
      id: "other",
      from: [{ email: "bob@solace.onl" }],
    } as JmapEmailMessage);

    expect(decryptMailMessage).toHaveBeenNthCalledWith(
      1, "own", "-----BEGIN PGP MESSAGE-----", "self-public-key", undefined, "alice@solace.onl", true,
    );
    expect(decryptMailMessage).toHaveBeenNthCalledWith(
      2, "other", "-----BEGIN PGP MESSAGE-----", "self-public-key", undefined, "bob@solace.onl", false,
    );
  });
});

it("never returns native decrypted content after its account changes during download", async () => {
  activateSessionData("synthetic-user"); clearSenderKeyCache(); jest.clearAllMocks();
  let entered: (() => void) | undefined; let resume: ((value: string) => void) | undefined;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  (classifyMessageEncryption as jest.Mock).mockReturnValue("inline_pgp");
  (getRecipientKey as jest.Mock).mockResolvedValue({ publicKeyArmored: "bob-public-key" });
  (resolveInlinePgpArmoredCiphertext as jest.Mock).mockImplementationOnce(() => { entered?.(); return new Promise<string>((resolve) => { resume = resolve; }); });
  const runtime = createRuntime({ identities: [] });
  const pending = decryptEncryptedMessage(runtime, { id: "synthetic-message", from: [{ email: "bob@solace.onl" }] });
  const rejected = expect(pending).rejects.toThrow("session changed"); await started; suspendSessionData(); activateSessionData("other-synthetic-user"); resume?.("SYNTHETIC-ciphertext"); await rejected;
  expect(decryptMailMessage).not.toHaveBeenCalled();
});
