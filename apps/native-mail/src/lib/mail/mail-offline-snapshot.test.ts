import { QueryClient } from "@tanstack/react-query";
import * as calendarCore from "@workspace/calendar-core";
import {
  getMailDraftSizeError,
  limitMailDisplayContent,
  MAX_MAIL_DISPLAY_CHARACTERS,
} from "@workspace/calendar-core/mail-mime-limits";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import type { MailRuntime } from "./mail-runtime";
import type { MailboxMessagesInfiniteData } from "./mail-message-cache";
import {
  captureMailOfflineSnapshot,
  compactOfflineMessage,
  hasIncompleteBody,
  hydrateMailOfflineSnapshot,
  isMailOfflineSnapshot,
  isMailOfflineSnapshotKey,
  subscribeToSnapshotChanges,
} from "./mail-offline-snapshot";
import type { MailDecryptResult } from "./mail-crypto";
import type { JmapEmailMessage } from "./types";

jest.mock("@workspace/calendar-core", () => ({
  ...jest.requireActual("@workspace/calendar-core"),
  __esModule: true,
  MAIL_KEY_CONTINUITY_ENABLED: false,
}));

const continuityFlag: { MAIL_KEY_CONTINUITY_ENABLED: boolean } = calendarCore;

afterEach(() => jest.restoreAllMocks());

jest.mock("./mail-api", () => ({
  createServerMailTokenManager: jest.fn(() => ({
    getAccessToken: jest.fn(async () => "token"),
  })),
  mailFetch: jest.fn(),
}));
jest.mock("@workspace/native-core/lib/api", () => ({ mailApiService: {} }));

function message(id: string, body = "hello"): JmapEmailMessage {
  return {
    id,
    threadId: `t-${id}`,
    mailboxIds: { inbox: true },
    receivedAt: "2026-09-01T10:00:00Z",
    textBody: [{ partId: "1" }],
    bodyValues: { "1": { value: body } },
  };
}

function listData(messages: JmapEmailMessage[], total = messages.length) {
  return {
    pages: [{ messages, total, position: 0 }],
    pageParams: [0],
  } satisfies MailboxMessagesInfiniteData;
}

function runtime(): MailRuntime {
  return {
    config: {
      defaultDomain: "solace.onl",
      discoveryBaseUrl: "https://mail.solace.onl",
      signupEnabled: true,
      oauth: { mailTokenEndpoint: "https://api.solace.onl/token" },
    } as MailRuntime["config"],
    client: {} as MailRuntime["client"],
    session: {
      accounts: { acc: {} },
      primaryAccounts: { "urn:ietf:params:jmap:mail": "acc" },
      apiUrl: "https://mail.solace.onl/jmap/",
    },
    accountId: "acc",
    mailboxes: [{ id: "inbox", name: "Inbox", role: "inbox" }],
    identities: [{ id: "i1", email: "alice@solace.onl" }],
    pickerIdentities: [],
    encryptedAtRest: false,
    mailServerPolicy: calendarCore.resolveMailServerPolicy({}),
  };
}

function seededClient() {
  const queryClient = new QueryClient();
  queryClient.setQueryData(QUERY_KEYS.mailAccount(), {
    email: "alice@solace.onl",
    displayName: "Alice",
    provisioned: true,
  });
  queryClient.setQueryData(QUERY_KEYS.mailRuntime(), runtime());
  return queryClient;
}

