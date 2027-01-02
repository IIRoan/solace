import { suspendSessionData } from "@workspace/native-core/lib/session-data-lifecycle";
import { jmapDownloadContract } from "../../../../../packages/calendar-client/src/__tests__/jmap-download-contract";
import { mailboxNameMigrationContract } from "../../../../../packages/calendar-client/src/__tests__/mailbox-name-migration-contract";
import {
  buildBearerAuthHeader,
  clearMailSendAttempts,
  createMailSendRecovery,
  reportReachability,
  discardMailSendAttempt,
  createMailboxNameCipher,
  isSealedMailboxName,
  resolveMailServerPolicy,
} from "@workspace/calendar-core";
import type { JmapSession } from "./types";
import {
  createPendingComposeAttachment,
} from "./compose-attachments";
import {
  getPrimaryMailAccountId,
  normalizeJmapSession,
  StalwartJmapClient,
} from "./jmap-client";

const mockDisableAppendEncryption = jest.fn(async () => ({
  success: true,
  message: "Encrypt-on-append is off.",
}));
jest.mock("./mail-api", () => ({
  disableAppendEncryption: () => mockDisableAppendEncryption(),
}));

beforeEach(() => {
  clearMailSendAttempts();
  mockDisableAppendEncryption.mockClear();
});

mailboxNameMigrationContract((options) => new StalwartJmapClient(options));
jmapDownloadContract((fetcher) => new StalwartJmapClient({ baseUrl: "https://mail.example.com", accessToken: "example", fetcher }), suspendSessionData);

describe("buildBearerAuthHeader", () => {
  it("prefixes and trims the access token", () => {
    expect(buildBearerAuthHeader("  abc123  ")).toBe("Bearer abc123");
  });
});

describe("normalizeJmapSession", () => {
  const session: JmapSession = {
    accounts: { acc1: { name: "Primary" } },
    primaryAccounts: { "urn:ietf:params:jmap:mail": "acc1" },
    apiUrl: "https://mail.internal/jmap/",
    downloadUrl: "https://mail.internal/download/{blobId}",
    uploadUrl: "https://mail.internal/upload/",
    eventSourceUrl: "https://mail.internal/eventsource/",
  };

  it("rewrites all endpoint origins to the discovery base URL", () => {
    const result = normalizeJmapSession(session, "https://proxy.example.com/");
    expect(result.apiUrl).toBe("https://proxy.example.com/jmap/");
    expect(result.downloadUrl).toBe(
      "https://proxy.example.com/download/{blobId}",
    );
    expect(result.uploadUrl).toBe("https://proxy.example.com/upload/");
    expect(result.eventSourceUrl).toBe(
      "https://proxy.example.com/eventsource/",
    );
  });

  it("preserves non-endpoint fields", () => {
    const result = normalizeJmapSession(session, "https://proxy.example.com");
    expect(result.accounts).toEqual(session.accounts);
    expect(result.primaryAccounts).toEqual(session.primaryAccounts);
  });
});

describe("getPrimaryMailAccountId", () => {
  it("prefers the standard mail capability account", () => {
    expect(
      getPrimaryMailAccountId({
        accounts: { a: {}, b: {} },
        primaryAccounts: {
          "urn:ietf:params:jmap:mail": "a",
          "urn:stalwart:jmap": "b",
        },
      }),
    ).toBe("a");
  });

  it("falls back to the stalwart capability, then the first account", () => {
    expect(
      getPrimaryMailAccountId({
        accounts: { first: {} },
        primaryAccounts: { "urn:stalwart:jmap": "stalwart-acc" },
      }),
    ).toBe("stalwart-acc");

    expect(
      getPrimaryMailAccountId({
        accounts: { first: {}, second: {} },
        primaryAccounts: {},
      }),
    ).toBe("first");
  });

  it("returns null when there are no accounts", () => {
    expect(
      getPrimaryMailAccountId({ accounts: {}, primaryAccounts: {} }),
    ).toBeNull();
  });
});

