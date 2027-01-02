import { createMailSendRecovery } from "../mail-send-recovery";
import { describe, expect, it, jest } from "@jest/globals";
import {
  buildDraftMethodCalls,
  buildSendMessageMethodCalls,
  confirmJmapSend,
  mailSendRecordSchema,
  readMailSendRecord,
  remainingMailSendHold,
  saveJmapDraft,
  sendJmapMessage,
  UNKNOWN_SUBMISSION,
  UNKNOWN_SUBMISSION_WITHOUT_DRAFT,
  createMailSendAttempt,
  createMailSendSessionId,
  createMailSendScopeLifetime,
  continueMailSendInBackground,
  getCurrentMailComposeDraftId,
  hasUnansweredMailSend,
  refusedRecipientsNotice,
  EARLIER_VERSION_SCHEDULED,
  EarlierVersionSentError,
  isUnconfirmedMailSend,
  isMailSendScopeOpen,
  bindMailSendOwner,
  discardMailSendAttempt,
  withMailSendCommand,
  getMailSendAttemptStore,
  clearMailSendAttempts,
  completeMailSendAttempt,
  runMailSendAction,
  JmapHttpStatusError,
  cancelHeldJmapSubmission,
  listScheduledJmapSends,
  type JmapDraft,
  type JmapRequest,
  type OutgoingJmapMessage,
  withDraftsSeen,
} from "../mail-jmap-email-set";
import type { MailMessageFlags } from "../mail-mailbox-refresh";
import type { JmapMethodCallLike } from "../mail-server-policy";

const base = {
  draftsMailboxId: "drafts",
  fromEmail: "alice@solace.onl",
  to: ["bob@example.com"],
  subject: "Hi",
  textBody: "Hello",
  identityId: "identity-1",
  sentCopyCiphertext: null,
};

const pgpMimeBody = (blobId: string, size: number) => ({
  bodyStructure: {
    type: "multipart/encrypted",
    subParts: [
      { type: "application/pgp-encrypted", partId: "pgp-version" },
      { type: "application/octet-stream", blobId, size },
    ],
  },
  bodyValues: { "pgp-version": { value: "Version: 1\r\n" } },
});

function createdEmails(calls: ReturnType<typeof buildSendMessageMethodCalls>) {
  return calls[0][1].create as Record<string, Record<string, unknown>>;
}

describe("sending from a plus address", () => {
  const plus = { ...base, fromEmail: "alice+orders@solace.onl", fromName: "Alice", identityId: "identity-1+orders" };
  const respond = (identity: Record<string, unknown>, submission: Record<string, unknown>) =>
    jest.fn<JmapRequest>(async (_using, calls) => ({
      methodResponses: calls.map(([method, , id]): JmapMethodCallLike => {
        if (id === "i1") return [method, identity, id];
        if (method === "EmailSubmission/set") return [method, submission, id];
        return [method, id === "c1" ? { created: { draft1: { id: "email", threadId: "thread" } } } : {}, id];
      }),
    }));
  const context = (request: JmapRequest, onCleanupError = jest.fn()) => ({
    mailAccountId: "mail",
    submissionAccountId: "submission",
    policy: null,
    request,
    attempt: createMailSendAttempt(plus.fromEmail),
    onCleanupError,
  });

  it("has the server verify the address in the same request and leaves no identity behind", async () => {
    const request = respond({ created: { from1: { id: "new" } } }, { created: { s1: { id: "sent" } } });
    await expect(sendJmapMessage(plus, context(request))).resolves.toMatchObject({ submissionId: "sent" });
    const calls = request.mock.calls[0]?.[1] ?? [];
    expect(calls.map(([method, params, id]) => [method, params.accountId, id])).toEqual([
      ["Identity/set", "submission", "i1"],
      ["Email/set", "mail", "c1"],
      ["EmailSubmission/set", "submission", "c2"],
      ["Identity/set", "submission", "i2"],
      ["EmailSubmission/get", "submission", "c4"],
    ]);
    expect(calls[0]?.[1].create).toEqual({ from1: { email: "alice+orders@solace.onl", name: "Alice" } });
    expect(calls[1]?.[1]).toMatchObject({ create: { draft1: { from: [{ name: "Alice", email: "alice+orders@solace.onl" }] } } });
    expect(calls[2]?.[1]).toMatchObject({
      create: { s1: { identityId: "#from1", envelope: { mailFrom: { email: "alice+orders@solace.onl" } } } },
    });
    expect(calls[3]?.[1]["#destroy"]).toEqual({ resultOf: "i1", name: "Identity/set", path: "/created/from1/id" });
  });

  it("keeps an accepted send when the identity could not be removed", async () => {
    const request = respond({ created: { from1: { id: "new" } } }, { created: { s1: { id: "sent" } } });
    const failing: JmapRequest = async (using, calls) => {
      const envelope = await request(using, calls);
      return { methodResponses: envelope.methodResponses?.map((entry): JmapMethodCallLike => entry[2] === "i2" ? ["error", { type: "invalidResultReference" }, "i2"] : entry) };
    };
    const onCleanupError = jest.fn();
    await expect(sendJmapMessage(plus, context(failing, onCleanupError))).resolves.toMatchObject({ submissionId: "sent" });
    expect(onCleanupError).toHaveBeenCalledTimes(1);
  });

  it("says which address was refused, sends nothing and removes the message it stored", async () => {
    const request = respond(
      { notCreated: { from1: { type: "invalidProperties", description: "E-mail address not configured for this account." } } },
      { notCreated: { s1: { type: "invalidProperties" } } },
    );
    const refused = context(request);
    await expect(sendJmapMessage(plus, refused)).rejects.toThrow("The mail server won't send from alice+orders@solace.onl.");
    expect(refused.attempt.mayHaveSubmitted).toBe(false);
    expect(request.mock.calls[1]?.[1][0]).toEqual(["Email/set", { accountId: "mail", destroy: ["email"] }, "c1"]);
  });
});

describe("buildSendMessageMethodCalls", () => {
  it("creates the submitted email and an EmailSubmission with an explicit envelope", () => {
    const calls = buildSendMessageMethodCalls({
      ...base,
      to: ["User Two <user2@example.com>", "cara@example.com"],
      bcc: ["cara@example.com"],
    });

    expect(calls.map(([method, , id]) => [method, id])).toEqual([
      ["Email/set", "c1"],
      ["EmailSubmission/set", "c2"],
    ]);
    expect(createdEmails(calls).draft1).toEqual({
      mailboxIds: { drafts: true },
      keywords: { $seen: true, $draft: true },
      from: [{ email: "alice@solace.onl" }],
      to: [
        { name: "User Two", email: "user2@example.com" },
        { email: "cara@example.com" },
      ],
      bcc: [{ email: "cara@example.com" }],
      subject: "Hi",
      textBody: [{ partId: "text", type: "text/plain" }],
      bodyValues: { text: { value: "Hello" } },
    });
    expect(calls[1][1]).toEqual({
      create: {
        s1: {
          emailId: "#draft1",
          identityId: "identity-1",
          envelope: {
            mailFrom: { email: "alice@solace.onl" },
            rcptTo: [
              { email: "user2@example.com" },
              { email: "cara@example.com" },
            ],
          },
        },
      },
    });
  });

  it("builds html and file attachments with CRLF bodies for plaintext sends", () => {
    const draft = createdEmails(
      buildSendMessageMethodCalls({
        ...base,
        textBody: "Line 1\nLine 2",
        htmlBody: "<p>Hi</p>",
        attachments: [
          {
            blobId: "blob-1",
            name: "a.pdf",
            type: "application/pdf",
            size: 10,
          },
        ],
      }),
    ).draft1;

    expect(draft).toEqual(
      expect.objectContaining({
        textBody: [{ partId: "text", type: "text/plain" }],
        htmlBody: [{ partId: "html", type: "text/html" }],
        bodyValues: {
          text: { value: "Line 1\r\nLine 2" },
          html: { value: "<p>Hi</p>" },
        },
        attachments: [
          {
            blobId: "blob-1",
            name: "a.pdf",
            type: "application/pdf",
            disposition: "attachment",
          },
        ],
      }),
    );
    expect(draft).not.toHaveProperty("bodyStructure");
  });

  it("puts inline images in multipart/related beside the html and files after it", () => {
    const draft = createdEmails(
      buildSendMessageMethodCalls({
        ...base,
        textBody: "Line 1\nLine 2",
        htmlBody: '<p>Hi <img src="cid:img@solace"></p>',
        attachments: [
          {
            blobId: "blob-1",
            name: "a.pdf",
            type: "application/pdf",
            size: 10,
          },
          {
            blobId: "blob-img",
            name: "inline.png",
            type: "image/png",
            size: 42,
            disposition: "inline",
            cid: "img@solace",
          },
        ],
      }),
    ).draft1;

    expect(draft).toEqual(
      expect.objectContaining({
        bodyValues: {
          text: { value: "Line 1\r\nLine 2" },
          html: { value: '<p>Hi <img src="cid:img@solace"></p>' },
        },
        bodyStructure: {
          type: "multipart/mixed",
          subParts: [
            {
              type: "multipart/alternative",
              subParts: [
                { partId: "text", type: "text/plain" },
                {
                  type: "multipart/related",
                  subParts: [
                    { partId: "html", type: "text/html" },
                    {
                      blobId: "blob-img",
                      name: "inline.png",
                      type: "image/png",
                      disposition: "inline",
                      cid: "img@solace",
                    },
                  ],
                },
              ],
            },
            {
              blobId: "blob-1",
              name: "a.pdf",
              type: "application/pdf",
              disposition: "attachment",
            },
          ],
        },
      }),
    );
    expect(draft).not.toHaveProperty("textBody");
    expect(draft).not.toHaveProperty("htmlBody");
    expect(draft).not.toHaveProperty("attachments");
  });

  it("sends internal mail as PGP/MIME and moves the encrypted submission to Sent", () => {
    const calls = buildSendMessageMethodCalls({
      ...base,
      to: ["bob@solace.onl"],
      textBody: "",
      sentMailboxId: "sent",
      pgpMimeCiphertext: { blobId: "blob-abc", size: 4096 },
      inReplyTo: ["msg-1@example.com"],
      references: ["root@example.com", "msg-1@example.com"],
      previousDraftId: "draft-old",
    });

    expect(calls[0][1]).not.toHaveProperty("destroy");
    expect(createdEmails(calls)).toEqual({
      draft1: expect.objectContaining({
        inReplyTo: ["msg-1@example.com"],
        references: ["root@example.com", "msg-1@example.com"],
        ...pgpMimeBody("blob-abc", 4096),
      }),
    });
    expect(createdEmails(calls).draft1).not.toHaveProperty("messageId");
    expect(calls[1][1]).toEqual(
      expect.objectContaining({
        onSuccessUpdateEmail: {
          "#s1": {
            "mailboxIds/sent": true,
            "mailboxIds/drafts": null,
            "keywords/$draft": null,
          },
        },
      }),
    );
    expect(calls[1][1]).not.toHaveProperty("onSuccessDestroyEmail");
  });

  it("destroys a plaintext submission once sent and keeps a self-encrypted copy in Sent", () => {
    const calls = buildSendMessageMethodCalls({
      ...base,
      fromName: "Alice",
      cc: ["carol@example.com"],
      sentMailboxId: "sent",
      sentCopyCiphertext: { blobId: "sealed-copy", size: 900 },
      inReplyTo: ["msg-1@example.com"],
      references: ["msg-1@example.com"],
    });
    const { draft1, sent1 } = createdEmails(calls);

    expect(calls[1][1]).toEqual(
      expect.objectContaining({ onSuccessDestroyEmail: ["#s1"] }),
    );
    expect(calls[1][1]).not.toHaveProperty("onSuccessUpdateEmail");
    expect(sent1).toEqual({
      mailboxIds: { sent: true },
      keywords: { $seen: true },
      messageId: draft1.messageId,
      inReplyTo: ["msg-1@example.com"],
      references: ["msg-1@example.com"],
      from: [{ email: "alice@solace.onl", name: "Alice" }],
      to: [{ email: "bob@example.com" }],
      cc: [{ email: "carol@example.com" }],
      subject: "Hi",
      ...pgpMimeBody("sealed-copy", 900),
    });
    expect(draft1.messageId).toEqual([
      expect.stringMatching(/^[0-9a-f]{32}@solace\.onl$/),
    ]);
    expect(JSON.stringify(sent1)).not.toContain("Hello");
  });

  it("never keeps the plaintext submission even without a Sent mailbox", () => {
    const calls = buildSendMessageMethodCalls({
      ...base,
      sentCopyCiphertext: { blobId: "sealed-copy", size: 900 },
    });

    expect(Object.keys(createdEmails(calls))).toEqual(["draft1"]);
    expect(calls[1][1]).toEqual(
      expect.objectContaining({ onSuccessDestroyEmail: ["#s1"] }),
    );
  });
});

