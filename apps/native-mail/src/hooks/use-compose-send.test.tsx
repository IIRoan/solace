/** @jest-environment jsdom */

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { InfiniteQueryObserver, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  CANCELED_SEND_IN_SENT_NOTICE,
  clearMailSendAttempts,
  createMailSendScopeLifetime,
  discardMailSendAttempt,
  getMailSendAttemptStore,
  isMailSendScopeOpen,
  MailServerError,
  DEFAULT_MAIL_COMPOSE_SETTINGS,
  toHoldUntil,
  UNKNOWN_SUBMISSION,
  MailRecipientsRefusedError,
  EarlierVersionSentError,
  refusedRecipientsNotice,
  type HeldSubmissionCancelResult,
  type MailComposeSettings,
  type ReplyContext,
  type SentJmapMessage,
} from "@workspace/calendar-core";
import { activateSessionData, closeSessionData } from "@workspace/native-core/lib/session-data-lifecycle";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import { buildMailRuntime, refreshMailRuntimePolicy } from "@/lib/mail/mail-runtime";
import type { MailRuntime } from "@/lib/mail/mail-runtime";
import { flattenMailboxMessagesCache, type MailboxMessagesInfiniteData, type MailboxMessagesPage } from "@/lib/mail/mail-message-cache";
import { resetMailSync, setMailSyncState, syncMailboxChanges } from "@/lib/mail/mail-sync";
import { INITIAL_COMPOSE_FORM } from "@/lib/mail/compose-form";
import { composeReplyContext } from "@/lib/mail/compose-seed";
import type { ComposeMode } from "@/lib/mail/compose-request";
import type { JmapEmailMessage } from "@/lib/mail/types";
import { resolveComposeContext } from "@/lib/mail/use-mail";
import { useComposeSend } from "./use-compose-send";
import type { SettledDraft } from "./use-compose-draft-autosave";
import { resolveOutgoingMessageBody } from "@/lib/mail/outgoing-message-crypto";
import { findOutgoingDraft, settleReopenedMessage } from "@/lib/mail/outgoing-messages";
import type { PendingComposeAttachment } from "@/lib/mail/compose-attachments";
import { deviceFiles, deviceState } from "@/lib/mail/device-files.fixture";

const mockSetError = jest.fn();
const mockBeginHandOff = jest.fn((): string | null => null);
const mockOnHandOff = jest.fn();
const mockOnRestore = jest.fn();
const mockSettleDraftSave = jest.fn(async (_sentHtml: string): Promise<SettledDraft> => ({ draftId: null, saved: true }));
type FailureToast = [string, string, { duration: null; action: { label: string; onPress: () => void } }];
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The file endings of the sealed copy on the device, read once they are the ones expected or after five seconds. */
async function storedEndings(expected: string[]): Promise<string[]> {
  const endings = () => storedFiles().map((name) => name.split(".").at(-1) ?? "").sort();
  const deadline = Date.now() + 5_000;
  while (endings().join() !== expected.join() && Date.now() < deadline) await act(settle);
  return endings();
}
const mockUploadBlob = jest.fn(async () => ({ blobId: "plain-blob", size: 3 }));

const mockSendMessage = jest.fn(
  async (_session: unknown, _input: Record<string, unknown>): Promise<SentJmapMessage> => ({
    emailId: "reply",
    threadId: "conversation",
    submissionId: "submission",
  }),
);

