/** @jest-environment jsdom */

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Alert } from "react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  clearMailSendAttempts,
  confirmJmapSend,
  EARLIER_VERSION,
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
import { deviceFiles, deviceState } from "@/lib/mail/device-files.fixture";
import { findOutgoingDraft } from "@/lib/mail/outgoing-messages";
import { clearMailOfflineSnapshot, loadMailOfflineSnapshot, MAIL_OFFLINE_SNAPSHOT_FILE } from "@/lib/mail/mail-offline-store";
import { MailComposeProvider, useMailCompose } from "@/providers/MailComposeProvider";
import { useInterruptedSends } from "./use-interrupted-sends";

type Fixture = typeof import("@/lib/mail/device-files.fixture");
type Sheet = { visible: boolean; request: ComposeRequest | null };
let mockSheet: Sheet;
const mockToast = jest.fn();

jest.mock("react-native", () => ({ Alert: { alert: jest.fn() } }));
jest.mock("expo-file-system", () => jest.requireActual<Fixture>("@/lib/mail/device-files.fixture").fileSystem);
jest.mock("expo-file-system/legacy", () => jest.requireActual<Fixture>("@/lib/mail/device-files.fixture").legacyFileSystem);
jest.mock("expo-secure-store", () => jest.requireActual<Fixture>("@/lib/mail/device-files.fixture").secureStore);
jest.mock("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
jest.mock("@workspace/native-core/providers/AuthProvider", () => ({ useAuth: () => ({ isAuthenticated: true }) }));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({ WorkspaceThemeScope: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({ useToast: () => ({ toast: mockToast }) }));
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

type Launch = { core: typeof import("@workspace/calendar-core"); store: typeof import("@/lib/mail/outgoing-message-store") };

/** Runs in modules of its own, so nothing but the disk and the keychain is left of it. */
async function inAnEarlierLaunch(run: (launch: Launch) => Promise<void>, accountId = "owner") {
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
async function submit({ core, store }: Launch) {
  await store.saveOutgoingMessage(message);
  Object.assign(core.getMailSendAttemptStore("account").get(SCOPE, "self@solace.test"), {
    accountId: "account",
    fingerprint: "a".repeat(64),
    submissionToken: TOKEN,
    requestedAt: 1_760_000_000_000,
    mayHaveSubmitted: true,
  });
  await store.noteOutgoingAttempt(SCOPE);
}

type Server = { online: boolean; accepted: boolean; refusesCleanup?: boolean; delivered?: Record<string, "yes" | "no"> };

function mailbox(server: Server) {
  const destroyed: unknown[] = [];
  const request = jest.fn<ReturnType<JmapRequest>, Parameters<JmapRequest>>(async (_using, [call]) => {
    if (!server.online || !call) throw new TypeError("Network request failed");
    const [method, params, id] = call;
    const deliveryStatus = Object.fromEntries(Object.entries(server.delivered ?? {}).map(([address, delivered]) => [address, { delivered, smtpReply: delivered === "no" ? "550 5.1.2 Unknown" : "250 2.1.5 Queued" }]));
    const reply = (result: Record<string, unknown>) => ({ methodResponses: [[method, result, id] as JmapMethodCallLike] });
    if (method === "EmailSubmission/query") return reply({ ids: server.accepted ? ["queued"] : [], total: server.accepted ? 1 : 0, position: 0 });
    if (method === "EmailSubmission/get") return reply({ list: [{ id: "queued", emailId: "sent", undoStatus: "final", envelope: { mailFrom: { parameters: { ENVID: TOKEN } } }, deliveryStatus }] });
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
  const runtime = { client: { confirmSend }, session: {} } as unknown as MailRuntime; // Only the lookup of an earlier send is exercised.
  return { runtime, destroyed, request };
}

describe("a message that was being sent when the app ended", () => {
  let root: Root;
  let queryClient: QueryClient;
  let openCompose: (request?: ComposeRequest) => void;

  beforeEach(async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    jest.clearAllMocks();
    clearMailSendAttempts();
    deviceFiles.clear();
    deviceState.locked = false;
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
    expect(mockSheet.request?.restore?.error).toContain("Some attachments are no longer on this device");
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
      const [left] = await store.loadOutgoingMessages();
      expect(left).toMatchObject({ attempt: null, edited: true });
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
      expect(await store.loadOutgoingMessages()).toMatchObject([{ attempt: null, edited: false }]);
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

  it("tries to remove the draft of an accepted message again at the next launch, without a word", async () => {
    await inAnEarlierLaunch(async (app) => {
      await submit(app);
      await app.store.noteOutgoingAccepted(SCOPE, { emailId: "sent", threadId: null, submissionId: "queued", refusedRecipients: ["gone@solace.test"] });
    });
    expect(stored()).toHaveLength(1);
    const { destroyed, request } = await launch({ online: true, accepted: false });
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
      await app.store.noteOutgoingAccepted(SCOPE, { emailId: "sent", threadId: null, submissionId: "queued" });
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
      await app.store.noteOutgoingEdit(SCOPE, { fields: { ...message.fields, body: "Typed after that" }, identityId: "self", draftId: "draft-later" });
    });
    await launch({ online: false, accepted: false });
    await until(() => mockToast.mock.calls.length > 0);
    await act(async () => openCompose({ mode: "draft", messageId: "draft-later" }));
    expect(mockSheet.request?.restore).toMatchObject({ fields: { body: "Typed after that" }, attachments: [file], draftId: "draft-later" });
  });

  it("waits for the next launch when its file could not be read just now", async () => {
    await inAnEarlierLaunch(submit);
    deviceState.locked = true;
    await inAnEarlierLaunch(async ({ store }) => { expect(await store.loadOutgoingMessages()).toEqual([]); });
    deviceState.locked = false;
    expect(stored()).toHaveLength(2);
    await inAnEarlierLaunch(async ({ store }) => { expect(await store.loadOutgoingMessages()).toHaveLength(1); });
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