describe("buildDraftMethodCalls", () => {
  it("stores a draft as PGP/MIME with readable headers and no plaintext body parts", () => {
    const calls = buildDraftMethodCalls({
      draftsMailboxId: "drafts",
      fromEmail: "alice@solace.onl",
      fromName: "Alice",
      to: ["bob@example.com"],
      bcc: ["eve@example.com"],
      subject: "Plans",
      ciphertext: { blobId: "sealed-draft", size: 512 },
      inReplyTo: ["parent@example.com"],
      references: ["root@example.com", "parent@example.com"],
      previousDraftId: "draft-old",
    });

    const [[, masked]] = buildDraftMethodCalls({ ...base, ciphertext: { blobId: "b", size: 1 }, answersMasked: true });
    expect(masked).toMatchObject({ create: { draft1: { keywords: { $seen: true, $draft: true, "$solace-masked-reply": true } } } });
    expect(calls).toEqual([
      [
        "Email/set",
        {
          create: {
            draft1: {
              mailboxIds: { drafts: true },
              keywords: { $seen: true, $draft: true },
              from: [{ email: "alice@solace.onl", name: "Alice" }],
              to: [{ email: "bob@example.com" }],
              bcc: [{ email: "eve@example.com" }],
              subject: "Plans",
              inReplyTo: ["parent@example.com"],
              references: ["root@example.com", "parent@example.com"],
              ...pgpMimeBody("sealed-draft", 512),
            },
          },
        },
        "c1",
      ],
    ]);
  });

  it("leaves the reply headers off a draft that answers nothing", () => {
    const [[, { create }]] = buildDraftMethodCalls({
      draftsMailboxId: "drafts",
      fromEmail: "alice@solace.test",
      to: [],
      subject: "Plans",
      ciphertext: { blobId: "sealed-draft", size: 512 },
      inReplyTo: undefined,
      references: [],
    });
    expect(JSON.stringify(create)).not.toMatch(/inReplyTo|references/);
  });
});

describe("saveJmapDraft", () => {
  const draft = (previousDraftId?: string): JmapDraft => ({
    draftsMailboxId: "drafts",
    fromEmail: "alice@solace.test",
    to: ["bob@example.com"],
    subject: "Plans",
    ciphertext: { blobId: "sealed-draft", size: 512 },
    previousDraftId,
  });

  /** A mail server that, like Stalwart, answers a refused create and still runs the deletions beside it. */
  function mailServer(ids: string[]) {
    const stored = new Set(ids);
    const state = { full: false, dropDestroy: false, created: 0 };
    const request = jest.fn<JmapRequest>(async (_using, calls) => ({
      methodResponses: calls.map(([method, args, id]): JmapMethodCallLike => {
        const result: Record<string, unknown> = {};
        if (args.create) {
          if (state.full) {
            result.notCreated = { draft1: { type: "overQuota", description: "You have exceeded your account quota." } };
          } else {
            state.created += 1;
            const created = `new-${state.created}`;
            stored.add(created);
            result.created = { draft1: { id: created } };
          }
        }
        if (Array.isArray(args.destroy)) {
          if (state.dropDestroy) throw new TypeError("Network request failed");
          const destroy = args.destroy.map(String);
          result.destroyed = destroy.filter((entry) => stored.delete(entry));
          result.notDestroyed = Object.fromEntries(
            destroy.filter((entry) => !(result.destroyed as string[]).includes(entry)).map((entry) => [entry, { type: "notFound" }]),
          );
        }
        return [method, result, id];
      }),
    }));
    const onCleanupError = jest.fn();
    const context = { accountId: "acc", policy: null, request, staleDrafts: new Map<string, string[]>(), onCleanupError };
    return { stored, state, request, onCleanupError, save: (previousDraftId?: string) => saveJmapDraft(draft(previousDraftId), context) };
  }

  it("replaces the older copy once the new one is stored", async () => {
    const { save, stored, request, onCleanupError } = mailServer(["old", "other"]);
    await expect(save("old")).resolves.toBe("new-1");
    expect([...stored]).toEqual(["other", "new-1"]);
    expect(request.mock.calls[1]?.[1]).toEqual([["Email/set", { accountId: "acc", destroy: ["old"] }, "c1"]]);
    expect(onCleanupError).not.toHaveBeenCalled();
  });

  it("keeps the last saved draft when a full mailbox refuses the new one", async () => {
    const { save, stored, state } = mailServer(["old"]);
    state.full = true;
    await expect(save("old")).rejects.toThrow("quota");
    expect([...stored]).toEqual(["old"]);
  });

  it("counts as saved when the older copy could not be removed, and removes it with the next save", async () => {
    const { save, stored, state, onCleanupError } = mailServer(["old"]);
    state.dropDestroy = true;
    await expect(save("old")).resolves.toBe("new-1");
    await expect(save("new-1")).resolves.toBe("new-2");
    expect([...stored]).toEqual(["old", "new-1", "new-2"]);
    expect(onCleanupError).toHaveBeenCalledTimes(2);
    state.dropDestroy = false;
    await expect(save("new-2")).resolves.toBe("new-3");
    expect([...stored]).toEqual(["new-3"]);
  });

  it("never removes a copy another message left behind", async () => {
    const { save, stored, state } = mailServer(["mine", "theirs"]);
    state.dropDestroy = true;
    await save("mine");
    state.dropDestroy = false;
    await save("theirs");
    expect([...stored]).toEqual(["mine", "new-1", "new-2"]);
  });

  it("does not ask again for an older copy that is already gone", async () => {
    const { save, request, onCleanupError } = mailServer([]);
    await save("gone");
    await save("new-1");
    expect(request.mock.calls[3]?.[1]).toEqual([["Email/set", { accountId: "acc", destroy: ["new-1"] }, "c1"]]);
    expect(onCleanupError).not.toHaveBeenCalled();
  });
});

describe("refusedRecipientsNotice", () => {
  it("names the addresses and never suggests sending to everyone again", () => {
    expect(refusedRecipientsNotice(["a@example.com"])).toBe("a@example.com won't get this message because the mail server refused it. To try again, send it to that address separately.");
    expect(refusedRecipientsNotice(["a@example.com", "b@example.com", "c@example.com"])).toBe("a@example.com, b@example.com and c@example.com won't get this message because the mail server refused them. To try again, send it to those addresses separately.");
  });
});