describe("captureMailOfflineSnapshot", () => {
  it("returns null until a provisioned mailbox is connected", () => {
    expect(
      captureMailOfflineSnapshot(new QueryClient(), {
        userId: "u1",
        emailState: null,
      }),
    ).toBeNull();
  });

  it("saves mailbox lists and threads but never search results or the live client", () => {
    const queryClient = seededClient();
    queryClient.setQueryData(
      QUERY_KEYS.mailMessages("inbox"),
      listData([message("a"), message("b")], 40),
    );
    queryClient.setQueryData(
      QUERY_KEYS.mailSearchMessages("inbox", 1),
      listData([message("secret-search-hit")]),
    );
    queryClient.setQueryData(QUERY_KEYS.mailThread("t-a"), [message("a")]);
    queryClient.setQueryData(QUERY_KEYS.mailThread("t-older"), [
      message("older"),
    ]);

    const snapshot = captureMailOfflineSnapshot(queryClient, {
      userId: "u1",
      emailState: "s1",
      now: 1000,
    });

    expect(snapshot?.lists).toEqual([
      { mailboxId: "inbox", total: 40, messages: [message("a"), message("b")] },
    ]);
    expect(snapshot?.threads).toEqual([
      { threadId: "t-a", messages: [message("a")] },
    ]);
    expect(snapshot?.emailState).toBe("s1");
    expect(snapshot?.runtime).not.toHaveProperty("client");
    expect(JSON.stringify(snapshot)).not.toContain("secret-search-hit");
  });

  it("discards the sync baseline while a change is not stored on the server yet", () => {
    const queryClient = seededClient();
    queryClient.setQueryData(QUERY_KEYS.mailMessages("inbox"), listData([message("a")]));
    void queryClient
      .getMutationCache()
      .build(queryClient, { mutationFn: () => new Promise(() => undefined) })
      .execute(undefined);

    const snapshot = captureMailOfflineSnapshot(queryClient, { userId: "u1", emailState: "s1" });

    expect(snapshot?.lists).toHaveLength(1);
    expect(snapshot?.emailState).toBeNull();
  });

  it("keeps invalidated lists offline but discards the sync baseline", async () => {
    const queryClient = seededClient();
    queryClient.setQueryData(
      QUERY_KEYS.mailMessages("inbox"),
      listData([message("a")]),
    );
    queryClient.setQueryData(
      QUERY_KEYS.mailMessages("archive"),
      listData([message("b")]),
    );
    await queryClient.invalidateQueries({
      queryKey: QUERY_KEYS.mailMessages("archive"),
      refetchType: "none",
    });

    const snapshot = captureMailOfflineSnapshot(queryClient, {
      userId: "u1",
      emailState: "s1",
    });

    expect(snapshot?.lists.map((list) => list.mailboxId).sort()).toEqual([
      "archive",
      "inbox",
    ]);
    expect(snapshot?.emailState).toBeNull();
  });

  it("keeps cached mail after a failed refetch and restores it stale", async () => {
    const queryClient = seededClient();
    const key = QUERY_KEYS.mailMessages("inbox");
    queryClient.setQueryData(key, listData([message("a")]));
    await expect(
      queryClient.fetchQuery({
        queryKey: key,
        queryFn: async () => {
          throw new Error("Offline");
        },
        retry: false,
      }),
    ).rejects.toThrow("Offline");

    const snapshot = captureMailOfflineSnapshot(queryClient, {
      userId: "u1",
      emailState: "s2",
    });
    if (!snapshot) throw new Error("expected a snapshot");
    expect(snapshot.lists[0]?.messages).toEqual([message("a")]);
    expect(snapshot.emailState).toBeNull();
    const restored = new QueryClient();
    hydrateMailOfflineSnapshot(restored, snapshot);
    expect(restored.getQueryData(key)).toEqual(listData([message("a")]));
    expect(restored.getQueryState(key)?.dataUpdatedAt).toBe(0);
  });

  it("keeps invalidated thread siblings and requires a full reconciliation", async () => {
    const queryClient = seededClient();
    queryClient.setQueryData(
      QUERY_KEYS.mailMessages("inbox"),
      listData([message("a")]),
    );
    queryClient.setQueryData(QUERY_KEYS.mailThread("t-a"), [
      message("a"),
      message("b"),
    ]);
    await queryClient.invalidateQueries({
      queryKey: QUERY_KEYS.mailThread("t-a"),
      refetchType: "none",
    });

    const snapshot = captureMailOfflineSnapshot(queryClient, {
      userId: "u1",
      emailState: "s2",
    });
    expect(snapshot?.threads[0]?.messages).toHaveLength(2);
    expect(snapshot?.emailState).toBeNull();
  });

  it("attaches loaded bodies to body-less rows of saved messages only", () => {
    const queryClient = seededClient();
    const { bodyValues: _bodies, ...row } = message("a");
    const { bodyValues: _other, ...otherRow } = message("b");
    queryClient.setQueryData(
      QUERY_KEYS.mailMessages("inbox"),
      listData([{ ...row, keywords: { $seen: true } }, otherRow]),
    );
    queryClient.setQueryData(
      QUERY_KEYS.mailMessage("a"),
      { ...message("a", "opened"), keywords: { stale: true }, "header:X-Original-To:asAddresses:all": [[{ email: "masked@solace.test" }]] },
    );
    queryClient.setQueryData(
      QUERY_KEYS.mailMessage("removed"),
      message("removed", "gone"),
    );

    const snapshot = captureMailOfflineSnapshot(queryClient, {
      userId: "u1",
      emailState: null,
    });

    expect(snapshot?.lists[0]?.messages[0]?.bodyValues?.["1"]?.value).toBe(
      "opened",
    );
    // A reply from the restored copy still knows which address the mail came in at.
    expect(snapshot?.lists[0]?.messages[0]?.["header:X-Original-To:asAddresses:all"]).toEqual([[{ email: "masked@solace.test" }]]);
    expect(snapshot?.lists[0]?.messages[0]?.keywords).toEqual({ $seen: true });
    expect(snapshot?.lists[0]?.messages[1]?.bodyValues).toBeUndefined();
    expect(JSON.stringify(snapshot)).not.toContain("gone");
  });

  it("caps each list to one page", () => {
    const queryClient = seededClient();
    const many = Array.from({ length: 80 }, (_, index) => message(`m${index}`));
    queryClient.setQueryData(
      QUERY_KEYS.mailMessages("inbox"),
      listData(many, 80),
    );

    const snapshot = captureMailOfflineSnapshot(queryClient, {
      userId: "u1",
      emailState: null,
    });

    expect(snapshot?.lists[0]?.messages).toHaveLength(30);
    expect(snapshot?.lists[0]?.total).toBe(80);
  });
});