const mockRemove = jest.fn();
jest.mock("expo-network", () => ({
  addNetworkStateListener: (listener: (event: { isConnected: boolean }) => void) => {
    listener({ isConnected: false });
    queueMicrotask(() => listener({ isConnected: true }));
    return { remove: mockRemove };
  },
}));
jest.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: jest.fn() }) }, Alert: { alert: jest.fn() } }));
jest.mock("@workspace/native-core/providers/AuthProvider", () => ({}));
jest.mock("@workspace/native-core/providers/E2eeProvider", () => ({}));
const mockToast = jest.fn();
const mockCancelHeldSubmission = jest.fn(async (_session: unknown, _input: unknown): Promise<HeldSubmissionCancelResult> => "canceled");
const mockFindScheduledCopy = jest.fn(async (_session: unknown, _submissionId: string) => "sealed-copy");
const mockMoveCanceledSendToDrafts = jest.fn(async (_session: unknown, _input: unknown) => undefined);
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({
  useToast: () => ({ toast: mockToast }),
}));
jest.mock("@workspace/native-core/hooks/use-user-timezone", () => ({ useUserTimezone: () => "Europe/Amsterdam" }));
jest.mock("@workspace/native-core/hooks/use-user-time-format", () => ({ useUserTimeFormat: () => "24h" }));
jest.mock("./use-mail-list-settings", () => ({ useMailListSettings: () => ({ settings: { undoToastDurationMs: 5000 } }) }));
jest.mock("@workspace/native-core/hooks/use-recent-contacts", () => ({
  useRecentContacts: () => ({ recordUsage: jest.fn() }),
}));
jest.mock("@/lib/mail/mail-api", () => ({}));
jest.mock("@workspace/native-core/lib/api", () => ({ mailApiService: {} }));
jest.mock("@/lib/mail/account-bootstrap", () => ({}));
jest.mock("@/lib/mail/mail-crypto", () => ({}));
jest.mock("@/lib/search/local-mail-search", () => ({}));
jest.mock("expo-web-browser", () => ({}));
jest.mock("expo-file-system", () => jest.requireActual<typeof import("@/lib/mail/device-files.fixture")>("@/lib/mail/device-files.fixture").fileSystem);
jest.mock("expo-file-system/legacy", () => jest.requireActual<typeof import("@/lib/mail/device-files.fixture")>("@/lib/mail/device-files.fixture").legacyFileSystem);
jest.mock("expo-secure-store", () => jest.requireActual<typeof import("@/lib/mail/device-files.fixture")>("@/lib/mail/device-files.fixture").secureStore);
jest.mock("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
// Sealing takes real time, so only a message in a scope as compose makes them gets a copy on the device.
jest.mock("@/lib/mail/outgoing-message-store", () => {
  const store = jest.requireActual<typeof import("@/lib/mail/outgoing-message-store")>("@/lib/mail/outgoing-message-store");
  const isStored = (sendScope: string) => /^compose:[a-f0-9]{32}$/.test(sendScope);
  return {
    ...store,
    saveOutgoingMessage: async (message: Parameters<typeof store.saveOutgoingMessage>[0]) => !isStored(message.sendScope) || store.saveOutgoingMessage(message),
    noteOutgoingAttempt: async (...[sendScope, earlier]: Parameters<typeof store.noteOutgoingAttempt>) => (isStored(sendScope) ? store.noteOutgoingAttempt(sendScope, earlier) : undefined),
  };
});
jest.mock("@/lib/mail/outgoing-message-crypto", () => ({
  resolveOutgoingMessageBody: jest.fn(async () => ({
    kind: "inline",
    textBody: "-----BEGIN PGP MESSAGE-----sealed",
    encrypted: true,
    isCurrent: () => true,
    contentFingerprint: "a".repeat(64),
    sentCopyCiphertext: null,
  })),
  describeSubmittedMessage: jest.fn(async () => ({
    kind: "submitted",
    textBody: "",
    encrypted: false,
    isCurrent: () => true,
    contentFingerprint: "a".repeat(64),
    sentCopyCiphertext: null,
  })),
}));
jest.mock("@/lib/mail/mail-runtime", () => ({
  buildMailRuntime: jest.fn(async () => ({
    config: { defaultDomain: "solace.test" },
    client: {
      sendMessage: mockSendMessage,
      uploadBlob: mockUploadBlob,
      ensureEncryptOnAppendDisabled: jest.fn(async () => {}),
    },
    session: { accounts: {}, primaryAccounts: { "urn:ietf:params:jmap:mail": "account" }, apiUrl: "" },
    identities: [{ id: "self", email: "self@solace.test" }],
    mailboxes: [
      { id: "drafts", role: "drafts" },
      { id: "sent", role: "sent" },
    ],
    mailServerPolicy: jest
      .requireActual<typeof import("@workspace/calendar-core")>(
        "@workspace/calendar-core",
      )
      .resolveMailServerPolicy(),
  })),
  refreshMailRuntimePolicy: jest.fn(async (runtime: unknown) => runtime),
}));

const original: JmapEmailMessage = {
  id: "original",
  threadId: "conversation",
  messageId: ["parent@solace.test"],
  references: ["root@solace.test"],
};

const lineage = {
  threadId: "conversation",
  inReplyTo: ["parent@solace.test"],
  references: ["root@solace.test", "parent@solace.test"],
};

const attachment: PendingComposeAttachment = {
  id: "fixture",
  name: "fixture.txt",
  type: "text/plain",
  size: 3,
  bytes: new Uint8Array([1, 2, 3]),
};

const STORED_SCOPE = `compose:${"b".repeat(32)}`;
const RECEIPT = { emailId: "sent", threadId: "thread", submissionId: "receipt" };

/** What the next launch finds of the messages this one left. */
async function messagesAfterRelaunch() {
  let messages: unknown[] = [];
  await jest.isolateModulesAsync(async () => {
    jest.requireActual<typeof import("@workspace/native-core/lib/session-data-lifecycle")>("@workspace/native-core/lib/session-data-lifecycle").activateSessionData("owner");
    const store = jest.requireActual<typeof import("@/lib/mail/outgoing-message-store")>("@/lib/mail/outgoing-message-store");
    messages = (await store.readOutgoingMessages()).messages;
  });
  return messages;
}

/** What the real client does to the attempt of a message the server accepts once `answered`. */
async function submitAsTheClientDoes(input: Record<string, unknown>, answered: Promise<void>): Promise<SentJmapMessage> {
  const attempt = getMailSendAttemptStore("account").get(String(input.sendScope), "self@solace.test");
  Object.assign(attempt, { accountId: "account", fingerprint: "a".repeat(64), requestedAt: Date.now(), mayHaveSubmitted: true });
  await (input.onSubmitting as () => Promise<void>)();
  await answered;
  attempt.acknowledged = RECEIPT;
  return RECEIPT;
}
const storedFiles = () => [...deviceFiles.keys()].filter((name) => name.includes("mail-outgoing/"));

function Composer({
  sendScope = "compose:test-session",
  runtime,
  mode,
  attachments = [],
  recipient = "peer@solace.test",
  body = "My reply",
  source = original,
  htmlBody = "",
  settings = DEFAULT_MAIL_COMPOSE_SETTINGS,
  flushBody,
  finalizeQuotedImages,
  sendAt,
  replyContext = composeReplyContext({ mode }, source),
}: {
  replyContext?: ReplyContext | null;
  sendScope?: string;
  runtime: MailRuntime;
  mode: ComposeMode | undefined;
  attachments?: PendingComposeAttachment[];
  recipient?: string;
  body?: string;
  source?: JmapEmailMessage | null;
  htmlBody?: string;
  settings?: MailComposeSettings;
  flushBody?: () => Promise<string | null>;
  finalizeQuotedImages?: (html: string) => Promise<string>;
  sendAt?: string;
}) {
  const compose = useComposeSend({
    sendScope,
    runtime,
    mode,
    sourceMessageId: original.id,
    sourceMessage: source,
    answersMasked: mode === "draft",
    form: {
      ...INITIAL_COMPOSE_FORM,
      to: recipient,
      attachments,
      subject: "Re: Plans",
      body,
      htmlBody,
      replyContext,
    },
    identityId: "self",
    composeContext: resolveComposeContext(runtime),
    settings,
    beginHandOff: mockBeginHandOff,
    settleDraftSave: mockSettleDraftSave,
    setError: mockSetError,
    onHandOff: mockOnHandOff,
    onRestore: mockOnRestore,
    flushBody,
    finalizeQuotedImages,
  });
  return (
    <button type="button" onClick={() => compose.send(sendAt)}>
      Send
    </button>
  );
}

describe("native reply send headers", () => {
  let root: Root;
  let container: HTMLDivElement;
  let queryClient: QueryClient;

  beforeEach(() => {
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    clearMailSendAttempts();
    activateSessionData("owner");
    jest.clearAllMocks();
    deviceState.room = Infinity;
    mockSettleDraftSave.mockResolvedValue({ draftId: null, saved: true });
    mockSendMessage.mockReset();
    mockSendMessage.mockResolvedValue({
      emailId: "reply",
      threadId: "conversation",
      submissionId: "submission",
    });
    jest.mocked(resolveOutgoingMessageBody).mockReset();
    jest
      .mocked(resolveOutgoingMessageBody)
      .mockResolvedValue({
        kind: "inline",
        textBody: "-----BEGIN PGP MESSAGE-----sealed",
        encrypted: true,
        isCurrent: () => true,
        contentFingerprint: "a".repeat(64),
        sentCopyCiphertext: null,
      });
    container = document.createElement("div");
    root = createRoot(container);
    queryClient = new QueryClient();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    await closeSessionData();
    queryClient.clear();
  });

  async function send(
    mode: ComposeMode | undefined,
    options: {
      sendScope?: string;
      attachments?: PendingComposeAttachment[];
      doubleClick?: boolean;
      recipient?: string;
      expectSend?: boolean;
      sends?: number;
      maxDelayedSendSeconds?: number;
      body?: string;
      source?: JmapEmailMessage | null;
      htmlBody?: string;
      settings?: MailComposeSettings;
      flushBody?: () => Promise<string | null>;
      finalizeQuotedImages?: (html: string) => Promise<string>;
      sendAt?: string;
      replyContext?: ReplyContext;
    } = {},
  ) {
    const base = await buildMailRuntime();
    const runtime: MailRuntime = {
      ...base,
      mailServerPolicy: { ...base.mailServerPolicy, maxDelayedSendSeconds: options.maxDelayedSendSeconds ?? 0 },
      client: Object.assign(base.client, {
        cancelHeldSubmission: mockCancelHeldSubmission,
        findScheduledCopy: mockFindScheduledCopy,
        moveCanceledSendToDrafts: mockMoveCanceledSendToDrafts,
      }),
    };
    await act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <Composer
            sendScope={options.sendScope}
            runtime={runtime}
            mode={mode}
            attachments={options.attachments}
            recipient={options.recipient}
            body={options.body}
            source={options.source}
            htmlBody={options.htmlBody}
            settings={options.settings}
            flushBody={options.flushBody}
            finalizeQuotedImages={options.finalizeQuotedImages}
            sendAt={options.sendAt}
            replyContext={options.replyContext}
          />
        </QueryClientProvider>,
      ),
    );
    await act(async () => {
      container.querySelector("button")?.click();
      if (options.doubleClick) container.querySelector("button")?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const sends = options.expectSend === false ? 0 : (options.sends ?? 1);
    // The message is sealed onto the device first, off this thread.
    const deadline = Date.now() + 5_000;
    while (mockSendMessage.mock.calls.length < sends && Date.now() < deadline) await act(settle);
    expect(mockSendMessage).toHaveBeenCalledTimes(sends);
    return mockSendMessage.mock.calls[0]?.[1];
  }

  it("closes compose while the server still answers, then says the message was sent", async () => {
    let finish: ((value: { emailId: string; threadId: string; submissionId: string }) => void) | undefined;
    mockSendMessage.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await send("reply");
    expect(mockOnHandOff).toHaveBeenCalledTimes(1);
    expect(mockToast).not.toHaveBeenCalled();
    await act(async () => root.unmount());
    await act(async () => { finish?.({ emailId: "sent", threadId: "thread", submissionId: "receipt" }); await settle(); });
    expect(mockToast.mock.calls).toEqual([["Encrypted message sent"]]);
    expect(isMailSendScopeOpen("compose:test-session")).toBe(false);
    root = createRoot(container);
  });

  it("sends nothing once compose was closed before the hand-off", async () => {
    let ready: (() => void) | undefined;
    jest.mocked(resolveOutgoingMessageBody).mockImplementationOnce(async (input) => {
      await new Promise<void>((resolve) => { ready = resolve; });
      await input.onRecipientsReady?.();
      throw new Error("unreachable");
    });
    await send("reply", { expectSend: false });
    discardMailSendAttempt("compose:test-session");
    await act(async () => { ready?.(); await settle(); });
    expect(mockOnHandOff).not.toHaveBeenCalled();
    expect(mockSendMessage).not.toHaveBeenCalled();
    expect(mockToast).not.toHaveBeenCalled();
  });

  it("sends and stores nothing when another account signed in while the recipient's key was looked up", async () => {
    let ready: (() => void) | undefined;
    jest.mocked(resolveOutgoingMessageBody).mockImplementationOnce(async (input) => {
      await new Promise<void>((resolve) => { ready = resolve; });
      await input.onRecipientsReady?.();
      throw new Error("unreachable");
    });
    await send("reply", { sendScope: STORED_SCOPE, expectSend: false });
    await closeSessionData();
    activateSessionData("next");
    await act(async () => { ready?.(); await settle(); });
    expect(mockOnHandOff).not.toHaveBeenCalled();
    expect(mockSettleDraftSave).not.toHaveBeenCalled();
    expect(mockSendMessage).not.toHaveBeenCalled();
    expect(storedFiles()).toEqual([]);
  });

  it("closes compose only once the message is on the device", async () => {
    const onDevice: number[] = [];
    mockOnHandOff.mockImplementationOnce(() => { onDevice.push(storedFiles().length); });
    await send("reply", { sendScope: STORED_SCOPE, attachments: [attachment] });
    expect(onDevice).toEqual([2]);
  });

  it("keeps a reply in its conversation when the original is no longer there to read", async () => {
    mockSendMessage.mockRejectedValueOnce(new Error("Over quota"));
    const submitted = await send("reply", { source: null, replyContext: lineage });
    expect(submitted).toMatchObject({ inReplyTo: lineage.inReplyTo, references: lineage.references });
    (mockToast.mock.calls[0] as FailureToast)[2].action.onPress();
    expect(mockOnRestore.mock.calls[0]?.[0]).toMatchObject({ mode: "reply", messageId: "original", restore: { replyContext: lineage } });
  });

  it("keeps compose open with the reason when a recipient's key is refused", async () => {
    jest.mocked(resolveOutgoingMessageBody).mockRejectedValueOnce(new Error("Review this person's new key first."));
    await send(undefined, { expectSend: false });
    expect(mockOnHandOff).not.toHaveBeenCalled();
    expect(mockToast).not.toHaveBeenCalled();
    expect(mockSetError).toHaveBeenLastCalledWith("Review this person's new key first.");
  });

  it("brings everything back from a toast that stays when the send fails after compose closed", async () => {
    mockSendMessage.mockRejectedValueOnce(new Error("Over quota"));
    mockSettleDraftSave.mockResolvedValue({ draftId: "draft-latest", saved: true });
    await send("reply", { attachments: [attachment] });
    expect(mockSetError.mock.calls).toEqual([[null]]);
    const [message, variant, options] = mockToast.mock.calls[0] as FailureToast;
    expect([message, variant, options.duration, options.action.label]).toEqual(["Couldn't send your message.", "error", null, "Open"]);
    options.action.onPress();
    expect(mockOnRestore).toHaveBeenCalledWith({
      mode: "reply",
      messageId: "original",
      restore: {
        fields: { to: "peer@solace.test", cc: "", bcc: "", subject: "Re: Plans", body: "My reply", htmlBody: "" },
        attachments: [attachment],
        identityId: "self",
        sendAt: null,
        answersMasked: false,
        draftId: "draft-latest",
        draftSaved: true,
        replyContext: lineage,
        sendScope: "compose:test-session",
        error: "Over quota",
      },
    });
    expect(isMailSendScopeOpen("compose:test-session")).toBe(true);
  });

  it("remembers that a reopened draft answers a masked address when its send fails", async () => {
    mockSendMessage.mockRejectedValueOnce(new Error("Offline"));
    const submitted = await send("draft");
    expect(submitted).toMatchObject({ answersMasked: true });
    (mockToast.mock.calls[0] as FailureToast)[2].action.onPress();
    expect(mockOnRestore.mock.calls[0]?.[0]).toMatchObject({ restore: { answersMasked: true } });
    expect(mockOnRestore.mock.calls[0]?.[0].mode).toBeUndefined();
  });

  it("keeps the time a failed message was scheduled for", async () => {
    mockSendMessage.mockRejectedValueOnce(new Error("Offline"));
    const sendAt = toHoldUntil(new Date(Date.now() + 300_000));
    await send("reply", { sendAt, maxDelayedSendSeconds: 600 });
    (mockToast.mock.calls[0] as FailureToast)[2].action.onPress();
    expect(mockOnRestore.mock.calls[0]?.[0].restore.sendAt).toBe(sendAt);
  });

  it("submits nothing when the mailbox locks while the server's limits are read again", async () => {
    let unlocked = true;
    const outgoing = await resolveOutgoingMessageBody({} as Parameters<typeof resolveOutgoingMessageBody>[0]); // The mock ignores its input.
    jest.mocked(resolveOutgoingMessageBody).mockResolvedValueOnce({ ...outgoing, isCurrent: () => unlocked });
    jest.mocked(refreshMailRuntimePolicy).mockImplementationOnce(async (runtime) => { unlocked = false; return runtime; });
    await send("reply", { expectSend: false });
    expect((mockToast.mock.calls[0] as FailureToast)[0]).toBe("Couldn't send your message.");
  });

  it("leaves the next account's lists alone when a send is accepted after the switch", async () => {
    let accept: (() => void) | undefined;
    mockSendMessage.mockImplementationOnce(() => new Promise((resolve) => { accept = () => resolve({ emailId: "sent", threadId: "thread", submissionId: "receipt" }); }));
    mockSettleDraftSave.mockResolvedValue({ draftId: "draft-latest", saved: true });
    await send("reply");
    await closeSessionData();
    activateSessionData("next");
    const list = { pages: [{ messages: [{ id: "draft-latest" }], total: 1, position: 0 }], pageParams: [0] };
    queryClient.setQueryData(QUERY_KEYS.mailMessages("inbox"), list);
    await act(async () => { accept?.(); await settle(); });
    expect(queryClient.getQueryData(QUERY_KEYS.mailMessages("inbox"))).toEqual(list);
    expect(queryClient.getQueryState(QUERY_KEYS.mailMessages("inbox"))?.isInvalidated).toBe(false);
  });

  it("says nothing about a failed send after the account signed out", async () => {
    let fail: ((error: Error) => void) | undefined;
    mockSendMessage.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
    await send("reply");
    await closeSessionData();
    await act(async () => { fail?.(new Error("Signed out")); await settle(); });
    expect(mockToast).not.toHaveBeenCalled();
  });

  it("says nothing when the account signs out while the failed message's draft is still being stored", async () => {
    let stored: ((draft: SettledDraft) => void) | undefined;
    mockSettleDraftSave.mockImplementationOnce(() => new Promise((resolve) => { stored = resolve; }));
    jest.mocked(resolveOutgoingMessageBody).mockImplementationOnce(async (input) => {
      await input.onRecipientsReady?.();
      throw new Error("Sealing failed");
    });
    await send("reply", { expectSend: false });
    await closeSessionData();
    await act(async () => { stored?.({ draftId: "draft-latest", saved: true }); await settle(); });
    expect(mockToast).not.toHaveBeenCalled();
  });

  it("announces a slow send only to the account that is sending it", async () => {
    const timers = jest.spyOn(globalThis, "setTimeout");
    mockSendMessage.mockImplementationOnce(() => new Promise(() => undefined));
    await send("reply");
    const notice = timers.mock.calls.find(([, delay]) => delay === 1500)?.[0] as (() => void) | undefined;
    timers.mockRestore();
    notice?.();
    expect(mockToast.mock.calls).toEqual([["Sending your message…", "info"]]);
    await closeSessionData();
    notice?.();
    expect(mockToast).toHaveBeenCalledTimes(1);
  });

  it("counts as unfinished work from the tap until the server answers", async () => {
    let sealed: (() => void) | undefined;
    let finish: ((value: { emailId: string; threadId: string; submissionId: string }) => void) | undefined;
    const body = await jest.mocked(resolveOutgoingMessageBody)({} as Parameters<typeof resolveOutgoingMessageBody>[0]);
    jest.mocked(resolveOutgoingMessageBody).mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { sealed = resolve; });
      return body;
    });
    mockSendMessage.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await send("reply", { expectSend: false });
    expect(queryClient.isMutating()).toBeGreaterThan(0);
    await act(async () => root.unmount());
    await act(async () => { sealed?.(); await settle(); });
    expect(queryClient.isMutating()).toBeGreaterThan(0);
    await act(async () => { finish?.({ emailId: "sent", threadId: "thread", submissionId: "receipt" }); await settle(); });
    expect(queryClient.isMutating()).toBe(0);
    root = createRoot(container);
  });

  it("keeps a folder made while the message was being sent", async () => {
    const live = await buildMailRuntime();
    let refreshed: (() => void) | undefined;
    jest.mocked(refreshMailRuntimePolicy).mockImplementationOnce(async (runtime) => {
      await new Promise<void>((resolve) => { refreshed = resolve; });
      return { ...runtime, encryptedAtRest: true };
    });
    await send("reply", { expectSend: false });
    const mailboxes = [...live.mailboxes, { id: "new", name: "New", role: null }];
    queryClient.setQueryData(QUERY_KEYS.mailRuntime(), { ...live, encryptedAtRest: false, mailboxes });
    await act(async () => { refreshed?.(); await settle(); });
    expect(mockSendMessage).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(QUERY_KEYS.mailRuntime())).toMatchObject({ encryptedAtRest: true, mailboxes });
  });

  it("takes the accepted message's draft off the list, unless it is open again", async () => {
    const drafts = QUERY_KEYS.mailMessages("drafts");
    const listed = () => flattenMailboxMessagesCache(queryClient.getQueryData<MailboxMessagesInfiniteData>(drafts)).map(({ id }) => id);
    const seed = () => queryClient.setQueryData<MailboxMessagesInfiniteData>(drafts, {
      pages: [{ messages: [{ id: "draft-latest" }], total: 1, position: 0 }],
      pageParams: [0],
    });
    mockSettleDraftSave.mockResolvedValue({ draftId: "draft-latest", saved: true });
    seed();
    const close = createMailSendScopeLifetime().activate(() => "compose:other", () => "draft-latest");
    await send("reply");
    expect(listed()).toEqual(["draft-latest"]);
    close();
    clearMailSendAttempts();
    seed();
    await send("reply", { sends: 2 });
    expect(listed()).toEqual([]);
  });

  it("never shows its draft again from a list a sync was still reading", async () => {
    let onServer: MailboxMessagesPage = { messages: [{ id: "draft-latest" }], total: 1, position: 0 };
    let answerSync: (() => void) | undefined;
    const reads = jest.fn(async () => onServer);
    const observer = new InfiniteQueryObserver<MailboxMessagesPage, Error, MailboxMessagesInfiniteData, readonly unknown[], number>(queryClient, {
      queryKey: QUERY_KEYS.mailMessages("drafts"),
      queryFn: reads,
      initialPageParam: 0,
      getNextPageParam: () => undefined,
    });
    const listed = () => flattenMailboxMessagesCache(observer.getCurrentResult().data).map(({ id }) => id);
    const leave = observer.subscribe(() => undefined);
    await act(settle);
    expect(listed()).toEqual(["draft-latest"]);
    reads.mockImplementationOnce(() => {
      const beforeTheSend = onServer;
      return new Promise((resolve) => { answerSync = () => resolve(beforeTheSend); });
    });
    mockSettleDraftSave.mockResolvedValue({ draftId: "draft-latest", saved: true });
    let accept: (() => void) | undefined;
    mockSendMessage.mockImplementationOnce(() => new Promise((resolve) => {
      accept = () => { onServer = { messages: [], total: 0, position: 0 }; resolve({ emailId: "sent", threadId: "thread", submissionId: "receipt" }); };
    }));
    await send("reply");
    setMailSyncState("s1");
    const runtime = {
      session: {},
      client: { getEmailChanges: async () => ({ oldState: "s1", newState: "s2", created: ["elsewhere"], updated: [], destroyed: [] }) },
    } as unknown as MailRuntime; // Only the read a sync makes is exercised.
    const sync = syncMailboxChanges(queryClient, runtime);
    await act(settle);
    expect(answerSync).toBeDefined();
    await act(async () => { accept?.(); await settle(); answerSync?.(); await sync; await settle(); });
    expect(listed()).toEqual([]);
    leave();
    resetMailSync();
  });

  it("explains a server's refusal in its own words, never with the response", async () => {
    mockSendMessage.mockRejectedValueOnce(new MailServerError("EmailSubmission/set: forbidden (peer@solace.test)"));
    await send("reply");
    const [, , options] = mockToast.mock.calls[0] as FailureToast;
    options.action.onPress();
    expect(mockOnRestore).toHaveBeenCalledWith(
      expect.objectContaining({ restore: expect.objectContaining({ error: "Failed to send message" }) }),
    );
  });

  it.each(["reply", "reply-all"] as const)(
    "sends %s with its original message lineage through the JMAP transport",
    async (mode) => {
      const submitted = await send(mode);
      expect(submitted).toEqual(
        expect.objectContaining({
          inReplyTo: ["parent@solace.test"],
          references: ["root@solace.test", "parent@solace.test"],
          sendScope: "compose:test-session",
          contentFingerprint: "a".repeat(64),
          textBody: "-----BEGIN PGP MESSAGE-----sealed",
          sentCopyCiphertext: null,
        }),
      );
      expect(JSON.stringify(submitted)).not.toContain("My reply");
    },
  );

  it("sends a reopened reply draft into the conversation it answers, and reopens it there when that fails", async () => {
    mockSendMessage.mockRejectedValueOnce(new Error("Offline"));
    const submitted = await send("draft", { source: { id: "draft", messageId: ["draft@solace.test"], ...lineage } });
    expect(submitted).toMatchObject({ inReplyTo: lineage.inReplyTo, references: lineage.references });
    (mockToast.mock.calls[0] as FailureToast)[2].action.onPress();
    expect(mockOnRestore.mock.calls[0]?.[0]).toMatchObject({ restore: { replyContext: lineage } });
    expect(mockOnRestore.mock.calls[0]?.[0].mode).toBeUndefined();
  });

  it.each(["forward", undefined] as const)(
    "keeps %s out of the source conversation",
    async (mode) => {
      const submitted = await send(mode);
      expect(submitted?.inReplyTo).toBeUndefined();
      expect(submitted?.references).toBeUndefined();
    },
  );

  it.each([undefined, "reply", "reply-all", "forward", "draft"] as const)(
    "keeps plaintext attachment uploads out of encrypted %s sends",
    async (mode) => {
      jest
        .mocked(resolveOutgoingMessageBody)
        .mockResolvedValue({
          kind: "import",
          textBody: "",
          encrypted: true,
          pgpMimeMessage: "-----BEGIN PGP MESSAGE-----sealed",
          contentFingerprint: "b".repeat(64),
          isCurrent: () => true,
          sentCopyCiphertext: null,
        });
      const submitted = await send(mode, { attachments: [attachment] });
      expect(submitted).toMatchObject({
        sendScope: "compose:test-session",
        textBody: "",
        pgpMimeMessage: "-----BEGIN PGP MESSAGE-----sealed",
        contentFingerprint: "b".repeat(64),
      });
      expect(submitted?.attachments).toBeUndefined();
      expect(mockUploadBlob).not.toHaveBeenCalled();
      expect(mockOnHandOff).toHaveBeenCalledTimes(1);
    },
  );

  it("coalesces a double click before encryption and upload preparation finish", async () => {
    await send(undefined, { doubleClick: true });
    expect(resolveOutgoingMessageBody).toHaveBeenCalledTimes(1);
    expect(mockSendMessage).toHaveBeenCalledTimes(1);
    expect(mockOnHandOff).toHaveBeenCalledTimes(1);
  });

  it("uses the plaintext helper for external attachments", async () => {
    jest
      .mocked(resolveOutgoingMessageBody)
      .mockResolvedValue({
        kind: "plaintext",
        textBody: "external",
        encrypted: false,
        contentFingerprint: "c".repeat(64),
        isCurrent: () => true,
        sentCopyCiphertext: { blobId: "self-copy", size: 100 },
      });
    const submitted = await send(undefined, {
      recipient: "peer@example.com",
      attachments: [attachment],
    });
    expect(mockUploadBlob).toHaveBeenCalledTimes(1);
    expect(mockUploadBlob).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), expect.any(Function));
    expect(submitted?.attachments).toEqual([
      {
        blobId: "plain-blob",
        name: "fixture.txt",
        type: "text/plain",
        size: 3,
      },
    ]);
  });

  it("does not upload plaintext attachments after the vault snapshot expires", async () => {
    jest
      .mocked(resolveOutgoingMessageBody)
      .mockResolvedValue({
        kind: "plaintext",
        textBody: "external",
        encrypted: false,
        contentFingerprint: "c".repeat(64),
        isCurrent: () => false,
        sentCopyCiphertext: { blobId: "self-copy", size: 100 },
      });
    await send(undefined, {
      recipient: "peer@example.com",
      attachments: [attachment],
      expectSend: false,
    });
    expect(mockUploadBlob).not.toHaveBeenCalled();
    const [, , options] = mockToast.mock.calls[0] as FailureToast;
    options.action.onPress();
    expect(mockOnRestore).toHaveBeenCalledWith(
      expect.objectContaining({
        restore: expect.objectContaining({
          attachments: [attachment],
          error: expect.stringContaining("mailbox changed"),
        }),
      }),
    );
  });

  it("keeps edits made while a recipient key lookup reconnects", async () => {
    let finish: (() => void) | undefined;
    const outgoing = await resolveOutgoingMessageBody({} as Parameters<typeof resolveOutgoingMessageBody>[0]); // The mock ignores its input.
    jest.mocked(resolveOutgoingMessageBody)
      .mockRejectedValueOnce(new TypeError("Network request failed"))
      .mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve(outgoing); }));
    await send(undefined, { expectSend: false });
    const runtime = await buildMailRuntime();
    await act(async () => root.render(
      <QueryClientProvider client={queryClient}>
        <Composer runtime={runtime} mode={undefined} body="Edited during reconnect" />
      </QueryClientProvider>,
    ));
    expect(finish).toBeDefined();
    await act(async () => finish?.());
    expect(mockOnHandOff).not.toHaveBeenCalled();
    expect(mockSendMessage).not.toHaveBeenCalled();
    expect(mockSetError).toHaveBeenLastCalledWith(expect.stringContaining("message changed"));
  });

  it("resumes a failed upload on reconnect without repeating the hand-off or the other upload", async () => {
    jest.mocked(resolveOutgoingMessageBody).mockResolvedValue(plaintextBody);
    mockUploadBlob.mockRejectedValueOnce(new TypeError("Network request failed"));
    await send(undefined, { recipient: "peer@example.com", attachments: [attachment, { ...attachment, id: "two", name: "two.txt" }] });
    expect(mockUploadBlob).toHaveBeenCalledTimes(3);
    expect(mockOnHandOff).toHaveBeenCalledTimes(1);
    expect(mockRemove).toHaveBeenCalledTimes(1);
    expect(mockToast.mock.calls[0]?.[0]).toBe("Waiting for connection…");
    expect(mockSendMessage).toHaveBeenCalledTimes(1);
  });

  it("never calls a message that may be out unsent, and keeps its scope for confirming", async () => {
    mockSendMessage.mockRejectedValueOnce(new Error(UNKNOWN_SUBMISSION));
    await send(undefined);
    const [message, , options] = mockToast.mock.calls[0] as FailureToast;
    expect(message).toBe("Couldn't confirm your message was sent.");
    options.action.onPress();
    expect(mockOnRestore).toHaveBeenCalledWith(
      expect.objectContaining({
        restore: expect.objectContaining({ sendScope: "compose:test-session", error: UNKNOWN_SUBMISSION }),
      }),
    );
  });

  it("keeps a sealed copy with its files on the device until the message is accepted and its draft is gone", async () => {
    let accept: (() => void) | undefined;
    mockSendMessage.mockImplementationOnce((_session, input) => submitAsTheClientDoes(input, new Promise((resolve) => { accept = resolve; })));
    const waitForAccept = async () => {
      const deadline = Date.now() + 5_000;
      while (!accept && Date.now() < deadline) await act(settle);
    };
    const sending = send(undefined, { sendScope: STORED_SCOPE, attachments: [attachment], expectSend: true });
    await sending.catch(() => undefined);
    expect(await storedEndings(["bin", "json"])).toEqual(["bin", "json"]);
    await waitForAccept();
    expect(mockSendMessage).toHaveBeenCalledTimes(1);
    expect(JSON.stringify([...deviceFiles.values()].map(String))).not.toMatch(/My reply|peer@solace|fixture\.txt/);

    await act(async () => accept?.());
    // Only what is needed to remove the draft is left once the server took the message.
    expect(await storedEndings(["json"])).toEqual(["json"]);
    await act(async () => (mockSendMessage.mock.calls[0]?.[1].onFinished as () => void)());
    expect(await storedEndings([])).toEqual([]);
  });

  it("stops noting edits before the message is written to the device, so an older autosave cannot follow it", async () => {
    const onDevice: number[] = [];
    mockBeginHandOff.mockImplementationOnce(() => {
      onDevice.push(storedFiles().length);
      return null;
    });
    await send(undefined, { sendScope: STORED_SCOPE });
    expect(onDevice).toEqual([0]);
  });

  it("keeps the draft an autosave made since the last render with the message, not the one it replaced", async () => {
    mockBeginHandOff.mockReturnValueOnce("draft-newest");
    mockSettleDraftSave.mockRejectedValueOnce(new Error("Offline"));
    mockSendMessage.mockRejectedValueOnce(new Error("Offline"));
    await send(undefined, { sendScope: STORED_SCOPE });
    expect(await storedEndings(["json"])).toEqual(["json"]);
    expect(await messagesAfterRelaunch()).toMatchObject([{ draft: { draftId: "draft-newest" } }]);
  });

  it("sends from a full device, says to keep Solace open, and leaves what an earlier try stored", async () => {
    // A scope of its own, because each message says this once.
    const sendScope = `compose:${"e".repeat(32)}`;
    mockSendMessage.mockRejectedValueOnce(new Error("Offline"));
    await send(undefined, { sendScope, attachments: [attachment] });
    expect(await storedEndings(["bin", "json"])).toEqual(["bin", "json"]);
    mockToast.mockClear();
    deviceState.room = 0;
    await send(undefined, { sendScope, attachments: [attachment], sends: 2 });
    expect(mockToast.mock.calls).toEqual([[expect.stringMatching(/^Keep Solace open until your message is sent\./), "error"], ["Encrypted message sent"]]);
    expect(storedFiles().map((name) => name.split(".").at(-1)).sort()).toEqual(["bin", "json"]);
  });

  it("still submits when the device filled up since the hand-off, and marks its copy as maybe sent", async () => {
    let answer: (() => void) | undefined;
    mockSendMessage.mockImplementationOnce((_session, input) => {
      deviceState.room = 0;
      return submitAsTheClientDoes(input, new Promise((resolve) => { answer = resolve; }));
    });
    await send(undefined, { sendScope: STORED_SCOPE, attachments: [attachment] });
    expect(await storedEndings(["bin", "json", "unrecorded"])).toEqual(["bin", "json", "unrecorded"]);
    deviceState.room = Infinity;
    await act(async () => answer?.());
    // Accepted, so its submission is written after all, to finish removing the draft.
    expect(await storedEndings(["json"])).toEqual(["json"]);
    expect(await messagesAfterRelaunch()).toMatchObject([{ mayBeOut: false, attempt: { accountId: "account", acknowledged: RECEIPT } }]);
  });

  it.each([undefined, "2099-01-01T09:00:00Z"])("keeps that an earlier version is out, and until when it waits (%p), with the message it stands for", async (until) => {
    mockSendMessage.mockRejectedValueOnce(new EarlierVersionSentError(undefined, until));
    await send(undefined, { sendScope: STORED_SCOPE });
    const kept = [expect.objectContaining({ earlierVersion: { scheduledFor: until ?? null } })];
    // Written after compose is told, so it is read until it is there.
    let messages: unknown[] = [];
    for (const deadline = Date.now() + 5_000; !expect.arrayContaining(kept).asymmetricMatch(messages) && Date.now() < deadline;) {
      await act(settle);
      messages = await messagesAfterRelaunch();
    }
    expect(messages).toEqual(kept);
  });

  it("only looks up a message that may be out: nothing is sealed or uploaded again, and a passed send time does not matter", async () => {
    getMailSendAttemptStore("account").restore(STORED_SCOPE, {
      accountId: "account", messageId: "m@solace.test", fingerprint: "a".repeat(64), submissionToken: "c".repeat(32),
      requestedAt: Date.now(), hasSentCopy: false, acknowledged: null,
    });
    const submitted = await send(undefined, {
      sendScope: STORED_SCOPE, recipient: "outside@example.com", attachments: [attachment],
      sendAt: "2026-01-01T09:00:00Z", maxDelayedSendSeconds: 600,
    });
    expect(submitted).toMatchObject({ sendScope: STORED_SCOPE, contentFingerprint: "a".repeat(64), hold: { until: "2026-01-01T09:00:00Z" } });
    expect(resolveOutgoingMessageBody).not.toHaveBeenCalled();
    expect(mockUploadBlob).not.toHaveBeenCalled();
    expect(mockToast).toHaveBeenCalledWith("Message sent");
  });

  it("names who was refused when nobody got the message", async () => {
    const refused = new MailRecipientsRefusedError(["gone@solace.test"], false);
    mockSendMessage.mockRejectedValueOnce(refused);
    await send(undefined);
    const [message, , options] = mockToast.mock.calls[0] as FailureToast;
    expect(message).toBe("Not sent: the mail server refused gone@solace.test. Check the address and send again.");
    options.action.onPress();
    expect(mockOnRestore).toHaveBeenCalledWith(
      expect.objectContaining({ restore: expect.objectContaining({ fields: expect.objectContaining({ body: "My reply" }), error: message }) }),
    );
  });

  it("names who the earlier version was refused for when an edited message finds it sent", async () => {
    mockSendMessage.mockRejectedValueOnce(new EarlierVersionSentError(["gone@solace.test"]));
    await send(undefined);
    expect(mockToast.mock.calls.map(([message]) => message)).toEqual([
      "An earlier version was sent, without your last changes.",
      refusedRecipientsNotice(["gone@solace.test"]),
    ]);
  });

  it("keeps a message sent when some recipients were refused, and says who until it is dismissed", async () => {
    mockSendMessage.mockResolvedValueOnce({ emailId: "reply", threadId: "conversation", submissionId: "submission", refusedRecipients: ["gone@solace.test"] });
    await send(undefined);
    expect(mockToast.mock.calls).toEqual([
      ["Encrypted message sent"],
      [refusedRecipientsNotice(["gone@solace.test"]), "error", { duration: null }],
    ]);
    expect(mockOnRestore).not.toHaveBeenCalled();
  });

  it("holds the send for the undo window and restores the form with attachments on undo", async () => {
    const submitted = await send("reply", { attachments: [attachment], maxDelayedSendSeconds: 600 });
    expect(submitted?.hold).toEqual({ forSeconds: 5 });
    const [message, variant, options] = mockToast.mock.calls.at(-1) as [string, string, { duration: number; action: { onPress: () => void } }];
    expect([message, variant, options.duration]).toEqual(["Sending…", "success", 5000]);
    await act(async () => {
      options.action.onPress();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(mockCancelHeldSubmission).toHaveBeenCalledWith(expect.anything(), { submissionId: "submission", copyEmailId: "reply", draftsMailboxId: "drafts" });
    expect(mockOnRestore).toHaveBeenCalledWith({
      mode: "reply",
      messageId: "original",
      restore: {
        fields: { to: "peer@solace.test", cc: "", bcc: "", subject: "Re: Plans", body: "My reply", htmlBody: "" },
        attachments: [attachment],
        identityId: "self",
        sendAt: null,
        answersMasked: false,
        draftId: "reply",
        replyContext: lineage,
      },
    });
  });

  it.each(["before Undo", "while the send is being canceled"])("brings nothing back when the account signs out %s", async (when) => {
    let cancel: (() => void) | undefined;
    mockCancelHeldSubmission.mockImplementationOnce(() => new Promise((resolve) => { cancel = () => resolve("canceled"); }));
    await send("reply", { maxDelayedSendSeconds: 600 });
    const options = mockToast.mock.calls.at(-1)?.[2] as { action: { onPress: () => void } };
    mockToast.mockClear();
    if (when === "before Undo") await closeSessionData();
    await act(async () => { options.action.onPress(); await settle(); });
    expect(mockCancelHeldSubmission).toHaveBeenCalledTimes(when === "before Undo" ? 0 : 1);
    await closeSessionData();
    activateSessionData("next");
    await act(async () => { cancel?.(); await settle(); });
    mockCancelHeldSubmission.mockReset();
    mockCancelHeldSubmission.mockResolvedValue("canceled");
    expect(mockOnRestore).not.toHaveBeenCalled();
    expect(mockToast).not.toHaveBeenCalled();
    expect(queryClient.isMutating()).toBe(0);
  });

  it("says nothing when canceling the send fails after the account signed out", async () => {
    let refuse: (() => void) | undefined;
    mockCancelHeldSubmission.mockImplementationOnce(() => new Promise((_resolve, reject) => { refuse = () => reject(new Error("Offline")); }));
    await send("reply", { maxDelayedSendSeconds: 600 });
    const options = mockToast.mock.calls.at(-1)?.[2] as { action: { onPress: () => void } };
    mockToast.mockClear();
    await act(async () => { options.action.onPress(); await settle(); });
    await closeSessionData();
    activateSessionData("next");
    await act(async () => { refuse?.(); await settle(); });
    expect(mockToast).not.toHaveBeenCalled();
  });

  it.each(["moved", "refused"])("says nothing to the next account when a copy left in Sent is %s", async (outcome) => {
    let answer: (() => void) | undefined;
    mockCancelHeldSubmission.mockResolvedValueOnce("canceledInSent");
    mockMoveCanceledSendToDrafts.mockImplementationOnce(() => new Promise((resolve, reject) => {
      answer = () => (outcome === "moved" ? resolve(undefined) : reject(new Error("Offline")));
    }));
    await send(undefined, { maxDelayedSendSeconds: 600 });
    const options = mockToast.mock.calls.at(-1)?.[2] as { action: { onPress: () => void } };
    await act(async () => { options.action.onPress(); await settle(); });
    const notice = mockToast.mock.calls.at(-1)?.[2] as { action: { onPress: () => void } };
    await act(async () => { notice.action.onPress(); await settle(); });
    mockToast.mockClear();
    await closeSessionData();
    activateSessionData("next");
    await act(async () => { answer?.(); notice.action.onPress(); await settle(); });
    expect(mockToast).not.toHaveBeenCalled();
    expect(mockMoveCanceledSendToDrafts).toHaveBeenCalledTimes(1);
  });

  it("counts an undone message as unsaved work until compose shows it, also from its draft", async () => {
    await send("reply", { attachments: [attachment], maxDelayedSendSeconds: 600 });
    const options = mockToast.mock.calls.at(-1)?.[2] as { action: { onPress: () => void } };
    await act(async () => { options.action.onPress(); await settle(); });
    expect(queryClient.isMutating()).toBe(1);
    expect(findOutgoingDraft("reply")?.request).toBe(mockOnRestore.mock.calls[0]?.[0]);
    settleReopenedMessage(mockOnRestore.mock.calls[0]?.[0]);
    await act(settle);
    expect(queryClient.isMutating()).toBe(0);
  });

  it.each([["sealed-copy", "sealed-copy"], ["", null]])("looks a scheduled message's copy up by its keyword when its id is not known, found as %p", async (copyEmailId, draftId) => {
    mockSendMessage.mockResolvedValueOnce({ emailId: "", threadId: null, submissionId: "submission" });
    mockFindScheduledCopy.mockResolvedValueOnce(copyEmailId);
    await send(undefined, { sendAt: toHoldUntil(new Date(Date.now() + 3_600_000)), maxDelayedSendSeconds: 604_800 });
    const [message, , options] = mockToast.mock.calls.at(-1) as FailureToast;
    expect(message).toMatch(/^Scheduled for /);
    await act(async () => { options.action.onPress(); await settle(); });
    expect(mockFindScheduledCopy).toHaveBeenCalledWith(expect.anything(), "submission");
    expect(mockCancelHeldSubmission).toHaveBeenCalledWith(expect.anything(), { submissionId: "submission", copyEmailId, draftsMailboxId: "drafts" });
    expect(mockOnRestore).toHaveBeenCalledWith(expect.objectContaining({ restore: expect.objectContaining({ draftId }) }));
  });

  it("says when it is too late to undo", async () => {
    mockCancelHeldSubmission.mockResolvedValueOnce("sent");
    await send(undefined, { maxDelayedSendSeconds: 600 });
    const options = mockToast.mock.calls.at(-1)?.[2] as { action: { onPress: () => void } };
    await act(async () => {
      options.action.onPress();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(mockToast).toHaveBeenLastCalledWith("Too late to undo. The message was sent.", "info");
    expect(mockOnRestore).not.toHaveBeenCalled();
  });

  it("says the copy is still in Sent and retries the move when the cancel could not move it", async () => {
    mockCancelHeldSubmission.mockResolvedValueOnce("canceledInSent");
    await send(undefined, { maxDelayedSendSeconds: 600 });
    const options = mockToast.mock.calls.at(-1)?.[2] as { action: { onPress: () => void } };
    await act(async () => {
      options.action.onPress();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const [message, variant, notice] = mockToast.mock.calls.at(-1) as [string, string, { action: { label: string; onPress: () => void } }];
    expect([message, variant, notice.action.label]).toEqual([CANCELED_SEND_IN_SENT_NOTICE, "error", "Retry"]);
    expect(mockOnRestore).toHaveBeenCalled();
    await act(async () => {
      notice.action.onPress();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(mockMoveCanceledSendToDrafts).toHaveBeenCalledWith(expect.anything(), { copyEmailId: "reply", draftsMailboxId: "drafts" });
    expect(mockToast).toHaveBeenLastCalledWith("Moved to Drafts.", "success");
  });

  it("sends the body as typed, so a signature the user deleted stays deleted", async () => {
    const settings: MailComposeSettings = {
      ...DEFAULT_MAIL_COMPOSE_SETTINGS,
      signatures: [{ id: "s-work", name: "Work", body: "Alex Doe" }],
      signatureDefaults: [{ identityId: "self", newMessage: "s-work", replyForward: "s-work" }],
    };
    await send("reply", { body: "Thanks\n\nOn Monday, Sam wrote:\n> Hello", settings });
    expect(resolveOutgoingMessageBody).toHaveBeenCalledWith(
      expect.objectContaining({ plaintext: "Thanks\n\nOn Monday, Sam wrote:\n> Hello" }),
    );
  });

  it("sends at once without a hold when the server can't delay mail", async () => {
    const submitted = await send(undefined);
    expect(submitted?.hold).toBeUndefined();
  });

  const IMAGE = "data:image/png;base64,iVBORw0KGgo=";
  const plaintextBody = {
    kind: "plaintext" as const,
    textBody: "external",
    encrypted: false as const,
    contentFingerprint: "c".repeat(64),
    isCurrent: () => true,
    sentCopyCiphertext: { blobId: "self-copy", size: 100 },
  };

  it("sends the editor's latest HTML with a text alternative, after waiting for quoted images", async () => {
    const flushBody = jest.fn(async () => "<p>Thanks, <strong>Sam</strong></p><ul><li>Friday</li></ul><p>stale-quote</p>");
    const finalizeQuotedImages = jest.fn(async (html: string) => html.replace("<p>stale-quote</p>", ""));
    await send("reply", { htmlBody: "<p>Thanks</p>", body: "Thanks", flushBody, finalizeQuotedImages });
    expect(flushBody).toHaveBeenCalledTimes(1);
    expect(resolveOutgoingMessageBody).toHaveBeenCalledWith(
      expect.objectContaining({
        plaintext: "Thanks, Sam\n\n- Friday",
        html: "<p>Thanks, <strong>Sam</strong></p><ul><li>Friday</li></ul>",
      }),
    );
  });

  it("sends no HTML and skips the editor in plain-text compose", async () => {
    const flushBody = jest.fn(async () => "<p>Rich</p>");
    await send(undefined, {
      htmlBody: "<p>Rich</p>",
      body: "Plain **as typed**",
      flushBody,
      settings: { ...DEFAULT_MAIL_COMPOSE_SETTINGS, plainTextMode: true },
    });
    expect(flushBody).not.toHaveBeenCalled();
    expect(resolveOutgoingMessageBody).toHaveBeenCalledWith(
      expect.objectContaining({ plaintext: "Plain **as typed**", html: undefined }),
    );
  });

  it("uploads an inserted image beside the HTML that cites it for an outside recipient", async () => {
    jest.mocked(resolveOutgoingMessageBody).mockResolvedValue(plaintextBody);
    const submitted = await send(undefined, {
      recipient: "peer@example.com",
      htmlBody: `<p>Look <img src="${IMAGE}" alt="chart.png"></p>`,
      body: "Look",
    });
    const sealedInput = jest.mocked(resolveOutgoingMessageBody).mock.calls[0]?.[0];
    const cid = /src="cid:([^"]+)"/.exec(sealedInput?.html ?? "")?.[1];
    expect(cid).toBe("0.test-session@solace");
    expect(sealedInput?.html).not.toContain("data:image");
    expect(sealedInput?.mimeAttachments).toEqual([
      expect.objectContaining({ filename: "chart.png", contentType: "image/png", cid, disposition: "inline" }),
    ]);
    expect(mockUploadBlob).toHaveBeenCalledWith(expect.anything(), expect.any(Uint8Array), "image/png", expect.any(Function));
    expect(submitted?.htmlBody).toBe(sealedInput?.html);
    expect(submitted?.attachments).toEqual([
      { blobId: "plain-blob", name: "chart.png", type: "image/png", size: 8, disposition: "inline", cid },
    ]);
    // The self-sealed Sent copy keeps the image embedded, like the encrypted mail.
    expect(sealedInput?.sentCopyContent).toEqual(
      expect.objectContaining({ html: `<p>Look <img src="${IMAGE}" alt="chart.png"></p>`, attachments: [] }),
    );
  });

  it("gives an inserted image the same id when a failed send is tried again", async () => {
    jest.mocked(resolveOutgoingMessageBody).mockResolvedValue(plaintextBody);
    mockSendMessage.mockRejectedValueOnce(new Error(UNKNOWN_SUBMISSION));
    const photo = { recipient: "peer@example.com", htmlBody: `<p><img src="${IMAGE}" alt="chart.png"></p>`, body: "" };
    await send(undefined, photo);
    await send(undefined, { ...photo, sends: 2 });
    const [first, again] = jest.mocked(resolveOutgoingMessageBody).mock.calls.map(([input]) => input.html);
    expect(first).toContain("cid:");
    expect(again).toBe(first);
  });

  it("refuses encrypted mail whose embedded images pass what the reader can show", async () => {
    const big = `data:image/png;base64,${"A".repeat(8 * 1024 * 1024)}`;
    await send(undefined, { htmlBody: `<p><img src="${big}" alt="huge.png"></p>`, body: "", expectSend: false });
    expect(resolveOutgoingMessageBody).not.toHaveBeenCalled();
    expect(mockSetError).toHaveBeenLastCalledWith(expect.stringContaining("too large to send encrypted"));
  });

  it("sends the seeded HTML when the editor answers before it has loaded", async () => {
    await send("reply", { htmlBody: "<p>Seeded</p>", body: "Seeded", flushBody: jest.fn(async () => "") });
    expect(resolveOutgoingMessageBody).toHaveBeenCalledWith(expect.objectContaining({ html: "<p>Seeded</p>" }));
  });

  it("keeps inserted images inside encrypted mail as data URLs", async () => {
    await send(undefined, { htmlBody: `<p><img src="${IMAGE}" alt="chart.png"></p>`, body: "" });
    const sealedInput = jest.mocked(resolveOutgoingMessageBody).mock.calls[0]?.[0];
    expect(sealedInput?.html).toContain(IMAGE);
    expect(sealedInput?.mimeAttachments).toEqual([]);
    expect(mockUploadBlob).not.toHaveBeenCalled();
  });
});