describe("sendJmapMessage", () => {
  type Envelope = { methodResponses?: JmapMethodCallLike[] };
  const queued: JmapMethodCallLike = [
    "EmailSubmission/set",
    { created: { s1: { id: "sub-1" } } },
    "c2",
  ];
  const refused: JmapMethodCallLike = [
    "EmailSubmission/set",
    { notCreated: { s1: { type: "forbiddenToSend", description: "Quota" } } },
    "c2",
  ];
  const external = {
    ...base,
    sentMailboxId: "sent",
    sentCopyCiphertext: { blobId: "sealed-copy", size: 900 },
    previousDraftId: "draft-old",
  };

  function send(
    responses: Envelope[],
    message: OutgoingJmapMessage = external,
  ) {
    const request = jest.fn(
      async (_using: string[], _calls: JmapMethodCallLike[]) => {
        const next = responses.shift();
        if (!next) throw new Error("unexpected request");
        return next;
      },
    );
    const onCleanupError = jest.fn();
    const result = sendJmapMessage(message, {
      attempt: createMailSendAttempt(message.fromEmail),
      mailAccountId: "acc",
      submissionAccountId: "acc",
      policy: null,
      request,
      onCleanupError,
    });
    return { result, request, onCleanupError };
  }

  it("reports a queued message as sent when its Sent copy could not be stored, without naming the message that is gone by then", async () => {
    const { result, request, onCleanupError } = send([
      {
        methodResponses: [
          [
            "Email/set",
            {
              created: { draft1: { id: "plain-1", threadId: "t-1" } },
              notCreated: { sent1: { type: "tooLarge" } },
            },
            "c1",
          ],
          queued,
          ["Email/set", { destroyed: ["plain-1"] }, "c2"],
        ],
      },
      { methodResponses: [["Email/set", { destroyed: ["draft-old"] }, "c1"]] },
    ]);

    await expect(result).resolves.toEqual({
      emailId: "",
      threadId: "t-1",
      submissionId: "sub-1",
    });
    expect(onCleanupError).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining("tooLarge") }),
    );
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("destroys the draft it replaces only once the submission is queued, and keeps trying when that fails", async () => {
    jest.useFakeTimers();
    const onFinished = jest.fn();
    const failed: Envelope = {
      methodResponses: [["Email/set", { notDestroyed: { "draft-old": { type: "serverFail" } } }, "c1"]],
    };
    const { result, request, onCleanupError } = send([
      {
        methodResponses: [
          [
            "Email/set",
            {
              created: {
                draft1: { id: "plain-1" },
                sent1: { id: "copy-1", threadId: "t-2" },
              },
            },
            "c1",
          ],
          queued,
          ["Email/set", { destroyed: ["plain-1"] }, "c2"],
        ],
      },
      failed,
      failed,
      { methodResponses: [["Email/set", { destroyed: ["draft-old"] }, "c1"]] },
    ], { ...external, onFinished });

    await expect(result).resolves.toEqual({
      emailId: "copy-1",
      threadId: "t-2",
      submissionId: "sub-1",
    });
    const [[, sendCalls], [, cleanupCalls]] = request.mock.calls;
    expect(sendCalls[0]?.[1]).not.toHaveProperty("destroy");
    expect(cleanupCalls).toEqual([
      ["Email/set", { accountId: "acc", destroy: ["draft-old"] }, "c1"],
    ]);
    expect(onCleanupError).toHaveBeenCalledTimes(1);
    expect(onFinished).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(5_000);
    expect(onCleanupError).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(request.mock.calls.slice(1).map(([, calls]) => calls)).toEqual([cleanupCalls, cleanupCalls, cleanupCalls]);
    expect(onFinished).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
    jest.useRealTimers();
  });

  it("counts a draft that is already gone as removed, and stops trying once the session ended", async () => {
    jest.useFakeTimers();
    const accepted: Envelope = {
      methodResponses: [["Email/set", { created: { draft1: { id: "plain-1" }, sent1: { id: "copy-1" } } }, "c1"], queued],
    };
    const refusal = (type: string): Envelope => ({
      methodResponses: [["Email/set", { notDestroyed: { "draft-old": { type } } }, "c1"]],
    });
    const onFinished = jest.fn();
    const gone = send([accepted, refusal("notFound")], { ...external, onFinished });
    await gone.result;
    expect(gone.onCleanupError).not.toHaveBeenCalled();
    expect(onFinished).toHaveBeenCalledTimes(1);

    let current = true;
    const ended = send([accepted, refusal("serverFail")], { ...external, isCurrent: () => current });
    await ended.result;
    current = false;
    await jest.advanceTimersByTimeAsync(200_000);
    expect(ended.request).toHaveBeenCalledTimes(2);
    expect(jest.getTimerCount()).toBe(0);
    jest.useRealTimers();
  });

  it("keeps the previous draft and removes everything a refused send created", async () => {
    const onFinished = jest.fn();
    const { result, request } = send([
      {
        methodResponses: [
          [
            "Email/set",
            { created: { draft1: { id: "plain-1" }, sent1: { id: "copy-1" } } },
            "c1",
          ],
          refused,
        ],
      },
      {
        methodResponses: [
          ["Email/set", { destroyed: ["plain-1", "copy-1"] }, "c1"],
        ],
      },
    ], { ...external, onFinished });

    await expect(result).rejects.toThrow("Quota");
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1]?.[1]).toEqual([
      ["Email/set", { accountId: "acc", destroy: ["plain-1", "copy-1"] }, "c1"],
    ]);
    expect(onFinished).not.toHaveBeenCalled();
  });

  const mailboxUnknown = { delivered: "no", smtpReply: "550 5.1.1 Mailbox does not exist.", displayed: "unknown" };
  const rateLimited = { delivered: "no", smtpReply: "452 4.4.5 Rate limit exceeded, try again later.", displayed: "unknown" };
  const waiting = { delivered: "queued", smtpReply: "250 2.1.5 Queued", displayed: "unknown" };
  /** Stalwart 1.3.2's answer to the batch: a submission is created even when it was queued for nobody. */
  function created(undoStatus: string, deliveryStatus: Record<string, unknown> | null, external = true): Envelope {
    return {
      methodResponses: [
        ["Email/set", { created: external ? { draft1: { id: "plain-1" }, sent1: { id: "copy-1", threadId: "t-1" } } : { draft1: { id: "sealed-1", threadId: "t-1" } } }, "c1"],
        ["EmailSubmission/set", { created: { s1: { id: "sub-1", undoStatus } } }, "c2"],
        ["Email/set", external ? { destroyed: ["plain-1"] } : { updated: { "sealed-1": null } }, "c2"],
        deliveryStatus ? ["EmailSubmission/get", { list: [{ id: "sub-1", deliveryStatus }] }, "c4"] : ["error", { type: "serverFail" }, "c4"],
      ],
    };
  }
  const removed = (id: string): Envelope => ({ methodResponses: [["Email/set", { destroyed: [id] }, "c1"]] });

  it("asks who was refused in the same request that submits the message", async () => {
    const { result, request } = send([created("pending", { "to@example.com": waiting }), removed("draft-old")]);
    await result;
    expect(request.mock.calls[0]?.[1].at(-1)).toEqual([
      "EmailSubmission/get", { accountId: "acc", ids: ["#s1"], properties: ["id", "deliveryStatus"] }, "c4",
    ]);
  });

  it.each([
    ["the sealed Sent copy of outside mail", external, true, "copy-1"],
    ["internal mail already moved to Sent", { ...external, sentCopyCiphertext: null }, false, "sealed-1"],
  ])("fails a send that every recipient was refused for, and removes %s but not the draft", async (_name, message, isExternal, storedId) => {
    const { result, request, onCleanupError } = send([created("final", { "gone@example.com": mailboxUnknown, "typo@example.com": mailboxUnknown }, isExternal), removed(storedId)], message);
    await expect(result).rejects.toThrow("Not sent: the mail server refused gone@example.com and typo@example.com. Check the addresses and send again.");
    expect(request.mock.calls.slice(1).map(([, calls]) => calls)).toEqual([[["Email/set", { accountId: "acc", destroy: [storedId] }, "c1"]]]);
    expect(onCleanupError).not.toHaveBeenCalled();
  });

  it("says to wait when the server refused everyone only for now", async () => {
    const { result } = send([created("final", { "busy@example.com": rateLimited }), removed("copy-1")]);
    await expect(result).rejects.toThrow("Not sent: the mail server can't take mail for busy@example.com right now. Try again later.");
  });

  it("counts a message as sent when some recipients were refused, and names them", async () => {
    const { result, request } = send([created("pending", { "gone@example.com": mailboxUnknown, "to@example.com": waiting }), removed("draft-old")]);
    await expect(result).resolves.toEqual({ emailId: "copy-1", threadId: "t-1", submissionId: "sub-1", refusedRecipients: ["gone@example.com"] });
    expect(request.mock.calls[1]?.[1]).toEqual([["Email/set", { accountId: "acc", destroy: ["draft-old"] }, "c1"]]);
  });

  it.each([
    ["the delivery status could not be read", "final", null],
    ["it was delivered before the status was read", "final", { "to@example.com": { ...waiting, delivered: "yes" } }],
    ["its queued delivery failed at once, which brings a bounce", "pending", { "to@example.com": mailboxUnknown }],
    ["the status names nobody", "final", {}],
  ])("keeps a message sent when %s", async (_name, undoStatus, deliveryStatus) => {
    const { result } = send([created(undoStatus, deliveryStatus), removed("draft-old")]);
    await expect(result).resolves.toEqual({ emailId: "copy-1", threadId: "t-1", submissionId: "sub-1" });
  });

  it("sends again after a refusal under a new token, which a later lookup cannot mistake for the refused one", async () => {
    const attempt = createMailSendAttempt(external.fromEmail);
    const { submissionToken, messageId } = attempt;
    const answers = [created("final", { "gone@example.com": mailboxUnknown }), removed("copy-1"), created("pending", { "to@example.com": waiting }), removed("draft-old")];
    const context = { attempt, mailAccountId: "acc", submissionAccountId: "acc", policy: null, request: jest.fn(async () => answers.shift() ?? {}), onCleanupError: jest.fn() };
    await expect(sendJmapMessage(external, context)).rejects.toThrow("Not sent");
    expect(attempt).toMatchObject({ mayHaveSubmitted: false, acknowledged: null });
    expect(attempt.submissionToken).not.toBe(submissionToken);
    expect(attempt.messageId).not.toBe(messageId);
    await expect(sendJmapMessage({ ...external, to: ["to@example.com"] }, context)).resolves.toMatchObject({ submissionId: "sub-1" });
  });

  it("removes the encrypted message of a refused internal send", async () => {
    const { result, request } = send(
      [
        {
          methodResponses: [
            ["Email/set", { created: { draft1: { id: "sealed-1" } } }, "c1"],
            refused,
          ],
        },
        { methodResponses: [["Email/set", { destroyed: ["sealed-1"] }, "c1"]] },
      ],
      {
        ...base,
        textBody: "",
        to: ["bob@solace.onl"],
        pgpMimeCiphertext: { blobId: "blob-abc", size: 4096 },
        sentCopyCiphertext: null,
      },
    );

    await expect(result).rejects.toThrow("Quota");
    expect(request.mock.calls[1]?.[1]).toEqual([
      ["Email/set", { accountId: "acc", destroy: ["sealed-1"] }, "c1"],
    ]);
  });

  it("fails when the server returns no submission without saying why", async () => {
    const { result } = send(
      [
        {
          methodResponses: [
            ["Email/set", {}, "c1"],
            ["EmailSubmission/set", { created: {} }, "c2"],
          ],
        },
      ],
      base,
    );

    await expect(result).rejects.toThrow("couldn't confirm whether");
  });
});