describe("compactOfflineMessage", () => {
  it("truncates oversized plaintext bodies and flags them", () => {
    const compacted = compactOfflineMessage(message("a", "x".repeat(20_000)));
    expect(compacted.bodyValues?.["1"]?.value).toHaveLength(16_000);
    expect(hasIncompleteBody(compacted)).toBe(true);
  });

  it("leaves small bodies untouched", () => {
    const original = message("a");
    expect(compactOfflineMessage(original)).toBe(original);
    expect(hasIncompleteBody(original)).toBe(false);
  });

  it("treats a row copy without body values as incomplete", () => {
    const { bodyValues: _bodyValues, ...row } = message("a");
    expect(hasIncompleteBody(row)).toBe(true);
  });

  it("keeps PGP ciphertext whole so previews can still decrypt", () => {
    const armored = `-----BEGIN PGP MESSAGE-----\n\n${"A".repeat(20_000)}\n-----END PGP MESSAGE-----`;
    const original = message("a", armored);
    expect(compactOfflineMessage(original)).toBe(original);
  });
});

describe("hydrateMailOfflineSnapshot", () => {
  function snapshot() {
    const snap = captureMailOfflineSnapshot(
      (() => {
        const queryClient = seededClient();
        queryClient.setQueryData(
          QUERY_KEYS.mailMessages("inbox"),
          listData([message("a")], 12),
        );
        return queryClient;
      })(),
      { userId: "u1", emailState: "s1", now: 5_000 },
    );
    if (!snap) throw new Error("expected a snapshot");
    return snap;
  }

  it("seeds account, a working runtime, and first-page list data", () => {
    const queryClient = new QueryClient();
    hydrateMailOfflineSnapshot(queryClient, snapshot(), 9_000);

    const restored = queryClient.getQueryData<MailRuntime>(
      QUERY_KEYS.mailRuntime(),
    );
    expect(restored?.accountId).toBe("acc");
    expect(typeof restored?.client.getEmailChanges).toBe("function");
    expect(restored?.pickerIdentities).toEqual([
      { id: "i1", email: "alice@solace.onl" },
    ]);
    expect(queryClient.getQueryData(QUERY_KEYS.mailMessages("inbox"))).toEqual(
      listData([message("a")], 12),
    );
    // Runtime keeps its saved age so the normal stale time rebuilds it in the background.
    expect(
      queryClient.getQueryState(QUERY_KEYS.mailRuntime())?.dataUpdatedAt,
    ).toBe(5_000);
    expect(
      queryClient.getQueryState(QUERY_KEYS.mailMessages("inbox"))
        ?.dataUpdatedAt,
    ).toBe(9_000);
  });

  it("never overwrites data that is already live", () => {
    const queryClient = new QueryClient();
    const live = listData([message("live")]);
    queryClient.setQueryData(QUERY_KEYS.mailMessages("inbox"), live);

    hydrateMailOfflineSnapshot(queryClient, snapshot());

    expect(queryClient.getQueryData(QUERY_KEYS.mailMessages("inbox"))).toBe(
      live,
    );
  });

  it("retains restored reader bodies when a background refresh replaces the list rows", () => {
    const queryClient = new QueryClient();
    hydrateMailOfflineSnapshot(queryClient, snapshot(), 9_000);
    const { bodyValues: _bodyValues, ...row } = message("a");
    queryClient.setQueryData(QUERY_KEYS.mailMessages("inbox"), listData([row]));

    const resaved = captureMailOfflineSnapshot(queryClient, {
      userId: "u1",
      emailState: "s2",
    });

    expect(resaved?.lists[0]?.messages[0]?.bodyValues).toEqual(
      message("a").bodyValues,
    );
    expect(queryClient.getQueryData(QUERY_KEYS.mailMessage("a"))).toEqual(
      message("a"),
    );
  });

  it("restores complete thread bodies without treating missing or capped bodies as reader data", () => {
    const queryClient = new QueryClient();
    const saved = snapshot();
    const [inbox] = saved.lists;
    if (!inbox) throw new Error("expected an inbox snapshot");
    inbox.messages = [
      {
        ...message("a"),
        bodyValues: { "1": { value: "partial", isTruncated: true } },
      },
      { ...message("missing"), bodyValues: undefined },
    ];
    saved.threads = [{ threadId: "t-a", messages: [message("sibling")] }];

    hydrateMailOfflineSnapshot(queryClient, saved);

    expect(
      queryClient.getQueryData(QUERY_KEYS.mailMessage("a")),
    ).toBeUndefined();
    expect(
      queryClient.getQueryData(QUERY_KEYS.mailMessage("missing")),
    ).toBeUndefined();
    expect(queryClient.getQueryData(QUERY_KEYS.mailMessage("sibling"))).toEqual(
      message("sibling"),
    );
  });

  it("keeps a live reader detail when restoring an older body", () => {
    const queryClient = new QueryClient();
    const live = message("a", "current body");
    queryClient.setQueryData(QUERY_KEYS.mailMessage("a"), live);

    hydrateMailOfflineSnapshot(queryClient, snapshot());

    expect(queryClient.getQueryData(QUERY_KEYS.mailMessage("a"))).toBe(live);
  });
});

