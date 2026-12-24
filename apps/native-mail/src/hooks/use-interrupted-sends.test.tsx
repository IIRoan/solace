/** @jest-environment jsdom */

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Alert } from "react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  clearMailSendAttempts,
  confirmJmapSend,
  EARLIER_VERSION,
  EARLIER_VERSION_SCHEDULED,
  getMailSendAttemptStore,
  hasUnansweredMailSend,
  refusedRecipientsNotice,
  UNKNOWN_SUBMISSION,
  type JmapMethodCallLike,
  type JmapRequest,
} from "@workspace/calendar-core";
import { activateSessionData, closeSessionData } from "@workspace/native-core/lib/session-data-lifecycle";
import type { ComposeRequest } from "@/lib/mail/compose-request";
import type { MailRuntime } from "@/lib/mail/mail-runtime";
import { deviceFiles, deviceKeychain, deviceState, fileSystem } from "@/lib/mail/device-files.fixture";
import { findOutgoingDraft } from "@/lib/mail/outgoing-messages";
import { noteOutgoingEdit } from "@/lib/mail/outgoing-message-store";
import { clearMailOfflineSnapshot, loadMailOfflineSnapshot, MAIL_OFFLINE_SNAPSHOT_FILE } from "@/lib/mail/mail-offline-store";
import { holdVaultUnlock, releaseVaultUnlock } from "@/lib/mail/vault-unlock-gate";
import { MailComposeProvider, useMailCompose } from "@/providers/MailComposeProvider";
import { useInterruptedSends } from "./use-interrupted-sends";

type Fixture = typeof import("@/lib/mail/device-files.fixture");
type Sheet = { visible: boolean; request: ComposeRequest | null };
let mockSheet: Sheet;
let mockTimezone: string;
const mockToast = jest.fn();