describe("compose submission receipts", () => {
  const armor =
    "-----BEGIN PGP MESSAGE-----\n\nYWJj\n-----END PGP MESSAGE-----";
  const message: OutgoingJmapMessage = {
    ...base,
    to: ["bob@solace.onl"],
    textBody: "",
    pgpMimeMessage: armor,
    contentFingerprint: "a".repeat(64),
    sentMailboxId: "sent",
    previousDraftId: "source-draft",
  };

  function setup(
    options: {
      loseResponse?: boolean;
      accepted?: boolean;
      headerIndexed?: boolean;
      recentTotal?: number;
    } = {},
  ) {
    const attempt = createMailSendAttempt(message.fromEmail);
    let imported = false;
    let imports = 0;
    const request = jest.fn(
      async (_using: string[], calls: JmapMethodCallLike[]) => {
        const method = calls[0]?.[0];
        if (method === "Email/import") {
          imported = true;
          imports += 1;
          if (options.loseResponse)
            throw new Error("response lost after queue acceptance");
          return {
            methodResponses: [
              [
                "Email/import",
                {
                  created: { draft1: { id: "imported", threadId: "thread" } },
                },
                "c1",
              ],
              [
                "EmailSubmission/set",
                { created: { s1: { id: "submission" } } },
                "c2",
              ],
            ] as JmapMethodCallLike[],
          };
        }
        if (method === "Email/query" && calls[0]?.[1].position != null)
          return {
            methodResponses: [
              [
                method,
                {
                  ids:
                    imported && options.accepted !== false ? ["imported"] : [],
                  total: imported && options.accepted !== false ? options.recentTotal ?? 1 : 0,
                  position: calls[0]?.[1].position,
                },
                "confirmRecentEmails",
              ],
            ] as JmapMethodCallLike[],
          };
        if (method === "Email/query")
          return {
            methodResponses: [
              [
                method,
                {
                  ids:
                    imported &&
                    options.accepted !== false &&
                    options.headerIndexed !== false
                      ? ["imported"]
                      : [],
                  total:
                    imported &&
                    options.accepted !== false &&
                    options.headerIndexed !== false
                      ? 1
                      : 0,
                  position: 0,
                },
                "confirmEmails",
              ],
            ] as JmapMethodCallLike[],
          };
        if (method === "Email/get")
          return {
            methodResponses: [
              [
                method,
                {
                  list: [
                    {
                      id: "imported",
                      threadId: "thread",
                      messageId: [attempt.messageId],
                    },
                  ],
                },
                "confirmHeaders",
              ],
            ] as JmapMethodCallLike[],
          };
        if (method === "EmailSubmission/query")
          return {
            methodResponses: [
              [method, { ids: options.accepted === false ? [] : ["submission"], total: options.accepted === false ? 0 : 1, position: 0 }, "confirmSubmissions"],
            ] as JmapMethodCallLike[],
          };
        if (method === "EmailSubmission/get")
          return {
            methodResponses: [
              [
                method,
                {
                  list: [
                    {
                      id: "submission",
                      emailId: "imported",
                      undoStatus: "final",
                      envelope: { mailFrom: { parameters: { ENVID: attempt.submissionToken } } },
                    },
                  ],
                },
                "confirmReceipt",
              ],
            ] as JmapMethodCallLike[],
          };
        if (method === "Email/set")
          return {
            methodResponses: [
              [method, { destroyed: calls[0]?.[1].destroy }, "c1"],
            ] as JmapMethodCallLike[],
          };
        throw new Error("unexpected request");
      },
    );
    const uploadMessage = jest.fn(async (wire: string) => ({
      blobId: "wire-blob",
      size: new TextEncoder().encode(wire).byteLength,
    }));
    const context = {
      mailAccountId: "account",
      submissionAccountId: "account",
      policy: null,
      request,
      uploadMessage,
      attempt,
      onCleanupError: jest.fn(),
    };
    return { context, request, uploadMessage, imports: () => imports };
  }

  it("reconciles lost acceptance from headers and submission metadata without resubmitting", async () => {
    const { context, request, uploadMessage, imports } = setup({
      loseResponse: true,
    });
    await expect(sendJmapMessage(message, context)).rejects.toThrow(
      "couldn't confirm whether",
    );
    expect(
      request.mock.calls.some(([, calls]) => calls[0]?.[0] === "Email/set"),
    ).toBe(false);
    await expect(sendJmapMessage(message, context)).resolves.toEqual({
      emailId: "imported",
      threadId: "thread",
      submissionId: "submission",
    });
    expect(imports()).toBe(1);
    expect(uploadMessage).toHaveBeenCalledTimes(1);
    expect(uploadMessage.mock.calls[0]?.[0]).toContain(
      `Message-ID: <${context.attempt.messageId}>`,
    );
    const calls = request.mock.calls.flatMap(([, calls]) => calls);
    expect(
      calls.find(([method]) => method === "Email/query")?.[1],
    ).toMatchObject({
      filter: { header: ["Message-ID", context.attempt.messageId] },
    });
    expect(
      calls.find(([, , id]) => id === "confirmReceipt")?.[1],
    ).toMatchObject({ properties: ["id", "emailId", "threadId", "undoStatus", "envelope", "deliveryStatus"] });
    expect(calls.filter(([method]) => method === "Email/set")).toEqual([
      ["Email/set", { accountId: "account", destroy: ["source-draft"] }, "c1"],
    ]);
  });

  it("confirms through bounded header metadata when server Message-ID indexing is unavailable", async () => {
    const { context, request, imports, uploadMessage } = setup({
      loseResponse: true,
      headerIndexed: false,
    });
    await expect(sendJmapMessage(message, context)).rejects.toThrow(
      "couldn't confirm whether",
    );
    await expect(sendJmapMessage(message, context)).resolves.toMatchObject({
      emailId: "imported",
      submissionId: "submission",
    });
    expect(
      request.mock.calls.some(
        ([, calls]) => calls[0]?.[2] === "confirmRecentEmails",
      ),
    ).toBe(true);
    expect(imports()).toBe(1);
    expect(uploadMessage).toHaveBeenCalledTimes(1);
  });

  it("confirms exact recent metadata even when the mailbox is larger than the scan cap", async () => {
    const { context, request, imports } = setup({ loseResponse: true, headerIndexed: false, recentTotal: 5_000 });
    const unconfirmed = await sendJmapMessage(message, context).catch((error: unknown) => error);
    expect(isUnconfirmedMailSend(unconfirmed)).toBe(true);
    expect(isUnconfirmedMailSend(new Error("Quota"))).toBe(false);
    await expect(sendJmapMessage(message, context)).resolves.toMatchObject({ submissionId: "submission" });
    expect(imports()).toBe(1);
    expect(request.mock.calls.filter(([, calls]) => calls[0]?.[2] === "confirmRecentEmails")).toHaveLength(1);
  });

  it.each([
    { to: ["changed@solace.onl"] },
    { cc: ["changed@solace.onl"] },
    { bcc: ["changed@solace.onl"] },
    { subject: "Edited subject" },
    { fromEmail: "other@solace.onl" },
    { fromName: "Other name" },
    { identityId: "other-identity" },
    { inReplyTo: ["other@solace.onl"] },
    { references: ["other@solace.onl"] },
    { contentFingerprint: "b".repeat(64) },
    { hold: { until: "2099-01-01T14:00:00.000Z" } },
  ])(
    "preserves edited content when an earlier version was accepted: %p",
    async (edit) => {
      const { context, request, uploadMessage, imports } = setup({
        loseResponse: true,
      });
      await expect(sendJmapMessage(message, context)).rejects.toThrow(
        "couldn't confirm whether",
      );
      const refused = await sendJmapMessage({ ...message, ...edit }, context).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(EarlierVersionSentError);
      expect(isUnconfirmedMailSend(refused)).toBe(false);
      expect(imports()).toBe(1);
      expect(uploadMessage).toHaveBeenCalledTimes(1);
      expect(
        request.mock.calls.some(([, calls]) => calls[0]?.[0] === "Email/set"),
      ).toBe(false);

      // Told that the first one is out, sending the edited one is a message of its own.
      const { attempt } = context;
      const [firstId, firstToken] = [uploadMessage.mock.calls[0]?.[0], attempt.submissionToken];
      expect(firstId).not.toContain(attempt.messageId);
      const next = setup();
      Object.assign(next.context.attempt, attempt);
      await expect(sendJmapMessage({ ...message, ...edit, hold: undefined }, next.context)).resolves.toMatchObject({ emailId: expect.any(String) });
      expect(next.imports()).toBe(1);
      expect(next.context.attempt.submissionToken).toBe(firstToken);
    },
  );

  it("never retries or destroys a source draft while the prior outcome is unknown", async () => {
    const { context, request, uploadMessage, imports } = setup({
      loseResponse: true,
      accepted: false,
    });
    await expect(sendJmapMessage(message, context)).rejects.toThrow(
      "couldn't confirm whether",
    );
    await expect(sendJmapMessage(message, context)).rejects.toThrow(
      "couldn't confirm whether",
    );
    expect(imports()).toBe(1);
    expect(uploadMessage).toHaveBeenCalledTimes(1);
    expect(
      request.mock.calls.some(([, calls]) => calls[0]?.[0] === "Email/set"),
    ).toBe(false);
  });

  it("lets the device record a submission before it leaves, and sends nothing when that fails", async () => {
    const { context, imports } = setup();
    const onSubmitting = jest.fn(async () => {
      expect(context.attempt.mayHaveSubmitted).toBe(true);
      expect(imports()).toBe(0);
    });
    await sendJmapMessage({ ...message, onSubmitting }, context);
    expect(onSubmitting).toHaveBeenCalledTimes(1);

    const refused = setup();
    const failing = { ...message, onSubmitting: async () => { throw new Error("disk full"); } };
    await expect(sendJmapMessage(failing, refused.context)).rejects.toThrow("disk full");
    expect(refused.imports()).toBe(0);
    expect(refused.context.attempt.mayHaveSubmitted).toBe(false);
  });

  it.each([true, false])("finds out in a later launch whether a recorded submission was accepted (%s), without sending it", async (accepted) => {
    clearMailSendAttempts();
    const scope = createMailSendSessionId();
    const h = setup({ loseResponse: true, accepted });
    const attempt = getMailSendAttemptStore("account").get(scope, message.fromEmail);
    Object.assign(h.context.attempt, { messageId: attempt.messageId, submissionToken: attempt.submissionToken });
    expect(readMailSendRecord(scope)).toBeNull();
    await expect(sendJmapMessage(message, { ...h.context, attempt })).rejects.toThrow("couldn't confirm whether");
    const record = mailSendRecordSchema.parse(JSON.parse(JSON.stringify(readMailSendRecord(scope))));

    clearMailSendAttempts();
    const store = getMailSendAttemptStore("account");
    store.restore(scope, record);
    expect(hasUnansweredMailSend(scope)).toBe(true);
    const restored = { ...h.context, attempt: store.get(scope, "") };
    const onFinished = jest.fn();
    h.request.mockClear();
    const outcome = await confirmJmapSend({ previousDraftId: "source-draft", onFinished }, restored);
    expect(outcome).toEqual(accepted ? { emailId: "imported", threadId: "thread", submissionId: "submission" } : null);
    expect(h.imports()).toBe(1);
    const destroyed = h.request.mock.calls.flatMap(([, calls]) => calls).filter(([method]) => method === "Email/set");
    expect(destroyed).toHaveLength(accepted ? 1 : 0);
    expect(onFinished).toHaveBeenCalledTimes(accepted ? 1 : 0);
    expect(hasUnansweredMailSend(scope)).toBe(!accepted);
    await expect(confirmJmapSend({}, { ...restored, mailAccountId: "other" })).rejects.toThrow("another mailbox");
  });

  it("keeps the draft of a message that was edited after it went out, and lets the edited one be sent", async () => {
    const { context, request } = setup({ loseResponse: true });
    await expect(sendJmapMessage(message, context)).rejects.toThrow("couldn't confirm whether");
    const { submissionToken } = context.attempt;
    const onFinished = jest.fn();
    await expect(confirmJmapSend({ previousDraftId: "source-draft", edited: true, onFinished }, context)).resolves.toMatchObject({ submissionId: "submission" });
    expect(request.mock.calls.some(([, calls]) => calls[0]?.[0] === "Email/set")).toBe(false);
    expect(onFinished).not.toHaveBeenCalled();
    expect(context.attempt).toMatchObject({ mayHaveSubmitted: false, acknowledged: null });
    expect(context.attempt.submissionToken).not.toBe(submissionToken);
  });

  it("coalesces simultaneous sends from one session", async () => {
    const { context, uploadMessage, imports } = setup();
    const [first, second] = await Promise.all([
      sendJmapMessage(message, context),
      sendJmapMessage(message, context),
    ]);
    expect(first).toEqual(second);
    expect(imports()).toBe(1);
    expect(uploadMessage).toHaveBeenCalledTimes(1);
  });

  it("validates raw bytes and metadata budgets before uploading", async () => {
    const { context, uploadMessage } = setup();
    const policy = (
      await import("../mail-server-policy")
    ).resolveMailServerPolicy({ emailSettings: { maxMessageSize: 100 } });
    await expect(
      sendJmapMessage(message, { ...context, policy }),
    ).rejects.toThrow("server limit");
    const metadataPolicy = {
      ...policy,
      limits: { ...policy.limits, maxMessageSizeBytes: 1_000_000 },
      maxRequestSizeBytes: 100,
    };
    await expect(
      sendJmapMessage(message, { ...context, policy: metadataPolicy }),
    ).rejects.toThrow("server limit");
    expect(uploadMessage).not.toHaveBeenCalled();
  });

  it("rejects plaintext beside imported ciphertext before uploading", async () => {
    const { context, uploadMessage, request } = setup();
    await expect(
      sendJmapMessage({ ...message, textBody: "must not disappear" }, context),
    ).rejects.toThrow("silently discard");
    expect(uploadMessage).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });
});