describe("snapshot guards", () => {
  it("rejects other versions and malformed payloads", () => {
    const valid = captureMailOfflineSnapshot(seededClient(), {
      userId: "u1",
      emailState: null,
    });
    expect(isMailOfflineSnapshot(valid)).toBe(true);
    expect(isMailOfflineSnapshot({ ...valid, version: 1 })).toBe(false);
    expect(isMailOfflineSnapshot({ ...valid, version: 4 })).toBe(false);
    expect(isMailOfflineSnapshot({ ...valid, lists: [{}] })).toBe(false);
    expect(
      isMailOfflineSnapshot({ ...valid, decrypted: [{ messageId: "a" }] }),
    ).toBe(false);
    expect(isMailOfflineSnapshot(null)).toBe(false);
  });

  it("only watches keys that feed the snapshot", () => {
    expect(isMailOfflineSnapshotKey(QUERY_KEYS.mailMessages("inbox"))).toBe(
      true,
    );
    expect(isMailOfflineSnapshotKey(QUERY_KEYS.mailRuntime())).toBe(true);
    expect(isMailOfflineSnapshotKey(QUERY_KEYS.mailDecrypted("a"))).toBe(true);
    expect(isMailOfflineSnapshotKey(QUERY_KEYS.mailLabels())).toBe(true);
    expect(
      isMailOfflineSnapshotKey(QUERY_KEYS.mailSearchMessages("inbox", 1)),
    ).toBe(false);
    expect(isMailOfflineSnapshotKey(QUERY_KEYS.mailMessage("a"))).toBe(true);
  });
});