describe("ensureEncryptOnAppendDisabled", () => {
  const session: JmapSession = {
    apiUrl: "http://localhost:4001/api/mail/jmap/",
    accounts: { acc1: { name: "alice@solace.onl" } },
    primaryAccounts: { "urn:ietf:params:jmap:mail": "acc1" },
  };

  it("is a no-op when encryptOnAppend is already disabled", async () => {
    const fetcher = jest.fn(
      async () =>
        new Response(
          JSON.stringify({
            methodResponses: [
              [
                "x:AccountSettings/get",
                {
                  list: [
                    {
                      encryptionAtRest: {
                        "@type": "Enabled",
                        publicKey: "pk-1",
                        headerProtection: "none",
                        encryptOnAppend: false,
                        allowSpamTraining: false,
                      },
                    },
                  ],
                },
                "c1",
              ],
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    );
    const client = new StalwartJmapClient({
      baseUrl: "http://localhost:4001/api/mail/jmap",
      getAccessToken: async () => "mail-access-token",
      fetcher,
    });

    await client.ensureEncryptOnAppendDisabled(session);

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(mockDisableAppendEncryption).not.toHaveBeenCalled();
  });

  it("asks the API to turn it off instead of writing back the settings it read", async () => {
    const fetcher = jest.fn(
      async () =>
        new Response(
          JSON.stringify({
            methodResponses: [
              [
                "x:AccountSettings/get",
                {
                  list: [
                    {
                      encryptionAtRest: {
                        "@type": "Enabled",
                        publicKey: "pk-1",
                        headerProtection: "none",
                        encryptOnAppend: true,
                        allowSpamTraining: false,
                      },
                    },
                  ],
                },
                "c1",
              ],
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    );
    const client = new StalwartJmapClient({
      baseUrl: "http://localhost:4001/api/mail/jmap",
      getAccessToken: async () => "mail-access-token",
      fetcher,
    });

    await client.ensureEncryptOnAppendDisabled(session);

    expect(mockDisableAppendEncryption).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

function jsonOk(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function parseJmapRequest(init?: RequestInit) {
  return JSON.parse(String(init?.body)) as {
    using: string[];
    methodCalls: [string, Record<string, any>, string][];
  };
}

/** Reversible stand-in for AES-GCM, so the tests can assert no plaintext name leaves the device. */
const testMailboxNameCipher = createMailboxNameCipher(
  {
    encryptJsonPayload: async (_key: string, payload: unknown) => ({
      version: 1,
      algorithm: "AES-GCM" as const,
      iv: "AAAAAAAAAAAAAAAA",
      ciphertext: Buffer.from(JSON.stringify(payload)).toString("base64url"),
    }),
    decryptJsonPayload: async <T>(
      _key: string,
      payload: { ciphertext: string },
    ) =>
      JSON.parse(Buffer.from(payload.ciphertext, "base64url").toString()) as T,
  },
  "account-key",
);

describe("StalwartJmapClient mailbox and send implementations", () => {
  const session: JmapSession = {
    apiUrl: "http://localhost:4001/api/mail/jmap/",
    uploadUrl: "http://localhost:4001/api/mail/jmap/upload/{accountId}",
    accounts: { acc1: { name: "alice@solace.onl" } },
    primaryAccounts: { "urn:ietf:params:jmap:mail": "acc1" },
  };

  function createClient(
    fetcher: jest.MockedFunction<
      (url: string, init?: RequestInit) => Promise<Response>
    >,
  ) {
    return new StalwartJmapClient({
      baseUrl: "http://localhost:4001/api/mail/jmap",
      getAccessToken: async () => "mail-access-token",
      fetcher,
      getMailboxNameCipher: async () => testMailboxNameCipher,
    });
  }

  it("rejects a read flag the mail server refused to update", async () => {
    const fetcher = jest.fn<Promise<Response>, [string, RequestInit?]>().mockResolvedValue(
      jsonOk({ methodResponses: [["Email/set", { notUpdated: { m1: { type: "forbidden" } } }, "c1"]] }),
    );
    await expect(createClient(fetcher).markAsRead(session, "m1")).rejects.toThrow("forbidden");
  });

  it("cancels a held submission, then moves its sealed copy to Drafts, and lists scheduled sends", async () => {
    const fetcher = jest
      .fn(async (_url: string, _init?: RequestInit) => jsonOk({ methodResponses: [] }))
      .mockResolvedValueOnce(jsonOk({ methodResponses: [["EmailSubmission/set", { updated: { sub1: null } }, "c1"]] }))
      .mockResolvedValueOnce(jsonOk({ methodResponses: [["Email/set", { updated: { copy1: null } }, "c1"]] }))
      .mockResolvedValueOnce(jsonOk({ methodResponses: [["EmailSubmission/query", { ids: [] }, "q"], ["EmailSubmission/get", { list: [] }, "g"]] }));
    const client = createClient(fetcher);
    await expect(client.cancelHeldSubmission(session, { submissionId: "sub1", copyEmailId: "copy1", draftsMailboxId: "drafts" })).resolves.toBe("canceled");
    await expect(client.listScheduledSends(session)).resolves.toEqual([]);
    const cancel = parseJmapRequest(fetcher.mock.calls[0][1]);
    expect(cancel.using).toContain("urn:ietf:params:jmap:submission");
    expect(cancel.methodCalls[0]).toEqual(["EmailSubmission/set", { accountId: "acc1", update: { sub1: { undoStatus: "canceled" } } }, "c1"]);
    expect(parseJmapRequest(fetcher.mock.calls[1][1]).methodCalls[0][1]).toEqual({
      accountId: "acc1",
      update: { copy1: { mailboxIds: { drafts: true }, "keywords/$draft": true, "keywords/$seen": true } },
    });
    expect(parseJmapRequest(fetcher.mock.calls[2][1]).methodCalls[0][1]).toEqual({ accountId: "acc1", filter: { undoStatus: "pending" }, limit: 100 });
  });

  it("reads and saves the auto-reply with the vacation capability", async () => {
    const fetcher = jest
      .fn(async (_url: string, _init?: RequestInit) => jsonOk({ methodResponses: [] }))
      .mockResolvedValueOnce(
        jsonOk({ methodResponses: [["VacationResponse/get", { list: [{ id: "singleton", isEnabled: true, textBody: "Away" }] }, "v1"]] }),
      )
      .mockResolvedValueOnce(
        jsonOk({ methodResponses: [["VacationResponse/set", { notUpdated: { singleton: { description: "Field could not be set." } } }, "v1"]] }),
      );
    const client = createClient(fetcher);
    await expect(client.getVacationResponse(session)).resolves.toMatchObject({ isEnabled: true, textBody: "Away" });
    const update = { isEnabled: false, fromDate: null, toDate: null, subject: null, textBody: null, htmlBody: null };
    await expect(client.setVacationResponse(session, update)).rejects.toThrow("Field could not be set.");
    const read = parseJmapRequest(fetcher.mock.calls[0][1]);
    expect(read.using).toEqual(["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:vacationresponse"]);
    expect(read.methodCalls[0]).toEqual(["VacationResponse/get", { accountId: "acc1", ids: ["singleton"] }, "v1"]);
    expect(parseJmapRequest(fetcher.mock.calls[1][1]).methodCalls[0][1]).toEqual({ accountId: "acc1", update: { singleton: update } });
  });

  it("creates a mailbox with Mailbox/set and returns the created folder", async () => {
    const fetcher = jest.fn(async (_url: string, _init?: RequestInit) =>
      jsonOk({
        methodResponses: [
          [
            "Mailbox/set",
            {
              created: {
                new: { id: "mbx-9", name: "Projects", role: null },
              },
            },
            "c1",
          ],
        ],
      }),
    );
    const created = await createClient(fetcher).createMailbox(
      session,
      "Projects",
    );

    expect(created).toMatchObject({
      id: "mbx-9",
      name: "Projects",
      role: null,
    });
    const request = parseJmapRequest(fetcher.mock.calls[0][1]);
    expect(request.methodCalls[0][0]).toBe("Mailbox/set");
    const sealed = request.methodCalls[0][1].create.new.name as string;
    expect(isSealedMailboxName(sealed)).toBe(true);
    expect(String(fetcher.mock.calls[0][1]?.body)).not.toContain("Projects");
    await expect(testMailboxNameCipher.open(sealed)).resolves.toBe("Projects");
  });

  it("refuses to name a folder without an unlocked session, sending nothing", async () => {
    const fetcher = jest.fn(async (_url: string, _init?: RequestInit) =>
      jsonOk({ methodResponses: [] }),
    );
    const client = new StalwartJmapClient({
      baseUrl: "http://localhost:4001/api/mail/jmap",
      getAccessToken: async () => "mail-access-token",
      fetcher,
      getMailboxNameCipher: async () => null,
    });

    await expect(client.createMailbox(session, "Projects")).rejects.toThrow(
      "Unlock your encrypted data",
    );
    await expect(
      client.renameMailbox(session, "mbx-9", "Work"),
    ).rejects.toThrow("Unlock your encrypted data");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("opens sealed folder names and seals custom folders still named in plaintext", async () => {
    const sealedWork = await testMailboxNameCipher.seal("Work");
    const fetcher = jest.fn(async (_url: string, init?: RequestInit) =>
      parseJmapRequest(init).methodCalls[0][0] === "Mailbox/get"
        ? jsonOk({
            methodResponses: [
              [
                "Mailbox/get",
                {
                  state: "folders-before",
                  list: [
                    { id: "in", name: "Inbox", role: "inbox" },
                    { id: "w", name: sealedWork, role: null },
                    { id: "r", name: "Receipts", role: null },
                  ],
                },
                "c1",
              ],
            ],
          })
        : jsonOk({
            methodResponses: [["Mailbox/set", { updated: { r: null }, newState: "folders-after" }, "c1"]],
          }),
    );

    const mailboxes = await createClient(fetcher).getMailboxes(session);

    expect(mailboxes.map((mailbox) => mailbox.name)).toEqual([
      "Inbox",
      "Work",
      "Receipts",
    ]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const migration = parseJmapRequest(fetcher.mock.calls[1][1]).methodCalls[0];
    expect(migration[0]).toBe("Mailbox/set");
    expect(migration[1].ifInState).toBe("folders-before");
    expect(Object.keys(migration[1].update)).toEqual(["r"]);
    expect(String(fetcher.mock.calls[1][1]?.body)).not.toContain("Receipts");
    await expect(
      testMailboxNameCipher.open(migration[1].update.r.name),
    ).resolves.toBe("Receipts");
  });

  it("renames, deletes, and reorders mailboxes through Mailbox/set", async () => {
    const fetcher = jest.fn(async (_url: string, _init?: RequestInit) =>
      jsonOk({ methodResponses: [["Mailbox/set", {}, "c1"]] }),
    );
    const client = createClient(fetcher);

    await client.renameMailbox(session, "mbx-9", "Work");
    await client.deleteMailbox(session, "mbx-9");
    await client.updateMailboxSortOrders(session, [
      { id: "mbx-1", sortOrder: 0 },
      { id: "mbx-2", sortOrder: 1 },
    ]);
    await client.updateMailboxSortOrders(session, []);

    expect(fetcher).toHaveBeenCalledTimes(3);
    const renamed = parseJmapRequest(fetcher.mock.calls[0][1])
      .methodCalls[0][1];
    expect(Object.keys(renamed.update)).toEqual(["mbx-9"]);
    await expect(
      testMailboxNameCipher.open(renamed.update["mbx-9"].name),
    ).resolves.toBe("Work");
    expect(String(fetcher.mock.calls[0][1]?.body)).not.toContain("Work");
    expect(
      parseJmapRequest(fetcher.mock.calls[1][1]).methodCalls[0][1],
    ).toEqual({
      accountId: "acc1",
      destroy: ["mbx-9"],
    });
    expect(
      parseJmapRequest(fetcher.mock.calls[2][1]).methodCalls[0][1],
    ).toEqual({
      accountId: "acc1",
      update: {
        "mbx-1": { sortOrder: 0 },
        "mbx-2": { sortOrder: 1 },
      },
    });
  });

  it("rejects a folder rename refused by the server", async () => {
    const fetcher = jest.fn<Promise<Response>, [string, RequestInit?]>().mockResolvedValue(
      jsonOk({ methodResponses: [["Mailbox/set", { notUpdated: { folder: { type: "forbidden" } } }, "c1"]] }),
    );
    await expect(createClient(fetcher).renameMailbox(session, "folder", "Work")).rejects.toThrow("forbidden");
  });

  it("uploads a blob, then sends HTML plus that attachment over JMAP", async () => {
    const pending = createPendingComposeAttachment({
      name: "notes.txt",
      type: "text/plain",
      bytes: new Uint8Array([110, 111, 116, 101]),
    });
    const fetcher = jest.fn(async (url: string, _init?: RequestInit) => {
      if (String(url).includes("/upload/")) {
        return jsonOk({
          blobId: "blob-uploaded",
          type: "text/plain",
          size: pending.bytes.byteLength,
        });
      }
      return jsonOk({
        methodResponses: [
          [
            "Email/set",
            {
              created: {
                draft1: { id: "email-1", threadId: "thread-1" },
                sent1: { id: "copy-1", threadId: "thread-1" },
              },
            },
            "c1",
          ],
          ["EmailSubmission/set", { created: { s1: { id: "sub-1" } } }, "c2"],
        ],
      });
    });
    const client = createClient(fetcher);
    client.setMailServerPolicy(resolveMailServerPolicy());

    const uploaded = await client.uploadBlob(
      session,
      pending.bytes,
      pending.type,
    );
    expect(uploaded.blobId).toBe("blob-uploaded");
    // expo/fetch reads a typed array in place, so large attachments are not copied first.
    expect(fetcher.mock.calls[0][1]?.body).toBe(pending.bytes);
    expect(fetcher.mock.calls[0][0]).toBe(
      "http://localhost:4001/api/mail/jmap/upload/acc1",
    );
    expect(fetcher.mock.calls[0][1]).toEqual(
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "Bearer mail-access-token",
          "Content-Type": "text/plain",
        }),
      }),
    );

    const sent = await client.sendMessage(session, {
      sendScope: "test-compose-session",
      draftsMailboxId: "drafts",
      sentMailboxId: "sent",
      fromEmail: "me@example.com",
      to: ["you@example.com"],
      subject: "Notes",
      textBody: "Hello world",
      htmlBody: "<p>Hello <strong>world</strong></p>",
      identityId: "identity-1",
      attachments: [{ blobId: uploaded.blobId, name: pending.name, type: pending.type, size: pending.size }],
      sentCopyCiphertext: { blobId: "sealed-copy", size: 900 },
    });
    expect(sent).toEqual({
      emailId: "copy-1",
      threadId: "thread-1",
      submissionId: "sub-1",
    });

    const sendRequest = parseJmapRequest(fetcher.mock.calls[1][1]);
    expect(sendRequest.methodCalls.map((call) => call[0])).toEqual(["Email/set", "EmailSubmission/set", "EmailSubmission/get"]);
    const draft = sendRequest.methodCalls[0][1].create.draft1;
    expect(draft.htmlBody).toEqual([{ partId: "html", type: "text/html" }]);
    expect(draft.bodyValues.html.value).toBe(
      "<p>Hello <strong>world</strong></p>",
    );
    expect(draft.attachments).toEqual([
      {
        blobId: "blob-uploaded",
        name: "notes.txt",
        type: "text/plain",
        disposition: "attachment",
      },
    ]);
    // The external send keeps only the self-encrypted copy: no plaintext body or attachment blob in Sent.
    const copy = sendRequest.methodCalls[0][1].create.sent1;
    expect(copy.mailboxIds).toEqual({ sent: true });
    expect(copy.bodyStructure.subParts[1].blobId).toBe("sealed-copy");
    expect(JSON.stringify(copy)).not.toContain("Hello world");
    expect(JSON.stringify(copy)).not.toContain("blob-uploaded");
    expect(sendRequest.methodCalls[1][1]).toMatchObject({ create: { s1: { emailId: "#draft1", envelope: { mailFrom: { parameters: { ENVID: expect.stringMatching(/^[a-f0-9]{32}$/) } } } } }, onSuccessDestroyEmail: ["#s1"] });
  });

  it("removes both refused batch objects and preserves the source draft", async () => {
    const fetcher = jest.fn(async (_url: string, init?: RequestInit) => {
      const [method, params, id] = parseJmapRequest(init).methodCalls[0];
      return params.create ? jsonOk({ methodResponses: [["Email/set", { created: { draft1: { id: "plain-1" }, sent1: { id: "copy-1" } } }, "c1"], ["EmailSubmission/set", { notCreated: { s1: { type: "forbiddenToSend", description: "Quota" } } }, "c2"]] }) : jsonOk({ methodResponses: [[method, { destroyed: params.destroy }, id]] });
    });
    const client = createClient(fetcher);
    client.setMailServerPolicy(resolveMailServerPolicy());
    await expect(client.sendMessage(session, { sendScope: "test-compose-session", draftsMailboxId: "drafts", sentMailboxId: "sent", fromEmail: "me@example.com", to: ["you@example.com"], subject: "Notes", textBody: "Hello world", identityId: "identity-1", sentCopyCiphertext: { blobId: "sealed-copy", size: 900 }, previousDraftId: "draft-1" })).rejects.toThrow("Quota");
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(parseJmapRequest(fetcher.mock.calls[1][1]).methodCalls).toEqual([["Email/set", { accountId: "acc1", destroy: ["plain-1", "copy-1"] }, "c1"]]);
  });

  it("saves drafts only as PGP/MIME ciphertext", async () => {
    const fetcher = jest.fn(async (_url: string, _init?: RequestInit) =>
      jsonOk({
        methodResponses: [
          ["Email/set", { created: { draft1: { id: "draft-2" } } }, "c1"],
        ],
      }),
    );
    const client = createClient(fetcher);
    client.setMailServerPolicy(resolveMailServerPolicy());

    await expect(
      client.saveDraft(session, {
        draftsMailboxId: "drafts",
        fromEmail: "me@example.com",
        to: ["you@example.com"],
        subject: "Plans",
        ciphertext: { blobId: "sealed-draft", size: 512 },
      }),
    ).resolves.toBe("draft-2");

    const draft = parseJmapRequest(fetcher.mock.calls[0][1]).methodCalls[0][1]
      .create.draft1;
    expect(draft.subject).toBe("Plans");
    expect(draft.bodyStructure.type).toBe("multipart/encrypted");
    expect(draft).not.toHaveProperty("textBody");
    expect(draft).not.toHaveProperty("htmlBody");
    expect(draft).not.toHaveProperty("attachments");
  });
});

describe("StalwartJmapClient undo, delete, and field search", () => {
  const session: JmapSession = {
    apiUrl: "http://localhost:4001/api/mail/jmap/",
    accounts: { acc1: { name: "alice@solace.onl" } },
    primaryAccounts: { "urn:ietf:params:jmap:mail": "acc1" },
  };

  function createClient(
    fetcher: jest.MockedFunction<
      (url: string, init?: RequestInit) => Promise<Response>
    >,
  ) {
    return new StalwartJmapClient({
      baseUrl: "http://localhost:4001/api/mail/jmap",
      getAccessToken: async () => "mail-access-token",
      fetcher,
    });
  }

  it("reports a refused update when marking a whole mailbox as read", async () => {
    const fetcher = jest.fn<Promise<Response>, [string, RequestInit?]>()
      .mockResolvedValueOnce(jsonOk({ methodResponses: [["Email/query", { ids: ["m1"] }, "q1"]] }))
      .mockResolvedValueOnce(jsonOk({ methodResponses: [["Email/set", {
        notUpdated: { m1: { type: "forbidden" } },
      }, "c1"]] }));

    await expect(createClient(fetcher).markMailboxAsRead(session, "inbox")).rejects.toThrow("forbidden");
    const query = parseJmapRequest(fetcher.mock.calls[0][1]).methodCalls[0];
    expect(query[1].filter).toEqual({ inMailbox: "inbox", notKeyword: "$seen" });
  });

  const answers = (list: { id: string; mailboxIds: Record<string, boolean> }[], set: Record<string, unknown> = {}) =>
    jest.fn(async (_url: string, init?: RequestInit) => {
      const [name] = parseJmapRequest(init).methodCalls[0];
      return jsonOk({ methodResponses: [[name, name === "Email/get" ? { state: "s1", list, notFound: [] } : set, "c1"]] });
    });

  it("restores every original mailbox when undoing a move", async () => {
    const fetcher = answers([{ id: "m1", mailboxIds: { trash: true } }], { updated: { m1: null } });
    const elsewhere = await createClient(fetcher).restoreMessageMailboxes(session, [
      { id: "m1", mailboxIds: { inbox: true, project: true } },
    ], "trash");

    expect(elsewhere).toEqual([]);
    expect(parseJmapRequest(fetcher.mock.calls[1][1]).methodCalls[0]).toEqual([
      "Email/set",
      {
        accountId: "acc1",
        ifInState: "s1",
        update: { m1: { mailboxIds: { inbox: true, project: true } } },
      },
      "c1",
    ]);
  });

  it("leaves mail that was moved again or deleted since, and says where it is", async () => {
    const fetcher = answers([
      { id: "again", mailboxIds: { work: true } },
      { id: "back", mailboxIds: { inbox: true } },
    ]);
    const restores = ["again", "back", "gone"].map((id) => ({ id, mailboxIds: { inbox: true } }));
    await expect(createClient(fetcher).restoreMessageMailboxes(session, restores, "trash")).resolves.toEqual([
      { id: "again", mailboxIds: { work: true } },
      { id: "gone", mailboxIds: {} },
    ]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("never overwrites a move another device made after the mail was read, and gives up on a mailbox that keeps changing", async () => {
    const reads = [{ trash: true }, { work: true }];
    const written: unknown[] = [];
    const changing = (folders: () => Record<string, boolean>) => jest.fn(async (_url: string, init?: RequestInit) => {
      const [name, args] = parseJmapRequest(init).methodCalls[0];
      if (name === "Email/get") {
        return jsonOk({ methodResponses: [[name, { state: "s1", list: [{ id: "m1", mailboxIds: folders() }], notFound: [] }, "c1"]] });
      }
      written.push(args.ifInState);
      return jsonOk({ methodResponses: [["error", { type: "stateMismatch" }, "c1"]] });
    });
    const restores = [{ id: "m1", mailboxIds: { inbox: true } }];
    const movedMeanwhile = changing(() => reads.shift() ?? {});
    await expect(createClient(movedMeanwhile).restoreMessageMailboxes(session, restores, "trash")).resolves.toEqual([
      { id: "m1", mailboxIds: { work: true } },
    ]);
    expect(written).toEqual(["s1"]);

    const busy = changing(() => ({ trash: true }));
    await expect(createClient(busy).restoreMessageMailboxes(session, restores, "trash")).rejects.toThrow("stateMismatch");
    expect(busy).toHaveBeenCalledTimes(8);
  });

  it("moves mail in the request that reads where it was, and tells both also when some of it was refused", async () => {
    const list = [{ id: "m1", mailboxIds: { inbox: true, project: true } }, { id: "m2", mailboxIds: { inbox: true } }];
    const fetcher = jest.fn(async (_url: string, _init?: RequestInit) => jsonOk({ methodResponses: [
      ["Email/get", { state: "s1", list, notFound: [] }, "g1"],
      ["Email/set", { updated: { m1: null }, notUpdated: { m2: { type: "forbidden" } } }, "c1"],
    ] }));
    const client = createClient(fetcher);
    // Split over two requests, the move could reach the server before the read.
    client.setMailServerPolicy(resolveMailServerPolicy({ jmapSettings: { maxMethodCalls: 1 } }));
    const { origins, moved, refused, error } = await client.moveMessages(session, ["m1", "m2"], "trash");
    expect(origins).toEqual(list);
    expect([moved, refused]).toEqual([["m1"], ["m2"]]);
    expect(error).toMatchObject({ type: "forbidden" });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(parseJmapRequest(fetcher.mock.calls[0][1]).methodCalls.map(([name]) => name)).toEqual(["Email/get", "Email/set"]);
  });

  it("keeps where moved mail was when a later part of the move does not get through", async () => {
    const ids = Array.from({ length: 501 }, (_, index) => `m${index}`);
    const fetcher = jest.fn(async (_url: string, init?: RequestInit) => {
      const [[, { ids: asked }]] = parseJmapRequest(init).methodCalls;
      if (asked.includes("m500")) throw new TypeError("Failed to fetch");
      return jsonOk({ methodResponses: [
        ["Email/get", { state: "s1", list: asked.map((id: string) => ({ id, mailboxIds: { inbox: true } })) }, "g1"],
        ["Email/set", { updated: Object.fromEntries(asked.map((id: string) => [id, null])) }, "c1"],
      ] });
    });
    const { origins, moved, refused, error } = await createClient(fetcher).moveMessages(session, ids, "trash");
    expect(origins.length).toBeGreaterThan(0);
    expect(origins.length).toBeLessThan(ids.length);
    expect(moved).toEqual(origins.map(({ id }) => id));
    expect(refused).toEqual([]);
    expect(error).toBeInstanceOf(TypeError);
  });

  it("deletes for good only the mail that is still in the folder it is deleted from", async () => {
    const fetcher = answers([
      { id: "m1", mailboxIds: { trash: true } },
      { id: "m2", mailboxIds: { inbox: true } },
    ], { destroyed: ["m1"] });
    await expect(createClient(fetcher).destroyMessagesIn(session, ["m1", "m2"], "trash")).resolves.toEqual([
      { id: "m2", mailboxIds: { inbox: true } },
    ]);
    expect(parseJmapRequest(fetcher.mock.calls[1][1]).methodCalls[0]).toEqual([
      "Email/set", { accountId: "acc1", ifInState: "s1", destroy: ["m1"] }, "c1",
    ]);
  });

  it("surfaces a refused restore instead of reporting success", async () => {
    const fetcher = answers(
      [{ id: "m1", mailboxIds: { trash: true } }],
      { notUpdated: { m1: { type: "notFound", description: "Gone" } } },
    );
    await expect(
      createClient(fetcher).restoreMessageMailboxes(session, [
        { id: "m1", mailboxIds: { inbox: true } },
      ], "trash"),
    ).rejects.toThrow("Gone");
  });

  it("skips the request when there is nothing to restore or destroy", async () => {
    const fetcher = jest.fn(async (_url: string, _init?: RequestInit) =>
      jsonOk({ methodResponses: [] }),
    );
    const client = createClient(fetcher);
    await client.restoreMessageMailboxes(session, [], "trash");
    await client.destroyMessagesIn(session, [], "trash");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("rejects a delete the server refused, in part too", async () => {
    const fetcher = answers(
      ["m1", "m2"].map((id) => ({ id, mailboxIds: { trash: true } })),
      { destroyed: ["m1"], notDestroyed: { m2: { type: "forbidden", description: "Denied" } } },
    );
    await expect(createClient(fetcher).destroyMessagesIn(session, ["m1", "m2"], "trash")).rejects.toThrow("Denied");
  });

  it("empties a mailbox of what it held, and tells what another device took out of it first", async () => {
    const fetcher = jest
      .fn<Promise<Response>, [string, RequestInit?]>()
      .mockResolvedValueOnce(
        jsonOk({
          methodResponses: [
            ["Email/query", { ids: ["m1", "m2", "m3"], total: 3 }, "q1"],
          ],
        }),
      )
      // Another device took m3 out of the folder after it was listed.
      .mockResolvedValueOnce(
        jsonOk({
          methodResponses: [["Email/get", { state: "s1", list: [
            { id: "m1", mailboxIds: { trash: true } },
            { id: "m2", mailboxIds: { trash: true } },
            { id: "m3", mailboxIds: { inbox: true } },
          ] }, "c1"]],
        }),
      )
      .mockResolvedValueOnce(
        jsonOk({
          methodResponses: [["Email/set", { destroyed: ["m1", "m2"] }, "c1"]],
        }),
      );
    await expect(createClient(fetcher).emptyMailbox(session, "trash")).resolves.toEqual({
      deletedIds: ["m1", "m2"],
      left: [{ id: "m3", mailboxIds: { inbox: true } }],
    });

    expect(fetcher).toHaveBeenCalledTimes(3);
    const query = parseJmapRequest(fetcher.mock.calls[0][1]).methodCalls[0];
    expect(query[0]).toBe("Email/query");
    expect(query[1].filter).toEqual({ inMailbox: "trash" });
    expect(
      parseJmapRequest(fetcher.mock.calls[2][1]).methodCalls[0][1],
    ).toEqual({
      accountId: "acc1",
      ifInState: "s1",
      destroy: ["m1", "m2"],
    });
  });

  it("lists a large folder first and leaves mail that comes in while it is being emptied", async () => {
    const trash = Array.from({ length: 1150 }, (_, index) => `m${index}`);
    const destroyed: string[] = [];
    let hasListed = false;
    const fetcher = jest.fn(async (_url: string, init?: RequestInit) => {
      const [name, args] = parseJmapRequest(init).methodCalls[0];
      if (name === "Email/query") {
        const ids = trash.slice(args.position, args.position + args.limit);
        return jsonOk({ methodResponses: [[name, { ids, position: args.position, total: trash.length }, "q1"]] });
      }
      if (name === "Email/get") {
        const list = args.ids.map((id: string) => ({ id, mailboxIds: { trash: true } }));
        return jsonOk({ methodResponses: [[name, { state: "s1", list }, "c1"]] });
      }
      expect(hasListed).toBe(true);
      destroyed.push(...args.destroy);
      if (!trash.includes("late")) trash.unshift("late");
      return jsonOk({ methodResponses: [[name, { destroyed: args.destroy }, "c1"]] });
    });
    const { deletedIds, left } = await createClient(fetcher).emptyMailbox(session, "trash", () => { hasListed = true; });
    expect(deletedIds).toHaveLength(1150);
    expect(destroyed).toEqual(deletedIds);
    expect(destroyed).not.toContain("late");
    expect(left).toEqual([]);
  });

  it("asks for the sender authentication and forwarding headers in the inbox and both server searches", async () => {
    const fetcher = jest.fn(async (_url: string, _init?: RequestInit) =>
      jsonOk({
        methodResponses: [
          ["Email/query", { ids: [], total: 0 }, "q1"],
          ["Email/get", { list: [] }, "g1"],
        ],
      }),
    );
    const client = createClient(fetcher);
    await client.getMailboxMessages(session, "inbox");
    await client.searchMailboxMessages(session, "inbox", "receipt");
    await client.searchMailboxMessagesWithFilter(session, "inbox", { hasAttachment: true });

    for (const [, init] of fetcher.mock.calls) {
      const get = parseJmapRequest(init).methodCalls[1][1];
      expect(get.properties).toEqual(expect.arrayContaining([
        "header:Authentication-Results:asRaw:all",
        "header:X-Solace-SimpleLogin:asText",
      ]));
      if (get.properties.includes("bodyValues")) expect(get.properties).toContain("header:Auto-Submitted:asText");
    }
  });

  it("prefixes plain mailbox search words without doubling wildcards", async () => {
    const fetcher = jest.fn(async (_url: string, _init?: RequestInit) =>
      jsonOk({
        methodResponses: [
          ["Email/query", { ids: [], total: 0 }, "q1"],
          ["Email/get", { list: [] }, "g1"],
        ],
      }),
    );
    await createClient(fetcher).searchMailboxMessages(session, "inbox", "inv june*");
    expect(parseJmapRequest(fetcher.mock.calls[0][1]).methodCalls[0][1].filter).toEqual({
      inMailbox: "inbox",
      text: "inv* june*",
    });
  });

  it("sends the field filter to Email/query and returns fetched messages", async () => {
    const fetcher = jest.fn(async (_url: string, _init?: RequestInit) =>
      jsonOk({
        methodResponses: [
          ["Email/query", { ids: ["m1"], total: 1 }, "q1"],
          ["Email/get", { list: [{ id: "m1", subject: "Invoice" }] }, "g1"],
        ],
      }),
    );
    const filter = {
      inMailbox: "inbox",
      from: "alice@example.com",
      after: "2026-02-28T23:00:00Z",
    };
    const result = await createClient(fetcher).searchMailboxMessagesWithFilter(
      session,
      "inbox",
      filter,
      40,
      40,
    );

    expect(result.total).toBe(1);
    expect(result.messages.map((message) => message.id)).toEqual(["m1"]);
    const [queryCall, getCall] = parseJmapRequest(
      fetcher.mock.calls[0][1],
    ).methodCalls;
    expect(queryCall[1].filter).toEqual(filter);
    expect(queryCall[1]).toMatchObject({
      position: 40,
      limit: 40,
      calculateTotal: true,
    });
    expect(getCall[1]).toMatchObject({
      fetchTextBodyValues: true,
      fetchHTMLBodyValues: true,
      fetchAllBodyValues: true,
    });
    expect(getCall[1]["#ids"]).toEqual({
      resultOf: "q1",
      name: "Email/query",
      path: "/ids",
    });
  });

  it("splits oversized search results without losing body fields or query order", async () => {
    const fetcher = jest.fn(async (_url: string, init?: RequestInit) => {
      const calls = parseJmapRequest(init).methodCalls;
      expect(calls).toHaveLength(1);
      const [method, args, id] = calls[0];
      if (method === "Email/query") {
        return jsonOk({ methodResponses: [[method, { ids: ["b", "a", "c"], total: 9 }, id]] });
      }
      expect(args).toMatchObject({ fetchTextBodyValues: true, fetchHTMLBodyValues: true, fetchAllBodyValues: true });
      const ids: string[] = args.ids;
      expect(ids.length).toBeLessThanOrEqual(2);
      return jsonOk({ methodResponses: [[method, { list: ids.reverse().map((id) => ({ id })) }, id]] });
    });
    const client = createClient(fetcher);
    client.setMailServerPolicy(resolveMailServerPolicy({ jmapSettings: { getMaxResults: 2 } }));
    const page = await client.searchMailboxMessagesWithFilter(session, "inbox", { hasAttachment: true }, 3);
    expect(page.total).toBe(9);
    expect(page.messages.map((message) => message.id)).toEqual(["b", "a", "c"]);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("loads mailbox pages as metadata rows without reading message bodies", async () => {
    const fetcher = jest.fn(async (_url: string, _init?: RequestInit) =>
      jsonOk({
        methodResponses: [
          ["Email/query", { ids: [], total: 0 }, "q1"],
          ["Email/get", { list: [] }, "g1"],
        ],
      }),
    );
    await createClient(fetcher).getMailboxMessages(session, "inbox", {
      position: 0,
    });

    const get = parseJmapRequest(fetcher.mock.calls[0][1]).methodCalls[1][1];
    expect(get.properties).toEqual(
      expect.arrayContaining(["preview", "bodyStructure", "threadId"]),
    );
    expect(get.properties).not.toContain("bodyValues");
    expect(get).not.toHaveProperty("fetchAllBodyValues");
    expect(get).not.toHaveProperty("fetchTextBodyValues");
  });

  it("indexes only lightweight fields and preserves mailbox query state", async () => {
    const fetcher = jest.fn(async (_url: string, _init?: RequestInit) => {
      return jsonOk({
        methodResponses: [
          ["Email/query", { ids: ["m1"], total: 3, queryState: "q" }, "q1"],
          ["Email/get", { list: [{ id: "m1" }] }, "g1"],
        ],
      });
    });
    const result = await createClient(fetcher).getMailboxMessagesForIndex(session, "inbox");
    expect(result).toEqual({ messages: [{ id: "m1" }], total: 3, hasMore: true, queryState: "q" });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const get = parseJmapRequest(fetcher.mock.calls[0][1]).methodCalls[1][1];
    expect(get.properties).toContain("preview");
    expect(get.properties).not.toContain("bodyStructure");
    expect(get.properties).not.toContain("bodyValues");
    expect(get).not.toHaveProperty("fetchAllBodyValues");
  });

  it("loads thread messages as rows and opened messages with bodies", async () => {
    const fetcher = jest.fn(async (_url: string, _init?: RequestInit) =>
      jsonOk({ methodResponses: [["Email/get", { list: [] }, "c1"]] }),
    );
    const client = createClient(fetcher);
    await client.getMessagesByIds(session, ["m1"], { view: "row" });
    await client.getMessagesByIds(session, ["m1"]);

    const rowGet = parseJmapRequest(fetcher.mock.calls[0][1]).methodCalls[0][1];
    const detailGet = parseJmapRequest(fetcher.mock.calls[1][1])
      .methodCalls[0][1];
    expect(rowGet.properties).not.toContain("bodyValues");
    expect(rowGet).not.toHaveProperty("fetchAllBodyValues");
    expect(detailGet.properties).toContain("bodyValues");
    expect(detailGet.properties).toContain("header:Auto-Submitted:asText");
    expect(detailGet).toMatchObject({ fetchAllBodyValues: true });
  });

  it("sets a label for all selected messages in one request", async () => {
    const fetcher = jest.fn(async (_url: string, _init?: RequestInit) =>
      jsonOk({ methodResponses: [["Email/set", { updated: { m1: null, m2: null } }, "c1"]] }),
    );
    await createClient(fetcher).bulkSetKeyword(session, ["m1", "m2"], "label:work", true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(parseJmapRequest(fetcher.mock.calls[0][1]).methodCalls[0][1].update).toEqual({
      m1: { "keywords/label:work": true },
      m2: { "keywords/label:work": true },
    });
  });

  it("respects the advertised maximum number of objects in a keyword update", async () => {
    const fetcher = jest.fn(async (_url: string, _init?: RequestInit) =>
      jsonOk({ methodResponses: [["Email/set", {}, "c1"]] }),
    );
    await createClient(fetcher).bulkSetKeyword({
      ...session, capabilities: { "urn:ietf:params:jmap:core": { maxObjectsInSet: 2 } },
    }, ["a", "b", "c"], "$flagged", false);
    expect(fetcher.mock.calls.map(([, init]) => parseJmapRequest(init).methodCalls[0][1].update)).toEqual([
      { a: { "keywords/$flagged": null }, b: { "keywords/$flagged": null } },
      { c: { "keywords/$flagged": null } },
    ]);
  });

  it.each([true, false])("respects the write limit when setting read state to %s", async (read) => {
    const fetcher = jest.fn(async (_url: string, _init?: RequestInit) =>
      jsonOk({ methodResponses: [["Email/set", {}, "c1"]] }),
    );
    const client = createClient(fetcher);
    const limited = { ...session, capabilities: { "urn:ietf:params:jmap:core": { maxObjectsInSet: 1 } } };
    if (read) await client.bulkMarkAsRead(limited, ["a", "b"]);
    else await client.bulkMarkAsUnread(limited, ["a", "b"]);
    expect(fetcher.mock.calls.map(([, init]) => parseJmapRequest(init).methodCalls[0][1].update)).toEqual([
      { a: { "keywords/$seen": read || null } },
      { b: { "keywords/$seen": read || null } },
    ]);
  });

  it("waits for other keyword writes before reporting a partial failure", async () => {
    const order: string[] = [];
    const fetcher = jest.fn(async (_url: string, init?: RequestInit) => {
      const update = parseJmapRequest(init).methodCalls[0][1].update;
      if ("a" in update) {
        return jsonOk({ methodResponses: [["Email/set", { notUpdated: { a: { type: "forbidden" } } }, "c1"]] });
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      order.push("saved");
      return jsonOk({ methodResponses: [["Email/set", { updated: { b: null } }, "c1"]] });
    });
    const write = createClient(fetcher).bulkSetKeyword({
      ...session, capabilities: { "urn:ietf:params:jmap:core": { maxObjectsInSet: 1 } },
    }, ["a", "b"], "$flagged", true);
    await expect(write).rejects.toThrow();
    expect(order).toEqual(["saved"]);
  });

  it("requests totals and index fields together beyond the first page", async () => {
    const fetcher = jest.fn(async (_url: string, init?: RequestInit) => {
      const [[, query], get] = parseJmapRequest(init).methodCalls;
      expect(query).toMatchObject({ filter: { inMailbox: "inbox" }, position: 100, limit: 100, calculateTotal: true });
      expect(get).toMatchObject(["Email/get", { "#ids": { resultOf: "q1", path: "/ids" } }, "g1"]);
      return jsonOk({ methodResponses: [
        ["Email/query", { ids: ["older"], total: 101 }, "q1"],
        ["Email/get", { list: [{ id: "older" }] }, "g1"],
      ] });
    });
    await expect(createClient(fetcher).getMailboxMessagesForIndex(session, "inbox", {
      position: 100, limit: 100,
    })).resolves.toEqual({ messages: [{ id: "older" }], total: 101, hasMore: false });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("loads threads in one request unless the result is too large (%s)", async (tooLarge) => {
    const fetcher = jest.fn(async (_url: string, init?: RequestInit) => {
      const [method] = parseJmapRequest(init).methodCalls[0];
      const emails = ["Email/get", { list: [{ id: "m3" }, { id: "m1" }, { id: "m2" }] }, "g1"];
      return jsonOk({
        methodResponses: method === "Thread/get"
          ? [
              ["Thread/get", { list: [
                { id: "t1", emailIds: ["m1", "m2"] },
                { id: "t2", emailIds: ["m3", "gone"] },
              ] }, "c1"],
              tooLarge ? ["error", { type: "requestTooLarge" }, "g1"] : emails,
            ]
          : [emails],
      });
    });

    const threads = await createClient(fetcher).getThreadsMessages(session, [
      "t1",
      "t2",
    ]);

    expect(fetcher).toHaveBeenCalledTimes(tooLarge ? 2 : 1);
    const calls = parseJmapRequest(fetcher.mock.calls[0][1]).methodCalls;
    expect(calls[0][1]).toEqual({ accountId: "acc1", ids: ["t1", "t2"] });
    expect(calls[1][1]["#ids"]).toEqual({ resultOf: "c1", name: "Thread/get", path: "/list/*/emailIds" });
    if (tooLarge) {
      expect(parseJmapRequest(fetcher.mock.calls[1][1]).methodCalls[0][1].ids)
        .toEqual(["m1", "m2", "m3", "gone"]);
    }
    expect(threads.get("t1")?.map((message) => message.id)).toEqual([
      "m1",
      "m2",
    ]);
    expect(threads.get("t2")?.map((message) => message.id)).toEqual(["m3"]);
  });

  it("limits both thread ids and method calls when prefetching conversations", async () => {
    const fetcher = jest.fn(async (_url: string, init?: RequestInit) => {
      const calls = parseJmapRequest(init).methodCalls;
      expect(calls).toHaveLength(1);
      const [[method, args, id]] = calls;
      expect(args.ids).toHaveLength(1);
      const [item] = args.ids;
      const list = method === "Thread/get"
        ? [{ id: item, emailIds: [`m-${item}`] }]
        : [{ id: item }];
      return jsonOk({ methodResponses: [[method, { list }, id]] });
    });
    const client = createClient(fetcher);
    client.setMailServerPolicy(resolveMailServerPolicy({ jmapSettings: { maxMethodCalls: 1, getMaxResults: 1 } }));
    const rows = await client.getThreadsMessages(session, ["t1", "t2"]);
    expect(rows.get("t1")).toEqual([{ id: "m-t1" }]);
    expect(rows.get("t2")).toEqual([{ id: "m-t2" }]);
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it("skips the network for an empty thread list", async () => {
    const fetcher = jest.fn(async (_url: string, _init?: RequestInit) =>
      jsonOk({ methodResponses: [] }),
    );

    const threads = await createClient(fetcher).getThreadsMessages(session, []);

    expect(threads.size).toBe(0);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("StalwartJmapClient parallel chunked requests", () => {
  const session: JmapSession = {
    apiUrl: "http://localhost:4001/api/mail/jmap/",
    accounts: { acc1: { name: "alice@solace.onl" } },
    primaryAccounts: { "urn:ietf:params:jmap:mail": "acc1" },
  };

  function createClient(
    fetcher: jest.MockedFunction<
      (url: string, init?: RequestInit) => Promise<Response>
    >,
  ) {
    return new StalwartJmapClient({
      baseUrl: "http://localhost:4001/api/mail/jmap",
      getAccessToken: async () => "mail-access-token",
      fetcher,
    });
  }

  function trackConcurrency() {
    let inFlight = 0;
    let peak = 0;
    return {
      async run<T>(work: () => T): Promise<T> {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 0));
        inFlight -= 1;
        return work();
      },
      getPeak: () => peak,
    };
  }

  it("fetches message chunks in parallel and keeps result order", async () => {
    const tracker = trackConcurrency();
    const fetcher = jest.fn(async (_url: string, init?: RequestInit) =>
      tracker.run(() => {
        const ids = (parseJmapRequest(init).methodCalls[0][1].ids ??
          []) as string[];
        return jsonOk({
          methodResponses: [
            ["Email/get", { list: ids.map((id) => ({ id })) }, "c1"],
          ],
        });
      }),
    );
    const client = createClient(fetcher);
    client.setMailServerPolicy(
      resolveMailServerPolicy({ jmapSettings: { getMaxResults: 2 } }),
    );

    const messages = await client.getMessagesByIds(session, [
      "m1",
      "m2",
      "m3",
      "m4",
    ]);

    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(tracker.getPeak()).toBe(2);
    expect(messages.map((message) => message.id)).toEqual([
      "m1",
      "m2",
      "m3",
      "m4",
    ]);
  });

  it("splits independent method calls into parallel requests", async () => {
    const tracker = trackConcurrency();
    const fetcher = jest.fn(async (_url: string, init?: RequestInit) =>
      tracker.run(() => {
        const method = parseJmapRequest(init).methodCalls[0][0];
        return jsonOk({
          methodResponses: [
            [
              method,
              {
                list:
                  method === "x:Email/get"
                    ? [{ getMaxResults: 50 }]
                    : [{ maxMethodCalls: 16 }],
              },
              "c1",
            ],
          ],
        });
      }),
    );
    const client = createClient(fetcher);
    client.setMailServerPolicy(
      resolveMailServerPolicy({ jmapSettings: { maxMethodCalls: 1 } }),
    );

    const singletons = await client.getStalwartPolicySingletons(session);

    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(tracker.getPeak()).toBe(2);
    expect(singletons.emailSettings).toEqual({ getMaxResults: 50 });
    expect(singletons.jmapSettings).toEqual({ maxMethodCalls: 16 });
  });
});

describe("send retries across client rebuilds", () => {
  const session: JmapSession = { apiUrl: "http://localhost:4001/api/mail/jmap/", accounts: { "runtime-account": {} }, primaryAccounts: { "urn:ietf:params:jmap:mail": "runtime-account" } };
  const input = { sendScope: "random-compose-session", draftsMailboxId: "drafts", sentMailboxId: "sent", fromEmail: "owner@solace.test", to: ["other@solace.test"], subject: "Runtime rebuild", textBody: "", identityId: "identity", pgpMimeCiphertext: { blobId: "sealed-body", size: 50 }, sentCopyCiphertext: null };

  it("waits for a successful read when the mail store was offline before submission", async () => {
    const calls: string[] = [];
    const fetcher = jest.fn(async (_url: string, init?: RequestInit) => {
      const { methodCalls } = parseJmapRequest(init);
      const method = methodCalls[0]?.[0] ?? "";
      calls.push(method);
      if (calls.length === 1) throw new TypeError("Network request failed");
      if (method === "x:AccountSettings/get") return jsonOk({ methodResponses: [[method, { list: [{}] }, "c1"]] });
      return jsonOk({ methodResponses: [["Email/set", { created: { draft1: { id: "sent" } } }, "c1"], ["EmailSubmission/set", { created: { s1: { id: "receipt" } } }, "c2"]] });
    });
    const recovery = createMailSendRecovery(() => true, jest.fn(), (wake) => {
      queueMicrotask(wake);
      return jest.fn();
    });
    const client = new StalwartJmapClient({ baseUrl: "https://mail.solace.test", accessToken: "synthetic-token", fetcher });
    client.setMailServerPolicy(resolveMailServerPolicy({}));
    reportReachability("mail", false);
    await expect(client.sendMessage(session, { ...input, recovery })).resolves.toMatchObject({ submissionId: "receipt" });
    expect(calls).toEqual(["x:AccountSettings/get", "x:AccountSettings/get", "Email/set"]);
  });

  it("reconciles the same pending send after recreating the JMAP client", async () => {
    let submissions = 0;
    let messageId: unknown;
    let submissionToken: unknown;
    const fetcher = jest.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { methodCalls: [string, Record<string, unknown>, string][] };
      const first = body.methodCalls[0];
      if (!first) throw new Error("Missing method");
      const [method, params, id] = first;
      if (method === "Email/set") {
        submissions += 1;
        const create = params.create as { draft1: { messageId: unknown } };
        messageId = create.draft1.messageId;
        const submission = body.methodCalls[1]?.[1].create as { s1: { envelope: { mailFrom: { parameters: { ENVID: unknown } } } } };
        submissionToken = submission.s1.envelope.mailFrom.parameters.ENVID;
        throw new Error("Lost response after acceptance");
      }
      const result = method === "Email/query" ? { ids: ["original"], total: 1, position: 0 }
        : method === "Email/get" ? { list: [{ id: "original", threadId: "thread", messageId }] }
        : method === "EmailSubmission/query" ? { ids: ["receipt"], total: 1, position: 0 }
        : { list: [{ id: "receipt", emailId: "original", undoStatus: "final", envelope: { mailFrom: { parameters: { ENVID: submissionToken } } } }] };
      return new Response(JSON.stringify({ methodResponses: [[method, result, id]] }));
    });
    const build = () => {
      const client = new StalwartJmapClient({ baseUrl: "http://localhost:4001/api/mail/jmap", accessToken: "synthetic-token", fetcher });
      client.setMailServerPolicy(resolveMailServerPolicy({}));
      return client;
    };
    await expect(build().sendMessage(session, input)).rejects.toThrow("couldn't confirm whether");
    await expect(build().sendMessage(session, input)).resolves.toEqual({ emailId: "original", threadId: "thread", submissionId: "receipt" });
    expect(submissions).toBe(1);
  });

  it.each([401, 429])("allows explicit retry after HTTP %s without an automatic submission retry", async (status) => {
    let requests = 0;
    const fetcher = jest.fn(async () => {
      requests += 1;
      if (requests === 1) return new Response("Request rejected", { status });
      return new Response(JSON.stringify({ methodResponses: [["Email/set", { created: { draft1: { id: "sent" } } }, "c1"], ["EmailSubmission/set", { created: { s1: { id: "receipt" } } }, "c2"]] }));
    });
    const client = new StalwartJmapClient({ baseUrl: "http://localhost:4001/api/mail/jmap", accessToken: "synthetic-token", fetcher });
    client.setMailServerPolicy(resolveMailServerPolicy({}));
    await expect(client.sendMessage(session, input)).rejects.toThrow();
    expect(requests).toBe(1);
    await expect(client.sendMessage(session, input)).resolves.toMatchObject({ submissionId: "receipt" });
    expect(requests).toBe(2);
  });
});

describe("native upload lifecycle fence", () => {
  it("does not upload bytes when the vault changes during authorization", async () => {
    let current = true;
    let releaseToken: ((token: string) => void) | undefined;
    let markStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const fetcher = jest.fn(async () => jsonOk({ blobId: "unexpected", size: 1 }));
    const client = new StalwartJmapClient({ baseUrl: "http://localhost:4001/api/mail/jmap", getAccessToken: async () => {
      markStarted?.();
      return new Promise<string>((resolve) => { releaseToken = resolve; });
    }, fetcher });
    const session: JmapSession = { apiUrl: "http://localhost:4001/api/mail/jmap/", uploadUrl: "http://localhost:4001/api/mail/upload/{accountId}/", accounts: { owner: {} }, primaryAccounts: { "urn:ietf:params:jmap:mail": "owner" } };
    const upload = client.uploadBlob(session, new Uint8Array([1]), "message/rfc822", () => current);
    await started;
    current = false;
    releaseToken?.("synthetic-token");
    await expect(upload).rejects.toThrow("unlocked mailbox changed");
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("discarded compose authorization", () => {
  it("lets an already-authorized command finish and refuses new sends on its discarded scope", async () => {
    let releaseToken: ((token: string) => void) | undefined;
    let markStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const fetcher = jest.fn(async () => new Response(JSON.stringify({ methodResponses: [["Email/set", { created: { draft1: { id: "sent" } } }, "c1"], ["EmailSubmission/set", { created: { s1: { id: "accepted" } } }, "c2"]] })));
    const client = new StalwartJmapClient({ baseUrl: "http://localhost:4001/api/mail/jmap", getAccessToken: async () => {
      markStarted?.();
      return new Promise<string>((resolve) => { releaseToken = resolve; });
    }, fetcher });
    client.setMailServerPolicy(resolveMailServerPolicy({}));
    const session: JmapSession = { apiUrl: "http://localhost:4001/api/mail/jmap/", accounts: { owner: {} }, primaryAccounts: { "urn:ietf:params:jmap:mail": "owner" } };
    const input = { sendScope: "discard-pending-session", draftsMailboxId: "drafts", fromEmail: "owner@solace.test", to: ["other@solace.test"], subject: "Discard", textBody: "", pgpMimeCiphertext: { blobId: "sealed", size: 50 }, identityId: "identity", sentCopyCiphertext: null };
    const pending = client.sendMessage(session, input);
    await started;
    discardMailSendAttempt(input.sendScope);
    releaseToken?.("synthetic-token");
    await expect(pending).resolves.toMatchObject({ submissionId: "accepted" });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(client.sendMessage(session, input)).rejects.toThrow("finished");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