describe("account send intent lifetime", () => {
  it("keeps the same attempt across client/store lookups and separates mailboxes", () => {
    clearMailSendAttempts();
    const scope = createMailSendSessionId();
    const first = getMailSendAttemptStore("account-one").get(scope, base.fromEmail);
    expect(getMailSendAttemptStore("account-one").get(scope, base.fromEmail)).toBe(first);
    expect(getMailSendAttemptStore("account-two").get(scope, base.fromEmail)).not.toBe(first);
    first.acknowledged = { emailId: "email", threadId: null, submissionId: "submission" };
    completeMailSendAttempt("account-one", scope);
    expect(() => getMailSendAttemptStore("account-one").get(scope, base.fromEmail)).toThrow("finished");
    clearMailSendAttempts();
    expect(getMailSendAttemptStore("account-one").get(scope, base.fromEmail).messageId).not.toBe(first.messageId);
  });

  it("tombstones discarded scopes before a new command can start", async () => {
    clearMailSendAttempts();
    const scope = createMailSendSessionId();
    discardMailSendAttempt(scope);
    expect(() => getMailSendAttemptStore("discarded-account").get(scope, base.fromEmail)).toThrow("finished");
    const activeScope = createMailSendSessionId();
    const attempt = getMailSendAttemptStore("discarded-account").get(activeScope, base.fromEmail);
    discardMailSendAttempt(activeScope);
    const request = jest.fn<JmapRequest>();
    await expect(sendJmapMessage(base, { attempt, request, mailAccountId: "discarded-account", submissionAccountId: "discarded-account", policy: null, onCleanupError: () => {} })).rejects.toThrow("closed");
    expect(request).not.toHaveBeenCalled();
  });

  it("counts a submission as unanswered until it is acknowledged, whether or not its editor closed", () => {
    clearMailSendAttempts();
    const scope = createMailSendSessionId();
    const attempt = getMailSendAttemptStore("mail-account").get(scope, base.fromEmail);
    expect(hasUnansweredMailSend(scope)).toBe(false);
    attempt.mayHaveSubmitted = true;
    discardMailSendAttempt(scope);
    expect(hasUnansweredMailSend(scope)).toBe(true);
    attempt.acknowledged = { emailId: "email", threadId: null, submissionId: "submission" };
    expect(hasUnansweredMailSend(scope)).toBe(false);
  });

  it("keeps a pending attempt on same-owner refresh and cancels it when the owner changes", () => {
    clearMailSendAttempts();
    bindMailSendOwner("opaque-owner-one");
    const scope = createMailSendSessionId();
    const previous = getMailSendAttemptStore("mail-account").get(scope, base.fromEmail);
    bindMailSendOwner("opaque-owner-one");
    expect(getMailSendAttemptStore("mail-account").get(scope, base.fromEmail)).toBe(previous);
    bindMailSendOwner("opaque-owner-two");
    expect(previous.cancelled).toBe(true);
    expect(getMailSendAttemptStore("mail-account").get(scope, base.fromEmail)).not.toBe(previous);
  });

  it("drops an action cleared on sign-out before its queued callback can send", async () => {
    clearMailSendAttempts();
    const send = jest.fn(async () => {});
    const pending = runMailSendAction("action-owner", "opaque-action", send);
    clearMailSendAttempts();
    await expect(pending).rejects.toThrow("closed before sending");
    expect(send).not.toHaveBeenCalled();
  });

  it("blocks retirement immediately, revokes StrictMode replay and closes actual unmount", async () => {
    clearMailSendAttempts();
    const scope = createMailSendSessionId();
    const lifetime = createMailSendScopeLifetime();
    const firstCleanup = lifetime.activate(() => scope);
    firstCleanup();
    expect(isMailSendScopeOpen(scope)).toBe(false);
    const actualCleanup = lifetime.activate(() => scope);
    expect(isMailSendScopeOpen(scope)).toBe(true);
    await Promise.resolve();
    expect(isMailSendScopeOpen(scope)).toBe(true);
    actualCleanup();
    expect(isMailSendScopeOpen(scope)).toBe(false);
    await Promise.resolve();
    expect(() => getMailSendAttemptStore("strict-lifetime").get(scope, base.fromEmail)).toThrow("finished");
  });

  it("keeps a handed-off send open after its editor unmounts, until it finishes or an editor takes it up again", async () => {
    clearMailSendAttempts();
    const scope = createMailSendSessionId();
    const close = createMailSendScopeLifetime().activate(() => scope, () => "draft");
    continueMailSendInBackground(scope);
    close();
    await Promise.resolve();
    expect(isMailSendScopeOpen(scope)).toBe(true);
    expect(getCurrentMailComposeDraftId()).toBeNull();

    const closeReopened = createMailSendScopeLifetime().activate(() => scope);
    closeReopened();
    await Promise.resolve();
    expect(isMailSendScopeOpen(scope)).toBe(false);

    const finished = createMailSendSessionId();
    continueMailSendInBackground(finished);
    discardMailSendAttempt(finished);
    expect(isMailSendScopeOpen(finished)).toBe(false);
  });

  it("retires an old scope when a new identity replaces it", async () => {
    clearMailSendAttempts();
    const previous = createMailSendSessionId();
    const next = createMailSendSessionId();
    const lifetime = createMailSendScopeLifetime();
    lifetime.activate(() => previous)();
    lifetime.activate(() => next);
    await Promise.resolve();
    expect(isMailSendScopeOpen(previous)).toBe(false);
    expect(isMailSendScopeOpen(next)).toBe(true);
  });

  it("keeps one current draft reader without quick reply or older cleanup replacing it", () => {
    clearMailSendAttempts();
    let draftId = "first-draft";
    const first = createMailSendScopeLifetime();
    const firstClose = first.activate(() => "compose:first", () => draftId);
    expect(getCurrentMailComposeDraftId()).toBe("first-draft");
    createMailSendScopeLifetime().activate(() => "quick:reply");
    expect(getCurrentMailComposeDraftId()).toBe("first-draft");
    draftId = "saved-draft";
    expect(getCurrentMailComposeDraftId()).toBe("saved-draft");
    const secondClose = createMailSendScopeLifetime().activate(() => "compose:second", () => "replacement");
    firstClose();
    expect(getCurrentMailComposeDraftId()).toBe("replacement");
    secondClose();
    expect(getCurrentMailComposeDraftId()).toBeNull();
    first.activate(() => "compose:third", () => "third");
    clearMailSendAttempts();
    expect(getCurrentMailComposeDraftId()).toBeNull();
  });

  it("coalesces action double clicks, retains failures and allows run after undo", async () => {
    clearMailSendAttempts();
    const scopes: string[] = [];
    let finish: (() => void) | undefined;
    const send = jest.fn(async (scope: string) => {
      scopes.push(scope);
      await new Promise<void>((resolve) => { finish = resolve; });
    });
    const first = runMailSendAction("action-account", "simplelogin:opaque-message", send);
    const concurrent = runMailSendAction("action-account", "simplelogin:opaque-message", send);
    await Promise.resolve();
    finish?.();
    await Promise.all([first, concurrent]);
    expect(send).toHaveBeenCalledTimes(1);
    await runMailSendAction("action-account", "simplelogin:opaque-message", async (scope) => { scopes.push(scope); });
    expect(scopes[1]).not.toBe(scopes[0]);
    const failedScopes: string[] = [];
    await expect(runMailSendAction("action-account", "pending", async (scope) => { failedScopes.push(scope); throw new Error("unknown"); })).rejects.toThrow("unknown");
    await runMailSendAction("action-account", "pending", async (scope) => { failedScopes.push(scope); });
    expect(failedScopes[1]).toBe(failedScopes[0]);
  });

  it("never tells someone to keep a draft of an action that has none", async () => {
    clearMailSendAttempts();
    const unanswered = runMailSendAction("action-account", "unsubscribe:opaque-message", async () => { throw new Error(UNKNOWN_SUBMISSION); });
    await expect(unanswered).rejects.toThrow(new Error(UNKNOWN_SUBMISSION_WITHOUT_DRAFT));
    expect(UNKNOWN_SUBMISSION_WITHOUT_DRAFT).not.toMatch(/draft/i);
  });
});