describe("decrypted content in the snapshot", () => {
  function decrypted(
    plaintext: string,
    extra: Partial<MailDecryptResult> = {},
  ) {
    return {
      plaintext,
      html: null,
      signatureVerificationState: "verified",
      hasVerifiedSignature: true,
      ...extra,
    } satisfies MailDecryptResult;
  }

  function clientWithInbox(ids: string[], type = "multipart/encrypted") {
    const queryClient = seededClient();
    queryClient.setQueryData(
      QUERY_KEYS.mailMessages("inbox"),
      listData(ids.map((id) => ({ ...message(id), bodyStructure: { type } }))),
    );
    return queryClient;
  }

  it("keeps decrypted bodies of saved messages and drops those of mail no longer listed", () => {
    const queryClient = clientWithInbox(["a"]);
    queryClient.setQueryData(
      QUERY_KEYS.mailDecrypted("a"),
      decrypted("Secret plan"),
    );
    queryClient.setQueryData(
      QUERY_KEYS.mailDecrypted("removed"),
      decrypted("Old secret"),
    );
    queryClient.setQueryData(QUERY_KEYS.mailLabels(), [
      { id: "l1", name: "Work", color: "blue" },
    ]);

    const snapshot = captureMailOfflineSnapshot(queryClient, {
      userId: "u1",
      emailState: "s1",
    });

    expect(snapshot?.decrypted).toEqual([
      { messageId: "a", result: decrypted("Secret plan"), partial: false },
    ]);
    expect(JSON.stringify(snapshot)).not.toContain("Old secret");
    expect(snapshot?.labels).toEqual([
      { id: "l1", name: "Work", color: "blue" },
    ]);
  });

  it("keeps the words of a body whose embedded pictures are too large to store", () => {
    const queryClient = clientWithInbox(["pictures", "small"]);
    const picture = (length: number) =>
      `<p>Before</p><img alt="Beach" src="data:image/png;base64,${"A".repeat(length)}"><p>After</p>`;
    queryClient.setQueryData(QUERY_KEYS.mailDecrypted("pictures"), decrypted("Before After", { html: picture(900_000) }));
    queryClient.setQueryData(QUERY_KEYS.mailDecrypted("small"), decrypted("Before After", { html: picture(400) }));

    const snapshot = captureMailOfflineSnapshot(queryClient, { userId: "u1", emailState: "s1" });

    expect(snapshot?.decrypted).toMatchObject([
      { messageId: "pictures", partial: false, result: { html: '<p>Before</p><img alt="Beach" src="cid:offline"><p>After</p>' } },
      { messageId: "small", partial: false, result: { html: picture(400) } },
    ]);
  });

  it("keeps a whole mail whose only extra part is an invitation, which is text", () => {
    const queryClient = clientWithInbox(["invited"]);
    const attachments = [{ name: "attachment", type: "text/calendar", content: "BEGIN:VCALENDAR", unlisted: true }];
    queryClient.setQueryData(QUERY_KEYS.mailDecrypted("invited"), decrypted("Trail walk", { attachments }));
    const snapshot = captureMailOfflineSnapshot(queryClient, { userId: "u1", emailState: "s1" });
    expect(snapshot?.decrypted).toMatchObject([{ messageId: "invited", partial: false, result: { plaintext: "Trail walk", attachments } }]);
  });

  it("never hides an unencrypted body saved in full behind the preview of its signature check", () => {
    const queryClient = clientWithInbox(["signed"], "multipart/signed");
    queryClient.setQueryData(
      QUERY_KEYS.mailDecrypted("signed"),
      decrypted("hello", { attachments: [{ name: "a.pdf", content: new Uint8Array([1, 2]) }] }),
    );
    const snapshot = captureMailOfflineSnapshot(queryClient, { userId: "u1", emailState: "s1" });
    expect(snapshot?.decrypted).toEqual([]);
    expect(snapshot?.lists[0]?.messages[0]?.bodyValues).toEqual({ "1": { value: "hello" } });
  });

  it("keeps only a preview for oversized bodies or ones carrying attachment bytes", () => {
    const queryClient = clientWithInbox(["big", "attached"]);
    queryClient.setQueryData(
      QUERY_KEYS.mailDecrypted("big"),
      decrypted(`Hello there ${"x".repeat(70_000)}`),
    );
    queryClient.setQueryData(
      QUERY_KEYS.mailDecrypted("attached"),
      decrypted("See attached", {
        attachments: [{ name: "a.pdf", content: new Uint8Array([1, 2]) }],
      }),
    );

    const snapshot = captureMailOfflineSnapshot(queryClient, {
      userId: "u1",
      emailState: "s1",
    });

    const big = snapshot?.decrypted.find((entry) => entry.messageId === "big");
    expect(big?.partial).toBe(true);
    expect(big?.result.plaintext).toMatch(/^Hello there/);
    expect(big?.result.plaintext?.length).toBeLessThanOrEqual(500);
    const attached = snapshot?.decrypted.find(
      (entry) => entry.messageId === "attached",
    );
    expect(attached).toEqual({
      messageId: "attached",
      partial: true,
      result: {
        plaintext: "See attached",
        html: null,
        signatureVerificationState: "verified",
        hasVerifiedSignature: true,
      },
    });
  });

  it("keeps a clipped body marked through save and restore, so it still shows its notice and cannot seed a draft", () => {
    const source = clientWithInbox(["clipped", "long"]);
    source.setQueryData(
      QUERY_KEYS.mailDecrypted("clipped"),
      decrypted("Text kept, HTML dropped", { truncated: true }),
    );
    source.setQueryData(
      QUERY_KEYS.mailDecrypted("long"),
      decrypted("z".repeat(MAX_MAIL_DISPLAY_CHARACTERS), { truncated: true }),
    );
    const stored: unknown = JSON.parse(
      JSON.stringify(
        captureMailOfflineSnapshot(source, { userId: "u1", emailState: "s1" }),
      ),
    );
    if (!isMailOfflineSnapshot(stored)) throw new Error("expected a snapshot");

    const queryClient = new QueryClient();
    hydrateMailOfflineSnapshot(queryClient, stored);

    const restored = queryClient.getQueryData<MailDecryptResult>(
      QUERY_KEYS.mailDecrypted("clipped"),
    );
    const content = {
      text: restored?.plaintext,
      html: restored?.html,
      truncated: restored?.truncated,
    };
    expect(restored?.truncated).toBe(true);
    expect(
      queryClient.getQueryState(QUERY_KEYS.mailDecrypted("clipped"))
        ?.isInvalidated,
    ).toBe(false);
    expect(limitMailDisplayContent(content).text).toBe(
      "Text kept, HTML dropped\n\nThis message is too large to show in full here.",
    );
    expect(getMailDraftSizeError(content)).toContain(
      "saved draft has not been changed",
    );
    // A body clipped at the read limit is too large to keep whole: only a stale preview is saved, so it decrypts again and regains its mark.
    expect(
      queryClient.getQueryState(QUERY_KEYS.mailDecrypted("long"))
        ?.isInvalidated,
    ).toBe(true);
    const resaved = captureMailOfflineSnapshot(queryClient, {
      userId: "u1",
      emailState: "s1",
    });
    expect(
      resaved?.decrypted.find((entry) => entry.messageId === "clipped")?.result
        .truncated,
    ).toBe(true);
  });

  it("hydrates full copies as fresh and partial copies as stale so they decrypt again when shown", () => {
    const source = clientWithInbox(["a", "big"]);
    source.setQueryData(
      QUERY_KEYS.mailDecrypted("a"),
      decrypted("Secret plan"),
    );
    source.setQueryData(
      QUERY_KEYS.mailDecrypted("big"),
      decrypted("y".repeat(70_000)),
    );
    const snap = captureMailOfflineSnapshot(source, {
      userId: "u1",
      emailState: "s1",
    });
    if (!snap) throw new Error("expected a snapshot");

    const queryClient = new QueryClient();
    hydrateMailOfflineSnapshot(queryClient, snap);

    expect(queryClient.getQueryData(QUERY_KEYS.mailDecrypted("a"))).toEqual({
      ...decrypted("Secret plan"),
    });
    expect(
      queryClient.getQueryState(QUERY_KEYS.mailDecrypted("a"))?.isInvalidated,
    ).toBe(false);
    expect(
      queryClient.getQueryState(QUERY_KEYS.mailDecrypted("big"))?.isInvalidated,
    ).toBe(true);

    // Saving again before the re-decrypt lands must not promote the preview to a full body.
    const resaved = captureMailOfflineSnapshot(queryClient, {
      userId: "u1",
      emailState: "s1",
    });
    expect(
      resaved?.decrypted.find((entry) => entry.messageId === "big")?.partial,
    ).toBe(true);
  });
});