jest.mock("react-native", () => ({ Alert: { alert: jest.fn() } }));
jest.mock("expo-file-system", () => jest.requireActual<Fixture>("@/lib/mail/device-files.fixture").fileSystem);
jest.mock("expo-file-system/legacy", () => jest.requireActual<Fixture>("@/lib/mail/device-files.fixture").legacyFileSystem);
jest.mock("expo-secure-store", () => jest.requireActual<Fixture>("@/lib/mail/device-files.fixture").secureStore);
jest.mock("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
jest.mock("@workspace/native-core/providers/AuthProvider", () => ({ useAuth: () => ({ isAuthenticated: true }) }));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({ WorkspaceThemeScope: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({ useToast: () => ({ toast: mockToast }) }));
jest.mock("@workspace/native-core/hooks/use-user-timezone", () => ({ useUserTimezone: () => mockTimezone }));
jest.mock("@workspace/native-core/hooks/use-user-time-format", () => ({ useUserTimeFormat: () => "24h" }));
jest.mock("./use-mail-list-settings", () => ({ useMailListSettings: () => ({ settings: { undoToastDurationMs: 5000 } }) }));
jest.mock("@/components/mail/ComposeSheet", () => ({ ComposeSheet: (props: Sheet) => { mockSheet = props; return null; } }));
jest.mock("@/lib/mail/mail-api", () => ({}));
jest.mock("@workspace/native-core/lib/api", () => ({ mailApiService: {} }));

const TOKEN = "b".repeat(32);
const SCOPE = `compose:${TOKEN}`;
const file = { id: "report", name: "Salary review.pdf", type: "application/pdf", size: 3, bytes: new Uint8Array([7, 8, 9]) };
const message = {
  sendScope: SCOPE,
  mode: "reply" as const,
  messageId: "original",
  fields: { to: "peer@solace.test", cc: "", bcc: "", subject: "Quarterly plans", body: "Typed just now", htmlBody: "" },
  identityId: "self",
  replyContext: { threadId: "conversation", inReplyTo: ["original@solace.test"], references: ["original@solace.test"] },
  answersMasked: true,
  sendAt: null,
  draft: { draftId: "draft-final", saved: true },
  attachments: [file],
};

const SUBMISSION = { accountId: "account", messageId: "sent@solace.test", fingerprint: "a".repeat(64), submissionToken: TOKEN, requestedAt: 1_760_000_000_000, hasSentCopy: false, acknowledged: null };
const NOT_READ = "A message was still being sent when Solace closed, and this device can't read its copy. It may have gone out, so check Sent.";

type Launch = { core: typeof import("@workspace/calendar-core"); store: typeof import("@/lib/mail/outgoing-message-store") };

/** Runs in modules of its own, so nothing but the disk and the keychain is left of it. */
async function inAnEarlierLaunch(run: (launch: Launch) => Promise<unknown>, accountId = "owner") {
  await jest.isolateModulesAsync(async () => {
    const session = jest.requireActual<typeof import("@workspace/native-core/lib/session-data-lifecycle")>("@workspace/native-core/lib/session-data-lifecycle");
    session.activateSessionData(accountId);
    await run({
      core: jest.requireActual<Launch["core"]>("@workspace/calendar-core"),
      store: jest.requireActual<Launch["store"]>("@/lib/mail/outgoing-message-store"),
    });
  });
}

/** The connection was open when the app ended, so only the server knows whether it took the message. */
async function submit({ core, store }: Launch, room = Infinity) {
  await store.saveOutgoingMessage(message);
  deviceState.room = room;
  Object.assign(core.getMailSendAttemptStore("account").get(SCOPE, "self@solace.test"), SUBMISSION, { mayHaveSubmitted: true });
  await store.noteOutgoingAttempt(SCOPE);
  deviceState.room = Infinity;
}

type Server = { online: boolean; accepted: boolean; scheduledFor?: string; refusesCleanup?: boolean; delivered?: Record<string, "yes" | "no"> };

function mailbox(server: Server) {
  const destroyed: unknown[] = [];
  const request = jest.fn<ReturnType<JmapRequest>, Parameters<JmapRequest>>(async (_using, [call]) => {
    if (!server.online || !call) throw new TypeError("Network request failed");
    const [method, params, id] = call;
    const deliveryStatus = Object.fromEntries(Object.entries(server.delivered ?? {}).map(([address, delivered]) => [address, { delivered, smtpReply: delivered === "no" ? "550 5.1.2 Unknown" : "250 2.1.5 Queued" }]));
    const reply = (result: Record<string, unknown>) => ({ methodResponses: [[method, result, id] as JmapMethodCallLike] });
    if (method === "EmailSubmission/query") return reply({ ids: server.accepted ? ["queued"] : [], total: server.accepted ? 1 : 0, position: 0 });
    if (method === "EmailSubmission/get") return reply({ list: [{ id: "queued", emailId: "sent", undoStatus: server.scheduledFor ? "pending" : "final", envelope: { mailFrom: { parameters: { ENVID: TOKEN, HOLDUNTIL: server.scheduledFor } } }, deliveryStatus }] });
    if (params.destroy) {
      if (server.refusesCleanup) throw new Error("Cleanup failed");
      destroyed.push(params.destroy);
      return reply({ destroyed: params.destroy });
    }
    return reply({ ids: [], total: 0, position: 0, list: [] });
  });
  const confirmSend: MailRuntime["client"]["confirmSend"] = async (_session, record, input) => {
    const store = getMailSendAttemptStore("account");
    store.restore(input.sendScope, record);
    return confirmJmapSend(input, { attempt: store.get(input.sendScope, ""), mailAccountId: "account", submissionAccountId: "account", policy: null, request, onCleanupError: () => undefined });
  };
  const cancelHeldSubmission = jest.fn(async () => "canceled");
  const runtime = { client: { confirmSend, cancelHeldSubmission }, session: {}, mailboxes: [{ id: "drafts", role: "drafts" }] } as unknown as MailRuntime; // Only the lookup and the cancel of an earlier send are exercised.
  return { runtime, destroyed, request, cancelHeldSubmission };
}

describe("a message that was being sent when the app ended", () => {
  let root: Root;
  let queryClient: QueryClient;
  let openCompose: (request?: ComposeRequest) => void;

  beforeEach(async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    jest.clearAllMocks();
    releaseVaultUnlock();
    mockTimezone = "Europe/Amsterdam";
    clearMailSendAttempts();
    deviceFiles.clear();
    Object.assign(deviceState, { locked: false, room: Infinity, cutsShort: false });
    root = createRoot(document.createElement("div"));
    queryClient = new QueryClient();
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    await closeSessionData();
    queryClient.clear();
    jest.useRealTimers();
  });

  function Mailbox({ runtime }: { runtime: MailRuntime | undefined }) {
    ({ openCompose } = useMailCompose());
    useInterruptedSends(runtime);
    return null;
  }

  const stored = () => [...deviceFiles.keys()].filter((name) => name.includes("mail-outgoing"));
  async function until(done: () => boolean) {
    for (let turn = 0; turn < 200 && !done(); turn += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    expect(done()).toBe(true);
  }

  /** The next launch: the mailbox opens for `accountId`. */
  async function launch(server: Server, accountId = "owner") {
    activateSessionData(accountId);
    const opened = mailbox(server);
    await show(opened.runtime);
    return opened;
  }
  const show = (runtime: MailRuntime | undefined) => act(async () => root.render(
    <QueryClientProvider client={queryClient}><MailComposeProvider><Mailbox runtime={runtime} /></MailComposeProvider></QueryClientProvider>,
  ));
  const openDraft = (messageId: string) => act(async () => openCompose({ mode: "draft", messageId }));
  const toastOptions = () => mockToast.mock.calls[0]?.[2] as { duration: null; action: { onPress: () => void }; onDismiss: () => void };

  it("keeps nothing readable on the device", async () => {
    await inAnEarlierLaunch(submit);
    expect(stored()).toHaveLength(2);
    const onDisk = [...deviceFiles].map(([name, content]) => name + (typeof content === "string" ? content : Buffer.from(content).toString("latin1"))).join("\n");
    for (const secret of ["Quarterly plans", "Typed just now", "peer@solace.test", "Salary review", "draft-final", String.fromCharCode(...file.bytes)])
      expect(onDisk).not.toContain(secret);
  });

  it("is settled quietly when the server took it: its draft goes, and so does the copy on the device", async () => {
    await inAnEarlierLaunch(submit);
    const { destroyed } = await launch({ online: true, accepted: true });
    await until(() => stored().length === 0);
    expect(mockToast.mock.calls).toEqual([["Your message was sent."]]);
    expect(destroyed).toEqual([["draft-final"]]);
  });

  it.each([{ online: false, accepted: true }, { online: true, accepted: false }])("still says it may have been sent, with its files, when the server cannot confirm it: %p", async (server) => {
    await inAnEarlierLaunch(submit);
    const { destroyed } = await launch(server);
    await until(() => mockToast.mock.calls.length > 0);
    expect(mockToast.mock.calls[0]?.slice(0, 2)).toEqual(["Couldn't confirm your message was sent.", "error"]);
    expect(toastOptions().duration).toBeNull();
    toastOptions().onDismiss();
    expect(jest.mocked(Alert.alert).mock.calls[0]?.slice(0, 2)).toEqual([
      "This message may have been sent",
      "Check Sent before you send it again. Your message is in Drafts, but attachments aren't saved with drafts.",
    ]);
    // Its draft is this message, so opening that one brings it back whole and in the scope that only looks it up.
    await act(async () => openCompose({ mode: "draft", messageId: "draft-final" }));
    expect(mockSheet).toMatchObject({
      visible: true,
      request: { mode: "reply", messageId: "original", restore: { fields: message.fields, attachments: [file], replyContext: message.replyContext, answersMasked: true, draftId: "draft-final", draftSaved: true, sendScope: SCOPE, error: UNKNOWN_SUBMISSION } },
    });
    expect(hasUnansweredMailSend(SCOPE)).toBe(true);
    expect(destroyed).toEqual([]);
    expect(stored()).toHaveLength(2);
  });

  it("is asked about only once this device is unlocked, and counts as unsaved until then", async () => {
    await inAnEarlierLaunch(submit);
    holdVaultUnlock();
    const { request } = await launch({ online: true, accepted: true });
    await until(() => queryClient.isMutating() > 0);
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(request).not.toHaveBeenCalled();
    expect(mockToast).not.toHaveBeenCalled();
    releaseVaultUnlock();
    await until(() => queryClient.isMutating() === 0);
    expect(mockToast.mock.calls).toEqual([["Your message was sent."]]);
  });

  it("names the scheduled time in the account's time zone when that loads during the wait", async () => {
    await inAnEarlierLaunch(submit);
    mockTimezone = "America/New_York";
    holdVaultUnlock();
    const { runtime } = await launch({ online: true, accepted: true, scheduledFor: "2099-01-10T14:00:00Z" });
    await until(() => queryClient.isMutating() > 0);
    mockTimezone = "Europe/Amsterdam";
    await show(runtime);
    releaseVaultUnlock();
    await until(() => mockToast.mock.calls.length > 0);
    expect(mockToast.mock.calls[0]?.[0]).toBe("Scheduled for Jan 10, 2099, 15:00");
  });

  it("is offered again after a while when this device cannot unlock, without a question that would hang or be refused", async () => {
    await inAnEarlierLaunch(submit);
    holdVaultUnlock();
    const timers = jest.spyOn(globalThis, "setTimeout");
    const giveUp = () => timers.mock.calls.find(([, delay]) => delay === 10_000)?.[0];
    const { request } = await launch({ online: true, accepted: true });
    await until(() => Boolean(giveUp()));
    expect(mockToast).not.toHaveBeenCalled();
    await act(async () => giveUp()?.());
    timers.mockRestore();
    await until(() => mockToast.mock.calls.length > 0);
    expect(mockToast.mock.calls[0]?.slice(0, 2)).toEqual(["Couldn't confirm your message was sent.", "error"]);
    expect(request).not.toHaveBeenCalled();
    expect(hasUnansweredMailSend(SCOPE)).toBe(true);
    expect(queryClient.isMutating()).toBe(1);
  });

  it("holds its draft back before the mailbox is there to ask", async () => {
    await inAnEarlierLaunch(submit);
    activateSessionData("owner");
    await show(undefined);
    await until(() => Boolean(findOutgoingDraft("draft-final")));
    await act(async () => openCompose({ mode: "draft", messageId: "draft-final" }));
    expect(mockSheet.visible).toBe(false);
    expect(mockToast.mock.calls).toEqual([["This message is still being sent.", "info"]]);
    mockToast.mockClear();
    const { runtime } = mailbox({ online: true, accepted: true });
    await show(runtime);
    await until(() => mockToast.mock.calls.length > 0);
    expect(mockToast.mock.calls).toEqual([["Your message was sent."]]);
  });

  it("opens no draft before it is known which ones an earlier launch was sending, and then every other one", async () => {
    await inAnEarlierLaunch(submit);
    activateSessionData("owner");
    await show(undefined);
    await openDraft("draft-final");
    await until(() => mockToast.mock.calls.length > 0);
    expect(mockSheet.visible).toBe(false);
    expect(mockToast.mock.calls).toEqual([["This message is still being sent.", "info"]]);
    await openDraft("draft-other");
    expect(mockSheet).toMatchObject({ visible: true, request: { mode: "draft", messageId: "draft-other" } });
  });

  it("lets a draft that waited for that go when another message was opened meanwhile", async () => {
    await inAnEarlierLaunch(submit);
    activateSessionData("owner");
    await show(undefined);
    await act(async () => { openCompose({ mode: "draft", messageId: "draft-other" }); openCompose({ to: "peer@solace.test" }); });
    await until(() => Boolean(findOutgoingDraft("draft-final")));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(mockSheet.request).toEqual({ to: "peer@solace.test" });
  });

  it("holds its draft back before its files are read", async () => {
    await inAnEarlierLaunch(submit);
    let finishReading: (bytes: Uint8Array) => void = () => undefined;
    const bytes = jest.spyOn(fileSystem.File.prototype, "bytes").mockReturnValueOnce(new Promise((resolve) => { finishReading = resolve; }));
    await launch({ online: true, accepted: true });
    await until(() => bytes.mock.calls.length > 0);
    await openDraft("draft-final");
    finishReading(new Uint8Array());
    bytes.mockRestore();
    expect(mockSheet.visible).toBe(false);
    expect(mockToast.mock.calls).toEqual([["This message is still being sent.", "info"]]);
  });

  it("opens no draft while it cannot be read, and is settled as soon as it can", async () => {
    await inAnEarlierLaunch(submit);
    deviceState.locked = true;
    await launch({ online: true, accepted: true });
    await openDraft("draft-final");
    await until(() => mockToast.mock.calls.length > 0);
    expect(mockToast.mock.calls).toEqual([["Solace can't open drafts yet. Try again in a moment.", "error"]]);
    mockToast.mockClear();
    deviceState.locked = false;
    await openDraft("draft-final");
    await until(() => stored().length === 0);
    expect(mockSheet.visible).toBe(false);
    expect(mockToast.mock.calls).toContainEqual(["Your message was sent."]);
  });

  /** Runs the one timed retry of a record that could not be read. */
  async function launchAndRetry(server: Server, beforeRetry: () => void = () => undefined) {
    const timers = jest.spyOn(globalThis, "setTimeout");
    const retry = () => timers.mock.calls.find(([, delay]) => delay === 30_000)?.[0];
    await launch(server);
    await until(() => Boolean(retry()));
    beforeRetry();
    await act(async () => retry()?.());
    timers.mockRestore();
  }

  it("is read again after a while when it could not be at the start, without a draft being tapped", async () => {
    await inAnEarlierLaunch(submit);
    deviceState.locked = true;
    await launchAndRetry({ online: true, accepted: true }, () => { deviceState.locked = false; });
    await until(() => stored().length === 0);
    expect(mockToast.mock.calls).toEqual([["Your message was sent."]]);
  });

  it("keeps no draft closed when it stays unreadable: the user is told once, and it is settled in the launch that can read it", async () => {
    await inAnEarlierLaunch(submit);
    deviceState.locked = true;
    await launchAndRetry({ online: true, accepted: true });
    await until(() => mockToast.mock.calls.length > 0);
    expect(mockToast.mock.calls).toEqual([[NOT_READ, "error", { duration: null }]]);
    await openDraft("draft-other");
    expect(mockSheet).toMatchObject({ visible: true, request: { mode: "draft", messageId: "draft-other" } });
    await until(() => stored().some((name) => name.endsWith(".reported")));

    // The launch after neither waits for it nor mentions it again.
    await inAnEarlierLaunch(async ({ store }) => { expect(await store.readOutgoingMessages()).toEqual({ messages: [], unread: [], damaged: false }); });
    expect(stored().filter((name) => name.endsWith(".json"))).toHaveLength(1);
    deviceState.locked = false;
    await inAnEarlierLaunch(async ({ store }) => { expect((await store.readOutgoingMessages()).messages).toMatchObject([{ sendScope: SCOPE }]); });
    expect(stored()).toHaveLength(2);
  });

  it("keeps no draft closed either when the device can't even store that the user was told", async () => {
    await inAnEarlierLaunch(submit);
    Object.assign(deviceState, { locked: true, room: -1 });
    await launchAndRetry({ online: true, accepted: true });
    await until(() => mockToast.mock.calls.length > 0);
    await openDraft("draft-other");
    expect(mockSheet).toMatchObject({ visible: true, request: { mode: "draft", messageId: "draft-other" } });
    expect(mockToast.mock.calls).toEqual([[NOT_READ, "error", { duration: null }]]);
  });

  it("does not let one unreadable message hide another", async () => {
    await inAnEarlierLaunch(submit);
    const unreadable = `file:///cache/mail-outgoing/${"c".repeat(32)}.json`;
    deviceFiles.set(unreadable, new Uint8Array([0xff]));
    await launchAndRetry({ online: true, accepted: true });
    await until(() => mockToast.mock.calls.length > 1);
    expect(mockToast.mock.calls).toEqual([["Your message was sent."], [NOT_READ, "error", { duration: null }]]);
    expect(stored()).toContain(unreadable);
  });

  it.each([
    ["cut short", (sealed: string) => sealed.slice(0, 40)],
    ["changed", (sealed: string) => sealed.replace(/"ciphertext":"..../, '"ciphertext":"AAAA')],
  ])("is deleted with one word to the user when its copy is %s", async (_damage, damage) => {
    await inAnEarlierLaunch(submit);
    const [name = ""] = stored().filter((entry) => entry.endsWith(".json"));
    deviceFiles.set(name, damage(String(deviceFiles.get(name))));
    await launch({ online: true, accepted: true });
    await until(() => stored().length === 0 && mockToast.mock.calls.length > 0);
    await openDraft("draft-final");
    expect(mockSheet.visible).toBe(true);
    expect(mockToast.mock.calls).toEqual([[NOT_READ, "error", { duration: null }]]);
  });

  it("goes without a word when its first copy was cut short, because it never left compose", async () => {
    deviceFiles.set(`file:///cache/mail-outgoing/${TOKEN}.json.tmp`, "{");
    await launch({ online: true, accepted: false });
    await until(() => stored().length === 0);
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(mockToast).not.toHaveBeenCalled();
  });

  it("goes without a word when its key went with a sign-out", async () => {
    await inAnEarlierLaunch(submit);
    deviceKeychain.clear();
    await launch({ online: true, accepted: true });
    await until(() => stored().length === 0);
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(mockToast).not.toHaveBeenCalled();
  });

  it("is settled once when the mailbox is read again while its copy is still being opened", async () => {
    await inAnEarlierLaunch(submit);
    activateSessionData("owner");
    const server = { online: false, accepted: true };
    await act(async () => {
      for (const { runtime } of [mailbox(server), mailbox(server)]) {
        root.render(<QueryClientProvider client={queryClient}><MailComposeProvider><Mailbox runtime={runtime} /></MailComposeProvider></QueryClientProvider>);
        await Promise.resolve();
      }
    });
    await until(() => mockToast.mock.calls.length > 0);
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(mockToast).toHaveBeenCalledTimes(1);
  });

  it("is announced as scheduled while it waits, and Undo brings it back whole", async () => {
    await inAnEarlierLaunch(submit);
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().replace(/\.\d{3}Z$/, "Z");
    const { cancelHeldSubmission } = await launch({ online: true, accepted: true, scheduledFor: tomorrow });
    await until(() => mockToast.mock.calls.length > 0);
    expect(mockToast.mock.calls.map(([text]) => text)).toEqual([expect.stringMatching(/^Scheduled for /)]);
    await act(async () => toastOptions().action.onPress());
    await until(() => mockSheet.visible);
    expect(cancelHeldSubmission).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ submissionId: "queued" }));
    expect(mockSheet.request).toMatchObject({ mode: "reply", restore: { fields: message.fields, attachments: [file], draftId: "sent" } });
    expect(mockSheet.request?.restore?.error).toBeUndefined();
  });

  it("calls the version before its last edits scheduled while it waits", async () => {
    await inAnEarlierLaunch(async (app) => {
      await submit(app);
      await app.store.saveOutgoingMessage({ ...message, fields: { ...message.fields, body: "Changed later" } });
    });
    await launch({ online: true, accepted: true, scheduledFor: new Date(Date.now() + 86_400_000).toISOString() });
    await until(() => mockToast.mock.calls.length > 0);
    expect(mockToast.mock.calls[0]?.[0]).toBe("An earlier version is scheduled, without your last changes.");
    await act(async () => toastOptions().action.onPress());
    expect(mockSheet.request?.restore?.error).toBe(EARLIER_VERSION_SCHEDULED);
  });

  it.each([
    ["is scheduled", 86_400_000, EARLIER_VERSION_SCHEDULED],
    ["was sent", -1_000, EARLIER_VERSION],
  ])("says its earlier version %s in the launch after, by the time it goes out", async (what, inMs, error) => {
    await inAnEarlierLaunch(async (app) => {
      await submit(app);
      await app.store.saveOutgoingMessage({ ...message, fields: { ...message.fields, body: "Changed later" } });
      app.core.clearMailSendAttempts();
      await app.store.noteOutgoingAttempt(SCOPE, { scheduledFor: new Date(Date.now() + inMs).toISOString() });
    });
    await launch({ online: true, accepted: false });
    await until(() => mockToast.mock.calls.length > 0);
    expect(mockToast.mock.calls[0]?.[0]).toBe(`An earlier version ${what}, without your last changes.`);
    await act(async () => toastOptions().action.onPress());
    expect(mockSheet.request?.restore?.error).toBe(error);
  });

  it.each([
    ["only its send time changed and nobody looked it up yet", { sendAt: "2099-01-01T09:00:00Z" }, false],
    ["only its send time changed", { sendAt: "2099-01-01T09:00:00Z" }, true],
    ["nothing kept here shows what changed", {}, true],
  ])("says its earlier version was sent when %s", async (_what, change, lookedUp) => {
    await inAnEarlierLaunch(async (app) => {
      await submit(app);
      await app.store.saveOutgoingMessage({ ...message, ...change });
      if (!lookedUp) return;
      app.core.clearMailSendAttempts();
      await app.store.noteOutgoingAttempt(SCOPE, { scheduledFor: null });
    });
    await launch({ online: true, accepted: true });
    await until(() => mockToast.mock.calls.length > 0);
    expect(mockToast.mock.calls[0]?.[0]).toBe("An earlier version was sent, without your last changes.");
    await act(async () => toastOptions().action.onPress());
    expect(mockSheet.request?.restore).toMatchObject({ ...change, error: EARLIER_VERSION });
  });

  it("says it may have gone out when the device was too full to write its submission down, also in the launch after it was edited", async () => {
    await inAnEarlierLaunch((app) => submit(app, 0));
    await inAnEarlierLaunch(({ store }) => store.noteOutgoingEdit(SCOPE, { fields: { ...message.fields, body: "Typed after that" }, identityId: "self", attachments: [file], draft: message.draft }));
    const { request } = await launch({ online: true, accepted: true });
    await until(() => mockToast.mock.calls.length > 0);
    expect(mockToast.mock.calls[0]?.[0]).toBe("Couldn't confirm your message was sent.");
    expect(request).not.toHaveBeenCalled();
    await openDraft("draft-final");
    expect(mockSheet.request?.restore).toMatchObject({ fields: { body: "Typed after that" }, attachments: [file], error: expect.stringContaining("so it may have gone out") });
  });

  it.each([false, true])("asks the server when the device got too full only after its submission was written down, unreadable by then: %p", async (locked) => {
    await inAnEarlierLaunch(async (app) => {
      await submit(app);
      Object.assign(deviceState, { room: 0, locked });
      await app.store.noteOutgoingAttempt(SCOPE);
      Object.assign(deviceState, { room: Infinity, locked: false });
    });
    const { request } = await launch({ online: true, accepted: true });
    await until(() => mockToast.mock.calls.length > 0);
    expect(mockToast.mock.calls).toEqual([["Your message was sent."]]);
    expect(request).toHaveBeenCalled();
  });

  describe("whose newest text did not fit on the device", () => {
    const newest = { ...message, fields: { ...message.fields, to: "right@solace.test", body: "The newest text" }, draft: { draftId: "draft-final", saved: false } };
    /** The older copy stays, and the newest text only reaches Drafts. */
    async function keepOlderCopy({ store }: Launch, { saved = true, room = Infinity } = {}) {
      await store.saveOutgoingMessage(message);
      deviceState.room = 0;
      await expect(store.saveOutgoingMessage(newest)).rejects.toThrow("No space left");
      deviceState.room = room;
      await store.noteOutgoingDraft(SCOPE, { draftId: saved ? "draft-newest" : "draft-final", saved });
      deviceState.room = Infinity;
    }

    it.each([Infinity, 0])("offers the draft that has it, never the older text over that draft, with room for %p afterwards", async (room) => {
      await inAnEarlierLaunch((app) => keepOlderCopy(app, { room }));
      await launch({ online: true, accepted: false });
      await until(() => mockToast.mock.calls.length > 0);
      expect(mockToast.mock.calls[0]?.[0]).toBe("Couldn't send your message.");
      await openDraft("draft-newest");
      expect(mockSheet.request).toMatchObject({
        mode: "draft",
        messageId: "draft-newest",
        restore: { fields: null, identityId: null, attachments: [file], replyContext: message.replyContext, draftId: "draft-newest", sendScope: SCOPE, error: expect.stringContaining("This device couldn't store your last changes") },
      });
    });

    it("offers the older text with a warning when no draft has it either", async () => {
      await inAnEarlierLaunch((app) => keepOlderCopy(app, { saved: false }));
      await launch({ online: true, accepted: false });
      await until(() => mockToast.mock.calls.length > 0);
      await act(async () => toastOptions().action.onPress());
      expect(mockSheet.request).toMatchObject({ mode: "reply", restore: { fields: message.fields, draftId: "draft-final", error: expect.stringContaining("This device couldn't store your last changes") } });
    });

    it.each([
      ["an edit", "draft-newest", 0],
      ["a send", "draft-newest", 0],
      ["a send", "draft-newest", Infinity],
      ["an edit during the save that replaced it", "draft-replaced", 0],
    ])("still offers that draft after %s that was not stored whole (%s, room for the older text: %p)", async (what, draftId, room) => {
      await inAnEarlierLaunch((app) => keepOlderCopy(app));
      await inAnEarlierLaunch(async ({ store }) => {
        const { sendScope, fields, identityId, attachments } = newest;
        const draft = { draftId, saved: false };
        const edited = { fields: { ...fields, body: "Typed after that" }, identityId, attachments, draft };
        deviceState.room = 0;
        await expect(what === "a send" ? store.saveOutgoingMessage({ ...newest, ...edited }) : store.noteOutgoingEdit(sendScope, edited)).rejects.toThrow("No space left");
        deviceState.room = room;
        if (what === "a send") await store.noteOutgoingDraft(sendScope, draft);
        deviceState.room = Infinity;
      });
      await launch({ online: true, accepted: false });
      await until(() => mockToast.mock.calls.length > 0);
      await act(async () => toastOptions().action.onPress());
      expect(mockSheet.request).toMatchObject({ mode: "draft", messageId: draftId, restore: { fields: null, draftId } });
    });

    it("is settled quietly when that newest text was sent", async () => {
      await inAnEarlierLaunch(async (app) => {
        await keepOlderCopy(app);
        Object.assign(app.core.getMailSendAttemptStore("account").get(SCOPE, "self@solace.test"), SUBMISSION, { mayHaveSubmitted: true });
        await app.store.noteOutgoingAttempt(SCOPE);
      });
      const { destroyed } = await launch({ online: true, accepted: true });
      await until(() => stored().length === 0);
      expect(mockToast.mock.calls).toEqual([["Your message was sent."]]);
      expect(destroyed).toEqual([["draft-newest"]]);
    });

    it("says an earlier version was sent when only the older text was", async () => {
      await inAnEarlierLaunch(async (app) => {
        await submit(app);
        await keepOlderCopy(app);
      });
      await launch({ online: true, accepted: true });
      await until(() => mockToast.mock.calls.length > 0);
      expect(mockToast.mock.calls[0]?.[0]).toBe("An earlier version was sent, without your last changes.");
      await act(async () => toastOptions().action.onPress());
      expect(mockSheet.request).toMatchObject({ mode: "draft", messageId: "draft-newest" });
    });
  });

  it("keeps a file that could not be read for a moment, unlike one the user removed", async () => {
    const photo = { ...file, id: "photo", name: "Photo.jpg", bytes: new Uint8Array([1, 2, 3]) };
    await inAnEarlierLaunch(({ store }) => store.saveOutgoingMessage({ ...message, attachments: [file, photo] }));
    const bytes = jest.spyOn(fileSystem.File.prototype, "bytes").mockRejectedValueOnce(new Error("Device is locked"));
    await launch({ online: true, accepted: false });
    await until(() => mockToast.mock.calls.length > 0);
    bytes.mockRestore();
    await act(async () => toastOptions().action.onPress());
    expect(mockSheet.request?.restore?.attachments).toEqual([photo]);
    // What autosave stores while compose shows neither.
    expect(await noteOutgoingEdit(SCOPE, { fields: { ...message.fields, body: "Typed after that" }, identityId: "self", attachments: [], draft: message.draft })).toBe(true);
    await inAnEarlierLaunch(async ({ store }) => {
      const [left] = (await store.readOutgoingMessages()).messages;
      if (!left) throw new Error("Nothing was left");
      expect(await store.openOutgoingMessage(left)).toMatchObject({ fields: { body: "Typed after that" }, attachments: [file], attachmentsLost: false });
    });
  });

  it("counts a file the device cut short as not stored", async () => {
    await inAnEarlierLaunch(async ({ store }) => {
      Object.assign(deviceState, { room: 5_000, cutsShort: true });
      expect(await store.saveOutgoingMessage({ ...message, attachments: [{ ...file, bytes: new Uint8Array(10_000) }] })).toBe(false);
    });
    expect(stored().filter((name) => name.endsWith(".bin"))).toEqual([]);
  });

  it("keeps the text when only its files do not fit on the device, and says which part is missing", async () => {
    await inAnEarlierLaunch(async ({ store }) => {
      deviceState.room = 5_000;
      expect(await store.saveOutgoingMessage({ ...message, attachments: [file, { ...file, id: "large", bytes: new Uint8Array(10_000) }] })).toBe(false);
      deviceState.room = Infinity;
    });
    await launch({ online: true, accepted: false });
    await until(() => mockToast.mock.calls.length > 0);
    await act(async () => toastOptions().action.onPress());
    expect(mockSheet.request?.restore).toMatchObject({ fields: message.fields, attachments: [file], error: expect.stringContaining("Some attachments couldn't be read on this device") });
  });

  it("never brings back a file that was removed, even when the device was too full to write the rest", async () => {
    await inAnEarlierLaunch(async ({ store }) => {
      await store.saveOutgoingMessage(message);
      deviceState.room = 0;
      const edit = { fields: { ...message.fields, to: "someone-else@solace.test" }, identityId: "self", attachments: [], draft: message.draft };
      await expect(store.noteOutgoingEdit(SCOPE, edit)).rejects.toThrow("No space left");
      deviceState.room = Infinity;
    });
    await launch({ online: true, accepted: false });
    await until(() => mockToast.mock.calls.length > 0);
    await act(async () => toastOptions().action.onPress());
    // Its other recipient did not fit on the device either, so only the draft is offered.
    expect(mockSheet.request).toMatchObject({ mode: "draft", messageId: "draft-final", restore: { attachments: [], fields: null } });
    expect(stored().filter((name) => name.endsWith(".bin"))).toEqual([]);
  });

  it("is found when the app ended while its latest copy was being moved into place", async () => {
    await inAnEarlierLaunch(submit);
    const [name = ""] = stored().filter((entry) => entry.endsWith(".json"));
    deviceFiles.set(`${name}.tmp`, deviceFiles.get(name) ?? "");
    deviceFiles.delete(name);
    await launch({ online: false, accepted: false });
    await until(() => mockToast.mock.calls.length > 0);
    expect(mockToast.mock.calls[0]?.[0]).toBe("Couldn't confirm your message was sent.");
    expect(stored()).toHaveLength(2);
  });

  it("comes back unsent, with its files, when nothing was submitted yet", async () => {
    await inAnEarlierLaunch(({ store }) => store.saveOutgoingMessage(message));
    const { request, destroyed } = await launch({ online: true, accepted: false });
    await until(() => mockToast.mock.calls.length > 0);
    expect(mockToast.mock.calls[0]?.[0]).toBe("Couldn't send your message.");
    await act(async () => toastOptions().action.onPress());
    expect(mockSheet.request?.restore).toMatchObject({ attachments: [file], sendScope: SCOPE, error: expect.stringContaining("Solace closed before") });
    expect(request).not.toHaveBeenCalled();
    expect(destroyed).toEqual([]);
  });

  it("says when a file did not survive, and keeps the rest", async () => {
    await inAnEarlierLaunch(({ store }) => store.saveOutgoingMessage({ ...message, attachments: [file, { ...file, id: "second", name: "Second.pdf" }] }));
    const [lost] = stored().filter((name) => name.endsWith(".bin"));
    deviceFiles.delete(lost ?? "");
    await launch({ online: true, accepted: false });
    await until(() => mockToast.mock.calls.length > 0);
    await act(async () => toastOptions().action.onPress());
    expect(mockSheet.request?.restore?.attachments).toHaveLength(1);
    expect(mockSheet.request?.restore?.error).toContain("Some attachments couldn't be read on this device");
  });

  it("asks before its notice deletes files that could not be read just now", async () => {
    await inAnEarlierLaunch(({ store }) => store.saveOutgoingMessage({ ...message, draft: { draftId: "draft-final", saved: true } }));
    const bytes = jest.spyOn(fileSystem.File.prototype, "bytes").mockRejectedValue(new Error("Device is locked"));
    await launch({ online: true, accepted: false });
    await until(() => mockToast.mock.calls.length > 0);
    bytes.mockRestore();
    toastOptions().onDismiss();
    expect(Alert.alert).toHaveBeenCalledTimes(1);
    expect(stored()).toHaveLength(2);
  });

  it("keeps the edits and the draft of a message whose earlier version was sent, also in the launch after", async () => {
    await inAnEarlierLaunch(async (app) => {
      await submit(app);
      await app.store.saveOutgoingMessage({ ...message, fields: { ...message.fields, body: "Changed later" } });
    });
    const { destroyed } = await launch({ online: true, accepted: true });
    await until(() => mockToast.mock.calls.length > 0);
    expect(mockToast.mock.calls[0]?.[0]).toBe("An earlier version was sent, without your last changes.");
    expect(hasUnansweredMailSend(SCOPE)).toBe(false);
    expect(destroyed).toEqual([]);
    // The offer does not wait for what it writes down.
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    await inAnEarlierLaunch(async ({ store }) => {
      const [left] = (await store.readOutgoingMessages()).messages;
      expect(left).toMatchObject({ attempt: null, earlierVersion: { scheduledFor: null } });
    });
    await act(async () => toastOptions().action.onPress());
    expect(mockSheet.request?.restore).toMatchObject({ fields: { body: "Changed later" }, error: EARLIER_VERSION });
  });

  it.each([false, true])("comes back as not sent when the server refused everyone, edited since: %p", async (edited) => {
    const refused = "Not sent: the mail server refused peer@solace.test. Check the address and send again.";
    await inAnEarlierLaunch(async (app) => {
      await submit(app);
      if (edited) await app.store.saveOutgoingMessage({ ...message, fields: { ...message.fields, body: "Changed later" } });
    });
    const { destroyed } = await launch({ online: true, accepted: true, delivered: { "peer@solace.test": "no" } });
    await until(() => mockToast.mock.calls.length > 0);
    expect(mockToast.mock.calls.map(([text]) => text)).toEqual([refused]);
    expect(hasUnansweredMailSend(SCOPE)).toBe(false);
    expect(destroyed).toEqual([]);
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    await inAnEarlierLaunch(async ({ store }) => {
      expect((await store.readOutgoingMessages()).messages).toMatchObject([{ attempt: null, edited: false }]);
    });
    await act(async () => toastOptions().action.onPress());
    expect(mockSheet.request?.restore).toMatchObject({ attachments: [file], draftId: "draft-final", error: refused });
  });

  it("names who was refused when the others got it", async () => {
    await inAnEarlierLaunch(submit);
    await launch({ online: true, accepted: true, delivered: { "peer@solace.test": "yes", "gone@solace.test": "no" } });
    await until(() => stored().length === 0);
    expect(mockToast.mock.calls).toEqual([["Your message was sent."], [refusedRecipientsNotice(["gone@solace.test"]), "error", { duration: null }]]);
  });

  it("names who was refused when the others got the version before its last edits", async () => {
    await inAnEarlierLaunch(async (app) => {
      await submit(app);
      await app.store.saveOutgoingMessage({ ...message, fields: { ...message.fields, body: "Changed later" } });
    });
    await launch({ online: true, accepted: true, delivered: { "peer@solace.test": "yes", "gone@solace.test": "no" } });
    await until(() => mockToast.mock.calls.length > 1);
    expect(mockToast.mock.calls.map(([text]) => text)).toEqual(["An earlier version was sent, without your last changes.", refusedRecipientsNotice(["gone@solace.test"])]);
  });

  it("tries to remove the draft of an accepted message again at the next launch once unlocked, without a word", async () => {
    await inAnEarlierLaunch(async (app) => {
      await submit(app);
      await app.store.noteOutgoingAccepted(SCOPE, SUBMISSION, { emailId: "sent", threadId: null, submissionId: "queued", refusedRecipients: ["gone@solace.test"] });
    });
    expect(stored()).toHaveLength(1);
    holdVaultUnlock();
    const { destroyed, request } = await launch({ online: true, accepted: false });
    await until(() => Boolean(findOutgoingDraft("draft-final")));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(request).not.toHaveBeenCalled();
    expect(queryClient.isMutating()).toBe(0);
    releaseVaultUnlock();
    await until(() => stored().length === 0);
    expect(destroyed).toEqual([["draft-final"]]);
    expect(request).toHaveBeenCalledTimes(1);
    expect(mockToast).not.toHaveBeenCalled();
  });

  it("keeps the draft of an accepted message closed while it cannot be removed yet", async () => {
    await inAnEarlierLaunch(submit);
    await launch({ online: true, accepted: true, refusesCleanup: true });
    await until(() => mockToast.mock.calls.length > 0);
    expect(mockToast.mock.calls).toEqual([["Your message was sent."]]);
    mockToast.mockClear();
    await act(async () => openCompose({ mode: "draft", messageId: "draft-final" }));
    expect(mockSheet.visible).toBe(false);
    expect(mockToast.mock.calls).toEqual([["This message was already sent. Its draft is being removed.", "info"]]);
  });

  it("keeps the draft of an accepted message closed in the next launch too, also offline", async () => {
    await inAnEarlierLaunch(async (app) => {
      await submit(app);
      await app.store.noteOutgoingAccepted(SCOPE, SUBMISSION, { emailId: "sent", threadId: null, submissionId: "queued" });
    });
    await launch({ online: false, accepted: false });
    await until(() => Boolean(findOutgoingDraft("draft-final")));
    await act(async () => openCompose({ mode: "draft", messageId: "draft-final" }));
    expect(mockSheet.visible).toBe(false);
    expect(mockToast.mock.calls).toEqual([["This message was already sent. Its draft is being removed.", "info"]]);
    expect(stored()).toHaveLength(1);
  });

  it("brings back what was typed after it was opened again", async () => {
    await inAnEarlierLaunch(async (app) => {
      await submit(app);
      await app.store.noteOutgoingEdit(SCOPE, { fields: { ...message.fields, body: "Typed after that" }, identityId: "self", attachments: [file], draft: { draftId: "draft-later", saved: true } });
    });
    await launch({ online: false, accepted: false });
    await until(() => mockToast.mock.calls.length > 0);
    await act(async () => openCompose({ mode: "draft", messageId: "draft-later" }));
    expect(mockSheet.request?.restore).toMatchObject({ fields: { body: "Typed after that" }, attachments: [file], draftId: "draft-later" });
  });

  it("waits for the next launch when its file could not be read just now", async () => {
    await inAnEarlierLaunch(submit);
    deviceState.locked = true;
    await inAnEarlierLaunch(async ({ store }) => { expect(await store.readOutgoingMessages()).toEqual({ messages: [], unread: [TOKEN], damaged: false }); });
    deviceState.locked = false;
    expect(stored()).toHaveLength(2);
    await inAnEarlierLaunch(async ({ store }) => { expect((await store.readOutgoingMessages()).messages).toHaveLength(1); });
  });

  it("counts as changed when its previous copy could not be read", async () => {
    await inAnEarlierLaunch(async (app) => {
      await submit(app);
      deviceState.locked = true;
      await app.store.saveOutgoingMessage({ ...message, fields: { ...message.fields, body: "Changed later" } });
      deviceState.locked = false;
    });
    await launch({ online: true, accepted: true });
    await until(() => mockToast.mock.calls.length > 0);
    expect(mockToast.mock.calls[0]?.[0]).toBe("An earlier version was sent, without your last changes.");
  });

  it("goes away for good once it is discarded", async () => {
    await inAnEarlierLaunch(submit);
    await launch({ online: false, accepted: false });
    await until(() => mockToast.mock.calls.length > 0);
    toastOptions().onDismiss();
    jest.mocked(Alert.alert).mock.calls[0]?.[2]?.find(({ text }) => text === "Discard")?.onPress?.();
    await until(() => stored().length === 0);
  });

  it("is never offered to another account, and is deleted there", async () => {
    await inAnEarlierLaunch(submit);
    const { request } = await launch({ online: true, accepted: true }, "someone-else");
    await until(() => stored().length === 0);
    expect(mockToast).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it("is wiped at sign-out together with the mailbox snapshot", async () => {
    await inAnEarlierLaunch(submit);
    activateSessionData("owner");
    await clearMailOfflineSnapshot();
    expect(deviceFiles.size).toBe(0);
  });

  it("survives an unreadable mailbox snapshot", async () => {
    await inAnEarlierLaunch(submit);
    deviceFiles.set(`file:///cache/${MAIL_OFFLINE_SNAPSHOT_FILE}`, "{}");
    activateSessionData("owner");
    expect(await loadMailOfflineSnapshot("owner")).toBeNull();
    expect(deviceFiles.has(`file:///cache/${MAIL_OFFLINE_SNAPSHOT_FILE}`)).toBe(false);
    expect(stored()).toHaveLength(2);
  });
});