describe("external single-batch nonce receipts", () => {
  const message: OutgoingJmapMessage = { ...base, sentMailboxId: "sent", sentCopyCiphertext: { blobId: "sealed-self", size: 50 }, previousDraftId: "source-draft" };
  function harness(options: { loseResponse?: boolean; accepted?: boolean; wrongNonce?: boolean; status?: number; refuse?: string; deliveryStatus?: Record<string, { delivered: string; smtpReply: string }>; cleanupFailure?: boolean; windowSize?: number; matchPosition?: number } = {}) {
    const attempt = createMailSendAttempt(message.fromEmail);
    let batches = 0;
    let submissions = 0;
    let status = options.status;
    let refuse = options.refuse;
    let lose = options.loseResponse;
    const request = jest.fn<JmapRequest>(async (_using, calls) => {
      const call = calls[0];
      if (!call) throw new Error("Missing call");
      const [method, params, id] = call;
      const reply = (result: Record<string, unknown>) => ({ methodResponses: [[method, result, id] as JmapMethodCallLike] });
      if (method === "Email/set" && params.create) {
        expect(calls.map(([name]) => name)).toEqual(["Email/set", "EmailSubmission/set", "EmailSubmission/get"]);
        const create = params.create as Record<string, Record<string, unknown>>;
        expect(create.sent1).toMatchObject({ mailboxIds: { sent: true }, keywords: { $seen: true } });
        const submission = calls[1]?.[1].create as { s1: { emailId: string; envelope: { mailFrom: { parameters: { ENVID: string } } } } };
        expect(submission.s1.emailId).toBe("#draft1");
        expect(submission.s1.envelope.mailFrom.parameters.ENVID).toBe(attempt.submissionToken);
        batches += 1;
        if (status) { const rejected = status; status = undefined; throw new JmapHttpStatusError(rejected, `Rejected ${rejected}`); }
        const created: JmapMethodCallLike = [method, { created: { draft1: { id: "original", threadId: "same-thread" }, sent1: { id: "stored", threadId: "same-thread" } } }, id];
        if (refuse) { const type = refuse; refuse = undefined; return { methodResponses: [created, ["error", { type }, "c2"]] }; }
        if (options.accepted !== false) submissions += 1;
        if (lose) { lose = false; throw new Error("Lost batch response"); }
        return { methodResponses: [created, ["EmailSubmission/set", { created: { s1: { id: "submission" } } }, "c2"]] };
      }
      if (method === "EmailSubmission/query") {
        expect(params.filter).toEqual({ after: new Date((attempt.requestedAt ?? 0) - 48 * 60 * 60_000).toISOString(), before: new Date((attempt.requestedAt ?? 0) + (7 * 24 + 48) * 60 * 60_000).toISOString() });
        expect(params).not.toHaveProperty("sort");
        const position = Number(params.position ?? 0);
        if (options.windowSize) {
          const length = Math.min(Number(params.limit), options.windowSize - position);
          const ids = Array.from({ length: Math.max(0, length) }, (_, index) => position + index === options.matchPosition ? "submission" : `noise-${position + index}`);
          return reply({ ids, total: options.windowSize, position });
        }
        return reply({ ids: options.accepted === false ? [] : ["submission"], total: options.accepted === false ? 0 : 1, position: 0 });
      }
      if (method === "EmailSubmission/get") return reply({ list: (params.ids as string[]).map((submissionId) => ({ id: submissionId, emailId: "original", threadId: "same-thread", undoStatus: "final", envelope: { mailFrom: { parameters: { ENVID: options.wrongNonce || submissionId !== "submission" ? "other-nonce" : attempt.submissionToken } } }, deliveryStatus: options.deliveryStatus })) });
      if (method === "Email/query") return reply({ ids: ["stored"], total: 1, position: 0 });
      if (method === "Email/get") return reply({ list: [{ id: "stored", threadId: "same-thread", messageId: [attempt.messageId] }] });
      if (method === "Email/set" && params.destroy) {
        if (options.cleanupFailure) throw new Error("Cleanup failed");
        return reply({ destroyed: params.destroy });
      }
      throw new Error("Unexpected call");
    });
    return { request, attempt, context: { mailAccountId: "external-account", submissionAccountId: "external-account", attempt, request, policy: null, onCleanupError: jest.fn() }, batches: () => batches, submissions: () => submissions };
  }

  it("checks a lost answer across an outage without ever repeating the submission", async () => {
    const h = harness({ loseResponse: true });
    const request = h.request.getMockImplementation();
    if (!request) throw new Error("Missing test transport");
    h.request.mockImplementationOnce(request).mockRejectedValueOnce(new TypeError("Network request failed"));
    const status = jest.fn();
    const recovery = createMailSendRecovery(() => true, status, (wake) => {
      queueMicrotask(wake);
      return () => undefined;
    });
    await expect(sendJmapMessage({ ...message, recovery }, h.context)).resolves.toMatchObject({ submissionId: "submission" });
    expect(status).toHaveBeenCalledWith("Checking send status…");
    expect(h.batches()).toBe(1);
    expect(h.request.mock.calls.map(([, calls]) => calls[0]?.[0]).slice(0, 3)).toEqual(["Email/set", "EmailSubmission/query", "EmailSubmission/query"]);
  });

  it("reports a refusal learned during automatic confirmation without resubmitting", async () => {
    const h = harness({ loseResponse: true, deliveryStatus: { "gone@example.com": { delivered: "no", smtpReply: "550 5.1.1 Mailbox does not exist." } } });
    const recovery = createMailSendRecovery(() => true, jest.fn(), () => jest.fn());
    await expect(sendJmapMessage({ ...message, recovery }, h.context)).rejects.toThrow("Not sent: the mail server refused gone@example.com.");
    expect(h.batches()).toBe(1);
    expect(h.attempt.mayHaveSubmitted).toBe(false);
  });

  it("submits external mail in one request and recovers its exact nonce after response loss", async () => {
    const h = harness({ loseResponse: true });
    await expect(sendJmapMessage(message, h.context)).rejects.toThrow("couldn't confirm whether");
    expect(JSON.stringify(h.request.mock.calls)).not.toContain('"destroy":["source-draft"]');
    await expect(sendJmapMessage(message, h.context)).resolves.toEqual({ emailId: "stored", threadId: "same-thread", submissionId: "submission" });
    expect(h.batches()).toBe(1);
    expect(h.submissions()).toBe(1);
  });

  it("learns from the lookup that an unanswered send was refused for everyone, and removes its Sent copy", async () => {
    const h = harness({ loseResponse: true, deliveryStatus: { "gone@example.com": { delivered: "no", smtpReply: "550 5.1.1 Mailbox does not exist." } } });
    await expect(sendJmapMessage(message, h.context)).rejects.toThrow("couldn't confirm whether");
    await expect(sendJmapMessage(message, h.context)).rejects.toThrow("Not sent: the mail server refused gone@example.com.");
    expect(h.request.mock.calls.at(-1)?.[1]).toEqual([["Email/set", { accountId: "external-account", destroy: ["stored"] }, "c1"]]);
    expect(h.attempt.mayHaveSubmitted).toBe(false);
    expect(h.batches()).toBe(1);
  });

  it("names who an unanswered send was refused for, and never sends it to the others again", async () => {
    const h = harness({ loseResponse: true, deliveryStatus: { "gone@example.com": { delivered: "no", smtpReply: "550 5.1.1 Mailbox does not exist." }, "to@example.com": { delivered: "yes", smtpReply: "250 2.1.5 OK" } } });
    await expect(sendJmapMessage(message, h.context)).rejects.toThrow("couldn't confirm whether");
    await expect(sendJmapMessage(message, h.context)).resolves.toMatchObject({ submissionId: "submission", refusedRecipients: ["gone@example.com"] });
    expect(h.batches()).toBe(1);
  });

  it("names who the earlier version was refused for when the message was edited since", async () => {
    const h = harness({ loseResponse: true, deliveryStatus: { "gone@example.com": { delivered: "no", smtpReply: "550 5.1.1 Mailbox does not exist." }, "to@example.com": { delivered: "yes", smtpReply: "250 2.1.5 OK" } } });
    await expect(sendJmapMessage(message, h.context)).rejects.toThrow("couldn't confirm whether");
    await expect(sendJmapMessage({ ...message, textBody: "New edits" }, h.context)).rejects.toMatchObject({ name: "EarlierVersionSentError", refusedRecipients: ["gone@example.com"] });
    expect(h.batches()).toBe(1);
  });

  it.each([{ accepted: false }, { wrongNonce: true }])("does not infer acceptance from a Sent copy or the same thread: %p", async (options) => {
    const h = harness({ loseResponse: true, ...options });
    await expect(sendJmapMessage(message, h.context)).rejects.toThrow("couldn't confirm whether");
    await expect(sendJmapMessage(message, h.context)).rejects.toThrow("it could then arrive twice");
    expect(h.batches()).toBe(1);
    expect(JSON.stringify(h.request.mock.calls)).not.toContain('"destroy":["source-draft"]');
  });

  it("paginates only the original time window and finds the exact nonce on a later page", async () => {
    const h = harness({ loseResponse: true, windowSize: 250, matchPosition: 150 });
    await expect(sendJmapMessage(message, h.context)).rejects.toThrow("couldn't confirm whether");
    const originalTime = h.attempt.requestedAt;
    const now = jest.spyOn(Date, "now").mockReturnValue((originalTime ?? 0) + 86_400_000);
    try {
      await expect(sendJmapMessage(message, h.context)).resolves.toMatchObject({ submissionId: "submission" });
      expect(h.attempt.requestedAt).toBe(originalTime);
      expect(h.request.mock.calls.filter(([, calls]) => calls[0]?.[0] === "EmailSubmission/query")).toHaveLength(2);
      expect(h.batches()).toBe(1);
    } finally { now.mockRestore(); }
  });

  it("respects configured query and get limits during receipt confirmation", async () => {
    const h = harness({ loseResponse: true, windowSize: 6, matchPosition: 3 });
    const policy = (await import("../mail-server-policy")).resolveMailServerPolicy({ jmapSettings: { getMaxResults: 2, queryMaxResults: 5 } });
    const context = { ...h.context, policy };
    await expect(sendJmapMessage(message, context)).rejects.toThrow("couldn't confirm whether");
    await expect(sendJmapMessage(message, context)).resolves.toMatchObject({ submissionId: "submission" });
    for (const [, calls] of h.request.mock.calls) for (const [method, params] of calls) {
      if (method.endsWith("/query")) expect(params.limit).toBeLessThanOrEqual(2);
      if (method.endsWith("/get")) expect((params.ids as string[]).length).toBeLessThanOrEqual(2);
    }
    expect(h.batches()).toBe(1);
  });

  it.each([-36, 36])("allows a device clock skew of %s hours without weakening nonce matching", async (hours) => {
    const h = harness({ loseResponse: true });
    await expect(sendJmapMessage(message, h.context)).rejects.toThrow("couldn't confirm whether");
    const serverTime = (h.attempt.requestedAt ?? 0) + hours * 60 * 60_000;
    await expect(sendJmapMessage(message, h.context)).resolves.toMatchObject({ submissionId: "submission" });
    const query = h.request.mock.calls.find(([, calls]) => calls[0]?.[0] === "EmailSubmission/query")?.[1][0]?.[1].filter as { after: string; before: string };
    expect(Date.parse(query.after)).toBeLessThan(serverTime);
    expect(Date.parse(query.before)).toBeGreaterThan(serverTime);
    expect(h.batches()).toBe(1);
  });

  it.each([null, "different-draft"])("cleans the accepted draft after its editor retires while current draft is %s", async (currentId) => {
    const h = harness();
    await expect(sendJmapMessage({ ...message, isUiCurrent: () => false, getCurrentDraftId: () => currentId }, h.context)).resolves.toMatchObject({ submissionId: "submission" });
    expect(h.request.mock.calls.some(([, calls]) => JSON.stringify(calls[0]?.[1].destroy) === '["source-draft"]')).toBe(true);
  });

  it("cleans its own settled draft on ordinary same-editor success", async () => {
    const h = harness();
    await expect(sendJmapMessage({ ...message, isUiCurrent: () => true, getCurrentDraftId: () => "source-draft" }, h.context)).resolves.toMatchObject({ submissionId: "submission" });
    expect(h.request.mock.calls.some(([, calls]) => JSON.stringify(calls[0]?.[1].destroy) === '["source-draft"]')).toBe(true);
  });

  it("preserves the settled draft if a replacement editor is currently using that same ID", async () => {
    const h = harness();
    await expect(sendJmapMessage({ ...message, isUiCurrent: () => false, getCurrentDraftId: () => "source-draft" }, h.context)).resolves.toMatchObject({ submissionId: "submission" });
    expect(h.request).toHaveBeenCalledTimes(1);
  });

  it("keeps an over-cap nonce search unknown without retrying the submission", async () => {
    const h = harness({ loseResponse: true, windowSize: 2_000, matchPosition: 1_500 });
    await expect(sendJmapMessage(message, h.context)).rejects.toThrow("couldn't confirm whether");
    await expect(sendJmapMessage(message, h.context)).rejects.toThrow("couldn't confirm whether");
    expect(h.request.mock.calls.filter(([, calls]) => calls[0]?.[0] === "EmailSubmission/query")).toHaveLength(10);
    expect(h.batches()).toBe(1);
  });

  it.each([400, 401, 403, 413, 429])("resets a definitive HTTP%s refusal without any mailbox scan", async (status) => {
    const h = harness({ status });
    await expect(sendJmapMessage(message, h.context)).rejects.toThrow(`Rejected ${status}`);
    expect(h.attempt.mayHaveSubmitted).toBe(false);
    expect(h.request).toHaveBeenCalledTimes(1);
    await expect(sendJmapMessage(message, h.context)).resolves.toMatchObject({ submissionId: "submission" });
    expect(h.request.mock.calls.some(([, calls]) => calls[0]?.[0].endsWith("/query"))).toBe(false);
    expect(h.submissions()).toBe(1);
  });

  it.each(["invalidResultReference", "accountNotSupportedByMethod", "accountReadOnly", "requestTooLarge"])("allows explicit retry after definitive c2 %s", async (refuse) => {
    const h = harness({ refuse });
    await expect(sendJmapMessage(message, h.context)).rejects.toThrow(refuse);
    expect(h.attempt.mayHaveSubmitted).toBe(false);
    await expect(sendJmapMessage(message, h.context)).resolves.toMatchObject({ submissionId: "submission" });
    expect(h.submissions()).toBe(1);
  });

  it("keeps current edits and draft when the earlier accepted version already has its encrypted Sent copy", async () => {
    const h = harness({ loseResponse: true });
    await expect(sendJmapMessage(message, h.context)).rejects.toThrow("couldn't confirm whether");
    await expect(sendJmapMessage({ ...message, textBody: "New edits", previousDraftId: "current-draft", isUiCurrent: () => false, getCurrentDraftId: () => "other-draft" }, h.context)).rejects.toThrow("An earlier version");
    expect(h.submissions()).toBe(1);
    expect(JSON.stringify(h.request.mock.calls)).not.toContain('"destroy":["current-draft"]');
    expect(h.request.mock.calls.some(([, calls]) => calls[0]?.[1].update)).toBe(false);
  });

  it("keeps known acceptance successful when encrypted source-draft cleanup fails", async () => {
    jest.useFakeTimers();
    const h = harness({ cleanupFailure: true });
    await expect(sendJmapMessage(message, h.context)).resolves.toMatchObject({ submissionId: "submission" });
    await expect(sendJmapMessage(message, h.context)).resolves.toMatchObject({ submissionId: "submission" });
    expect(h.submissions()).toBe(1);
    expect(h.context.onCleanupError).toHaveBeenCalled();
    jest.useRealTimers();
  });

  it("finishes an authorized in-flight command after discard while preserving a replacement draft", async () => {
    clearMailSendAttempts();
    const scope = createMailSendSessionId();
    const attempt = getMailSendAttemptStore("discard-in-flight").get(scope, message.fromEmail);
    let release: (() => void) | undefined;
    let markStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const request = jest.fn<JmapRequest>(async () => {
      markStarted?.();
      await new Promise<void>((resolve) => { release = resolve; });
      return { methodResponses: [["Email/set", { created: { draft1: { id: "original" }, sent1: { id: "stored" } } }, "c1"], ["EmailSubmission/set", { created: { s1: { id: "accepted" } } }, "c2"]] };
    });
    const sending = withMailSendCommand(attempt, () => sendJmapMessage({ ...message, isUiCurrent: () => isMailSendScopeOpen(scope), getCurrentDraftId: () => "source-draft" }, { attempt, request, mailAccountId: "discard-in-flight", submissionAccountId: "discard-in-flight", policy: null, onCleanupError: () => {} }));
    await started;
    discardMailSendAttempt(scope);
    expect(attempt.cancelled).toBe(false);
    expect(() => getMailSendAttemptStore("discard-in-flight").get(scope, message.fromEmail)).toThrow("finished");
    release?.();
    await expect(sending).resolves.toMatchObject({ emailId: "stored", submissionId: "accepted" });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each(["", "abc", "A".repeat(64)])("rejects a malformed present fingerprint before submitting", async (contentFingerprint) => {
    const h = harness();
    await expect(sendJmapMessage({ ...message, contentFingerprint }, h.context)).rejects.toThrow("fingerprint");
    expect(h.request).not.toHaveBeenCalled();
  });
});

describe("held sends", () => {
  const token = "b".repeat(32);
  const keyword = `$solace-scheduled-${token}`;
  const external = { ...base, sentMailboxId: "sent", sentCopyCiphertext: { blobId: "sealed", size: 9 }, submissionToken: token };
  const internal = { ...base, to: ["bob@solace.onl"], textBody: "", sentMailboxId: "sent", pgpMimeCiphertext: { blobId: "enc", size: 9 }, submissionToken: token };
  const mailFrom = (calls: JmapMethodCallLike[]) =>
    ((calls[1][1].create as Record<string, { envelope: { mailFrom: unknown } }>).s1.envelope.mailFrom);

  it("adds HOLDFOR or HOLDUNTIL beside ENVID", () => {
    expect(mailFrom(buildSendMessageMethodCalls({ ...external, hold: { forSeconds: 5 } }))).toEqual({
      email: "alice@solace.onl", parameters: { ENVID: token, HOLDFOR: "5" },
    });
    expect(mailFrom(buildSendMessageMethodCalls({ ...external, hold: { until: "2026-11-16T07:00:00Z" } }))).toEqual({
      email: "alice@solace.onl", parameters: { ENVID: token, HOLDUNTIL: "2026-11-16T07:00:00Z" },
    });
  });

  it("keys only the sealed copy of a scheduled send", () => {
    const scheduled = { until: "2026-11-16T07:00:00Z" };
    const externalCopies = createdEmails(buildSendMessageMethodCalls({ ...external, hold: scheduled }));
    expect(externalCopies.sent1.keywords).toEqual({ $seen: true, [keyword]: true });
    expect(externalCopies.draft1.keywords).toEqual({ $seen: true, $draft: true });
    expect(createdEmails(buildSendMessageMethodCalls({ ...internal, hold: scheduled })).draft1.keywords).toEqual({
      $seen: true, $draft: true, [keyword]: true,
    });
    const imported = buildSendMessageMethodCalls(
      { ...internal, pgpMimeCiphertext: undefined, pgpMimeMessage: "x", hold: scheduled },
      { blobId: "wire", size: 9 },
    );
    expect((imported[0][1].emails as Record<string, { keywords: unknown }>).draft1.keywords).toEqual({
      $seen: true, $draft: true, [keyword]: true,
    });
    expect(createdEmails(buildSendMessageMethodCalls({ ...internal, hold: { forSeconds: 5 } })).draft1.keywords).toEqual({
      $seen: true, $draft: true,
    });
  });

  it("marks the copy of a held answer to a masked address, so canceling it warns again", () => {
    const answer = { answersMasked: true, hold: { forSeconds: 5 } };
    const { sent1, draft1 } = createdEmails(buildSendMessageMethodCalls({ ...external, ...answer }));
    expect(sent1.keywords).toEqual({ $seen: true, "$solace-masked-reply": true });
    expect(draft1.keywords).toEqual({ $seen: true, $draft: true });
    expect(createdEmails(buildSendMessageMethodCalls({ ...internal, ...answer })).draft1.keywords).toMatchObject({ "$solace-masked-reply": true });
    expect(createdEmails(buildSendMessageMethodCalls({ ...external, answersMasked: true })).sent1.keywords).toEqual({ $seen: true });
  });

  it("throws on malformed holds", () => {
    expect(() => buildSendMessageMethodCalls({ ...external, hold: { forSeconds: 0 } })).toThrow("Invalid send time.");
    expect(() => buildSendMessageMethodCalls({ ...external, hold: { forSeconds: 1.5 } })).toThrow("Invalid send time.");
    expect(() => buildSendMessageMethodCalls({ ...external, hold: { until: "2026-11-16 07:00" } })).toThrow("Invalid send time.");
    expect(() => buildSendMessageMethodCalls({ ...external, submissionToken: undefined, hold: { until: "2026-11-16T07:00:00Z" } })).toThrow("Invalid send time.");
  });

  it("refuses an external hold past 24 hours before any request", async () => {
    const request = jest.fn<JmapRequest>();
    const until = new Date(Date.now() + 2 * 86_400_000).toISOString().replace(/\.\d{3}Z$/, "Z");
    await expect(sendJmapMessage({ ...external, hold: { until } }, {
      attempt: createMailSendAttempt(base.fromEmail), mailAccountId: "acc", submissionAccountId: "acc", policy: null, request, onCleanupError: jest.fn(),
    })).rejects.toThrow("Invalid send time.");
    expect(request).not.toHaveBeenCalled();
  });

  it("keeps the sealed copy as the receipt of a held send", async () => {
    const request = jest.fn<JmapRequest>(async () => ({ methodResponses: [
      ["Email/set", { created: { draft1: { id: "plain" }, sent1: { id: "copy", threadId: "t" } } }, "c1"],
      ["EmailSubmission/set", { created: { s1: { id: "sub" } } }, "c2"],
    ] }));
    await expect(sendJmapMessage({ ...external, hold: { forSeconds: 5 } }, {
      attempt: createMailSendAttempt(base.fromEmail), mailAccountId: "acc", submissionAccountId: "acc", policy: null, request, onCleanupError: jest.fn(),
    })).resolves.toEqual({ emailId: "copy", threadId: "t", submissionId: "sub" });
  });

  /** A server that queued the message and lost its answer; like Stalwart it compares a query's dates with the send time. */
  function queuedWithoutAnswer(undoStatus: "pending" | "final" = "pending") {
    let queued: { sendAt: string; envelope: unknown } | undefined;
    const request = jest.fn<JmapRequest>(async (_using, calls) => {
      const [method, params, id] = calls[0] ?? ["", {}, ""];
      const reply = (result: Record<string, unknown>) => ({ methodResponses: [[method, result, id] as JmapMethodCallLike] });
      if (params.create) {
        const { envelope } = (calls[1]?.[1].create as { s1: { envelope: { mailFrom: { parameters: Record<string, string> } } } }).s1;
        queued = { sendAt: envelope.mailFrom.parameters.HOLDUNTIL ?? new Date().toISOString(), envelope };
        throw new Error("Lost response");
      }
      if (method === "EmailSubmission/query") {
        const { after, before } = params.filter as { after: string; before: string };
        const ids = queued && queued.sendAt > after && queued.sendAt < before ? ["queued"] : [];
        return reply({ ids, total: ids.length, position: 0 });
      }
      if (method === "EmailSubmission/get") return reply({ list: [{ id: "queued", emailId: "copy", undoStatus, envelope: queued?.envelope }] });
      return reply({ ids: [], total: 0, position: 0, list: [] });
    });
    return { attempt: createMailSendAttempt(base.fromEmail), mailAccountId: "acc", submissionAccountId: "acc", policy: null, request, onCleanupError: jest.fn() };
  }
  const daysFromNow = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().replace(/\.\d{3}Z$/, "Z");

  it.each(["pending", "final"] as const)("does not restart Undo on a recovered %s receipt", async (status) => {
    const context = queuedWithoutAnswer(status);
    const hold = { forSeconds: 5 };
    const recovery = createMailSendRecovery(() => true, jest.fn(), () => jest.fn());
    const receipt = await sendJmapMessage({ ...internal, hold, recovery }, context);
    const start = context.attempt.requestedAt ?? 0;
    expect(remainingMailSendHold(hold, receipt, start + 3000)).toEqual(status === "pending" ? { forSeconds: 2 } : undefined);
    expect(remainingMailSendHold(hold, receipt, start + 6000)).toBeUndefined();
  });

  it("finds a message scheduled days ahead again after its answer was lost, and says when it goes out", async () => {
    const context = queuedWithoutAnswer();
    const until = daysFromNow(6.9);
    await expect(sendJmapMessage({ ...internal, hold: { until } }, context)).rejects.toThrow("couldn't confirm whether");
    await expect(sendJmapMessage({ ...internal, hold: { until } }, context)).resolves.toMatchObject({ submissionId: "queued", scheduledFor: until });
    expect(mailSendRecordSchema.shape.acknowledged.parse(context.attempt.acknowledged)).toMatchObject({ scheduledFor: until });
    expect(context.request.mock.calls.filter(([, calls]) => calls.length > 1)).toHaveLength(1);
  });

  it("never names the submitted email of a message whose sealed copy it can't find, because the server destroyed it", async () => {
    const context = queuedWithoutAnswer();
    const scheduled = { ...external, hold: { until: daysFromNow(0.5) } };
    await expect(sendJmapMessage(scheduled, context)).rejects.toThrow("couldn't confirm whether");
    await expect(sendJmapMessage(scheduled, context)).resolves.toMatchObject({ submissionId: "queued", emailId: "" });
  });

  it("calls the earlier version of an edited message scheduled, not sent, while it waits", async () => {
    const context = queuedWithoutAnswer();
    const hold = { until: daysFromNow(3) };
    await expect(sendJmapMessage({ ...internal, hold }, context)).rejects.toThrow("couldn't confirm whether");
    await expect(sendJmapMessage({ ...internal, subject: "Edited", hold }, context)).rejects.toMatchObject({ message: EARLIER_VERSION_SCHEDULED, scheduledFor: hold.until });
  });

  it.each([
    ["released", "final", { until: daysFromNow(1) }],
    ["in its undo window", "pending", { forSeconds: 30 }],
  ] as const)("calls a message that is %s sent, not scheduled", async (_state, undoStatus, hold) => {
    const context = queuedWithoutAnswer(undoStatus);
    await expect(sendJmapMessage({ ...internal, hold }, context)).rejects.toThrow("couldn't confirm whether");
    expect(await sendJmapMessage({ ...internal, hold }, context)).not.toHaveProperty("scheduledFor");
  });

  function cancel(responses: { methodResponses: JmapMethodCallLike[] }[], copyEmailId = "copy") {
    const request = jest.fn<JmapRequest>(async () => {
      const next = responses.shift();
      if (!next) throw new Error("unexpected request");
      return next;
    });
    const onMoveError = jest.fn();
    const result = cancelHeldJmapSubmission({
      submissionId: "sub", copyEmailId, draftsMailboxId: "drafts", mailAccountId: "acc", submissionAccountId: "acc", request, onMoveError,
    });
    return { result, request, onMoveError };
  }

  it("cancels, then moves the sealed copy back to Drafts", async () => {
    const { result, request } = cancel([
      { methodResponses: [["EmailSubmission/set", { updated: { sub: null } }, "c1"]] },
      { methodResponses: [["Email/set", { updated: { copy: null } }, "c1"]] },
    ]);
    await expect(result).resolves.toBe("canceled");
    expect(request.mock.calls[0][1]).toEqual([["EmailSubmission/set", { accountId: "acc", update: { sub: { undoStatus: "canceled" } } }, "c1"]]);
    expect(request.mock.calls[1][1]).toEqual([["Email/set", {
      accountId: "acc", update: { copy: { mailboxIds: { drafts: true }, "keywords/$draft": true, "keywords/$seen": true } },
    }, "c1"]]);
  });

  it("cancels a send without a known copy, with nothing to move", async () => {
    const { result, request, onMoveError } = cancel([
      { methodResponses: [["EmailSubmission/set", { updated: { sub: null } }, "c1"]] },
    ], "");
    await expect(result).resolves.toBe("canceled");
    expect(request).toHaveBeenCalledTimes(1);
    expect(onMoveError).not.toHaveBeenCalled();
  });

  it("reports too late without moving the copy", async () => {
    const { result, request } = cancel([
      { methodResponses: [["EmailSubmission/set", { notUpdated: { sub: { type: "cannotUnsend" } } }, "c1"]] },
    ]);
    await expect(result).resolves.toBe("sent");
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("never moves the copy when the cancel fails", async () => {
    const { result, request } = cancel([
      { methodResponses: [["error", { type: "serverFail" }, "c1"]] },
    ]);
    await expect(result).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("reports a confirmed cancel whose copy is still in Sent when the move fails", async () => {
    const { result, onMoveError } = cancel([
      { methodResponses: [["EmailSubmission/set", { updated: { sub: null } }, "c1"]] },
      { methodResponses: [["Email/set", { notUpdated: { copy: { type: "notFound" } } }, "c1"]] },
    ]);
    await expect(result).resolves.toBe("canceledInSent");
    expect(onMoveError).toHaveBeenCalled();
  });

  it("joins scheduled submissions to their keyed copies and drops the rest", async () => {
    const other = "c".repeat(32);
    const responses: { methodResponses: JmapMethodCallLike[] }[] = [
      { methodResponses: [
        ["EmailSubmission/query", { ids: ["s1", "s2", "s3"] }, "q"],
        ["EmailSubmission/get", { list: [
          { id: "s1", sendAt: "2026-11-17T07:00:00Z", undoStatus: "pending", envelope: { mailFrom: { parameters: { ENVID: token } } } },
          { id: "s2", sendAt: "2026-11-16T07:00:00Z", undoStatus: "pending", envelope: { mailFrom: { parameters: { ENVID: other } } } },
          { id: "s3", sendAt: "2026-11-15T07:00:00Z", undoStatus: "pending", envelope: { mailFrom: { parameters: null } } },
        ] }, "g"],
      ] },
      { methodResponses: [
        ["Email/query", { ids: ["copy"] }, "q"],
        ["Email/get", { list: [
          { id: "copy", subject: "Plans", to: [{ email: "bob@example.com" }], cc: null, bcc: [{ email: "eve@example.com" }], keywords: { $seen: true, [keyword]: true } },
        ] }, "g"],
      ] },
    ];
    const request = jest.fn<JmapRequest>(async () => responses.shift() ?? { methodResponses: [] });
    await expect(listScheduledJmapSends({ mailAccountId: "acc", submissionAccountId: "acc", request })).resolves.toEqual([
      { submissionId: "s1", emailId: "copy", sendAt: "2026-11-17T07:00:00Z", subject: "Plans", recipients: ["bob@example.com", "eve@example.com"] },
    ]);
    expect(request.mock.calls[1][1][0][1]).toMatchObject({
      filter: { operator: "OR", conditions: [{ hasKeyword: keyword }, { hasKeyword: `$solace-scheduled-${other}` }] },
    });
  });
});

describe("withDraftsSeen", () => {
  it("reads every draft as seen and leaves other messages alone", () => {
    const unreadDraft = { id: "d1", keywords: { $draft: true } };
    const readDraft = { id: "d2", keywords: { $draft: true, $seen: true } };
    const unreadMail = { id: "m1", keywords: {} };
    const partial = { id: "p1" };
    const [draft, ...rest] = withDraftsSeen<MailMessageFlags>([unreadDraft, readDraft, unreadMail, partial]);
    expect(draft?.keywords).toEqual({ $draft: true, $seen: true });
    expect(rest).toEqual([readDraft, unreadMail, partial]);
    expect(rest[0]).toBe(readDraft);
  });
});