it.each(["verified", "verified_previous"] as const)("rechecks restored sender history immediately while retaining the complete %s cached body", async (signatureVerificationState) => {
  jest.replaceProperty(continuityFlag, "MAIL_KEY_CONTINUITY_ENABLED", true);
  const source = seededClient();
  source.setQueryData(
    QUERY_KEYS.mailMessages("inbox"),
    listData([message("a")]),
  );
  source.setQueryData(QUERY_KEYS.mailDecrypted("a"), {
    plaintext: "Synthetic signed content",
    html: null,
    signatureVerificationState,
    hasVerifiedSignature: true,
    senderKeyTrustState: { kind: "pinned" },
  });
  const snapshot = captureMailOfflineSnapshot(source, {
    userId: "u1",
    emailState: "s1",
  });
  if (!snapshot) throw new Error("Expected a synthetic snapshot");
  const restored = new QueryClient();
  hydrateMailOfflineSnapshot(restored, snapshot);
  expect(restored.getQueryData(QUERY_KEYS.mailDecrypted("a"))).toMatchObject({
    signatureVerificationState,
    senderKeyTrustState: { kind: "unavailable", reason: "history" },
  });
  expect(captureMailOfflineSnapshot(restored, { userId: "u1", emailState: "s1" })?.decrypted[0]?.partial).toBe(false);
  const verify = jest.fn(async () => ({
    plaintext: "Synthetic signed content",
    hasVerifiedSignature: true,
    signatureVerificationState: "verified",
    senderKeyTrustState: { kind: "unpinned" },
  }));
  const result = await restored.fetchQuery({
    queryKey: QUERY_KEYS.mailDecrypted("a"),
    staleTime: 60_000,
    queryFn: verify,
  });
  expect(verify).toHaveBeenCalledTimes(1);
  expect(result.senderKeyTrustState.kind).toBe("unpinned");
  await expect(restored.fetchQuery({
    queryKey: QUERY_KEYS.mailDecrypted("a"),
    staleTime: 0,
    retry: false,
    queryFn: async () => { throw new Error("Synthetic unavailable history"); },
  })).rejects.toThrow("Synthetic unavailable history");
  const recaptured = captureMailOfflineSnapshot(restored, { userId: "u1", emailState: "s1" });
  expect(recaptured?.decrypted[0]).toMatchObject({
    partial: false,
    result: {
      plaintext: "Synthetic signed content",
      senderKeyTrustState: { kind: "unavailable", reason: "history" },
    },
  });
});

it.each([
  [false, "verified", "Earlier signature check, key history unconfirmed", "Signed with your local key"],
  [true, "verified", "Earlier signature check, key history unconfirmed", "Signed with your local key"],
  [false, "verified_previous", "Earlier signature check, key history unconfirmed", "Signed with your previous local key"],
  [true, "verified_previous", "Earlier signature check, key history unconfirmed", "Signed with your previous local key"],
] as const)(
  "restores legacy %s signature labels only while key continuity is disabled (enabled=%s)",
  (enabled, signatureVerificationState, foreignLegacyLabel, ownLegacyLabel) => {
    jest.replaceProperty(
      continuityFlag,
      "MAIL_KEY_CONTINUITY_ENABLED",
      enabled,
    );
    const source = seededClient();
    source.setQueryData(
      QUERY_KEYS.mailMessages("inbox"),
      listData([message("foreign"), message("own")]),
    );
    const foreign: MailDecryptResult = {
      plaintext: "Foreign signed text",
      signatureVerificationState,
      hasVerifiedSignature: true,
    };
    const own: MailDecryptResult = {
      ...foreign,
      plaintext: "Own signed text",
      senderKeyTrustState: { kind: "self" },
    };
    source.setQueryData(QUERY_KEYS.mailDecrypted("foreign"), foreign);
    source.setQueryData(QUERY_KEYS.mailDecrypted("own"), own);
    const snapshot = captureMailOfflineSnapshot(source, {
      userId: "u1",
      emailState: "s1",
    });
    if (!snapshot) throw new Error("Expected a signed snapshot");
    const restored = new QueryClient();
    hydrateMailOfflineSnapshot(restored, snapshot);
    for (const [id, original, label] of [
      ["foreign", foreign, foreignLegacyLabel],
      ["own", own, ownLegacyLabel],
    ] as const) {
      const result = restored.getQueryData<MailDecryptResult>(
        QUERY_KEYS.mailDecrypted(id),
      );
      expect(result?.signatureVerificationState).toBe(signatureVerificationState);
      expect(result?.senderKeyTrustState).toEqual(
        enabled
          ? { kind: "unavailable", reason: "history" }
          : original.senderKeyTrustState,
      );
      expect(
        calendarCore.getMailSignatureVerificationLabel(
          signatureVerificationState,
          result?.senderKeyTrustState,
        ),
      ).toBe(
        enabled ? "Earlier signature check, key history unconfirmed" : label,
      );
    }
    expect(source.getQueryData(QUERY_KEYS.mailDecrypted("own"))).toEqual(own);
  },
);

it("coalesces unchanged detail successes but preserves invalidation, reconciliation and sync advances", async () => {
  const client = new QueryClient();
  let state = "s1";
  const schedule = jest.fn();
  const unsubscribe = subscribeToSnapshotChanges(client, () => state, schedule);
  const key = QUERY_KEYS.mailMessage("a");
  client.setQueryData(key, message("a"));
  client.setQueryData(key, message("a"));
  expect(schedule).toHaveBeenCalledTimes(1);
  state = "s2";
  client.setQueryData(key, message("a"));
  expect(schedule).toHaveBeenCalledTimes(2);
  await client.invalidateQueries({ queryKey: key });
  client.setQueryData(key, message("a"));
  expect(schedule).toHaveBeenCalledTimes(4);
  unsubscribe();
  client.clear();
});
