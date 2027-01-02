/** @jest-environment jsdom */

import React, { act, useEffect, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Alert } from "react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  clearMailSendAttempts,
  DEFAULT_MAIL_COMPOSE_SETTINGS,
  discardMailSendAttempt,
  getMailSendAttemptStore,
  isMailSendScopeOpen,
  resolveMailServerPolicy,
  sendJmapMessage,
  UNKNOWN_SUBMISSION,
  type JmapRequest,
} from "@workspace/calendar-core";
import { activateSessionData, closeSessionData } from "@workspace/native-core/lib/session-data-lifecycle";
import { INITIAL_COMPOSE_FORM } from "@/lib/mail/compose-form";
import type { PendingComposeAttachment } from "@/lib/mail/compose-attachments";
import type { ComposeRequest } from "@/lib/mail/compose-request";
import { refreshMailRuntimePolicy, type MailRuntime } from "@/lib/mail/mail-runtime";
import { resolveComposeContext } from "@/lib/mail/use-mail";
import { saveOutgoingMessage, type OutgoingCopy } from "@/lib/mail/outgoing-message-store";
import { MailComposeProvider, useMailCompose } from "@/providers/MailComposeProvider";
import { useComposeDraftAutosave } from "./use-compose-draft-autosave";
import { useComposeLeave } from "./use-compose-leave";
import { useComposeSend } from "./use-compose-send";

type SheetProps = { visible: boolean; request: ComposeRequest | null; onClose: () => void; onCloseComplete: () => void };
let mockSheet: SheetProps;
const mockToast = jest.fn();
let mockFingerprint = "a".repeat(64);
const mockSeal = jest.fn(async (_input: { plaintext: string }) => ({ armoredMessage: "sealed" }));

jest.mock("react-native", () => ({
  AppState: { addEventListener: (_event: string, listener: (state: string) => void) => {
    queueMicrotask(() => listener("active"));
    return { remove: jest.fn() };
  } },
  Alert: { alert: jest.fn() }, BackHandler: { addEventListener: () => ({ remove: () => undefined }) },
}));
jest.mock("@workspace/native-core/providers/AuthProvider", () => ({ useAuth: () => ({ isAuthenticated: true }) }));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({ WorkspaceThemeScope: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
jest.mock("@/components/mail/ComposeSheet", () => ({ ComposeSheet: (props: SheetProps) => { mockSheet = props; return null; } }));
jest.mock("@workspace/native-core/providers/E2eeProvider", () => ({}));
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({ useToast: () => ({ toast: mockToast }) }));
jest.mock("@workspace/native-core/hooks/use-user-timezone", () => ({ useUserTimezone: () => "Europe/Amsterdam" }));
jest.mock("@workspace/native-core/hooks/use-user-time-format", () => ({ useUserTimeFormat: () => "24h" }));
jest.mock("./use-mail-list-settings", () => ({ useMailListSettings: () => ({ settings: { undoToastDurationMs: 5000 } }) }));
jest.mock("@workspace/native-core/hooks/use-recent-contacts", () => ({ useRecentContacts: () => ({ recordUsage: jest.fn() }) }));
jest.mock("@/lib/mail/mail-api", () => ({}));
jest.mock("@workspace/native-core/lib/api", () => ({ mailApiService: {} }));
jest.mock("@/lib/mail/account-bootstrap", () => ({}));
jest.mock("@/lib/search/local-mail-search", () => ({}));
jest.mock("expo-web-browser", () => ({}));
jest.mock("expo-file-system", () => jest.requireActual<typeof import("@/lib/mail/device-files.fixture")>("@/lib/mail/device-files.fixture").fileSystem);
jest.mock("expo-file-system/legacy", () => jest.requireActual<typeof import("@/lib/mail/device-files.fixture")>("@/lib/mail/device-files.fixture").legacyFileSystem);
jest.mock("expo-secure-store", () => jest.requireActual<typeof import("@/lib/mail/device-files.fixture")>("@/lib/mail/device-files.fixture").secureStore);
jest.mock("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
jest.mock("@/lib/mail/mail-runtime", () => ({ refreshMailRuntimePolicy: jest.fn(async (runtime: unknown) => runtime) }));
// Sealing takes real time, so only a message in a scope as compose makes them gets a copy on the device.
jest.mock("@/lib/mail/outgoing-message-store", () => {
  const store = jest.requireActual<typeof import("@/lib/mail/outgoing-message-store")>("@/lib/mail/outgoing-message-store");
  const isStored = (sendScope: string) => /^compose:[a-f0-9]{32}$/.test(sendScope);
  return {
    ...store,
    saveOutgoingMessage: async (message: Parameters<typeof store.saveOutgoingMessage>[0]) => !isStored(message.sendScope) || store.saveOutgoingMessage(message),
    noteOutgoingAttempt: async (...[sendScope, earlier]: Parameters<typeof store.noteOutgoingAttempt>) => (isStored(sendScope) ? store.noteOutgoingAttempt(sendScope, earlier) : undefined),
    noteOutgoingEdit: async (...[sendScope, edit]: Parameters<typeof store.noteOutgoingEdit>) => !isStored(sendScope) || store.noteOutgoingEdit(sendScope, edit),
  };
});
jest.mock("@/lib/mail/outgoing-message-crypto", () => ({
  createMailSealer: async () => ({
    selfPublicKeyArmored: "self-key",
    isCurrent: () => true,
    encrypt: mockSeal,
    upload: async () => ({ blobId: "sealed-draft", size: 6 }),
  }),
  describeSubmittedMessage: async () => ({
    kind: "submitted",
    textBody: "",
    encrypted: true,
    isCurrent: () => true,
    contentFingerprint: mockFingerprint,
    sentCopyCiphertext: null,
  }),
  resolveOutgoingMessageBody: async () => ({
    kind: "inline",
    textBody: "sealed",
    encrypted: true,
    isCurrent: () => true,
    contentFingerprint: mockFingerprint,
    sentCopyCiphertext: null,
  }),
}));

const saveDraft = jest.fn(async (_session: unknown, _input: Record<string, unknown>) => "draft-final");
const RECEIPT = { emailId: "sent", threadId: "thread", submissionId: "receipt" };
const sendMessage = jest.fn(async (_session: unknown, _input: Record<string, unknown>) => RECEIPT);
const runtime = {
  config: { defaultDomain: "solace.test" },
  client: { saveDraft, sendMessage, ensureEncryptOnAppendDisabled: async () => undefined },
  session: { accounts: {}, primaryAccounts: {}, apiUrl: "" },
  identities: [{ id: "self", email: "self@solace.test" }],
  mailboxes: [{ id: "drafts", role: "drafts" }, { id: "sent", role: "sent" }],
  mailServerPolicy: { ...resolveMailServerPolicy(), maxDelayedSendSeconds: 0 },
} as unknown as MailRuntime; // Only the client calls a send and a draft save make are exercised.
const photo: PendingComposeAttachment = { id: "photo", name: "photo.txt", type: "text/plain", size: 1, bytes: new Uint8Array([1]) };
const onHandOff = jest.fn();
const setDraftId = jest.fn();

type ComposerProps = { open: boolean; sendScope?: string; to?: string; attachments: PendingComposeAttachment[]; htmlBody?: string; flushBody?: () => Promise<string | null> };

/** The real send against a server that queued the first submission and lost its answer; `answers` says which later asks get through. */
function queueFirstVersion(answers: boolean[]) {
  sendMessage.mockImplementation(async (_session, input) => {
    const attempt = getMailSendAttemptStore("account").get(String(input.sendScope), "self@solace.test");
    const found: Record<string, Record<string, unknown>> = {
      "EmailSubmission/query": { ids: ["queued"], total: 1, position: 0 },
      "EmailSubmission/get": { list: [{ id: "queued", emailId: "first", undoStatus: "final", envelope: { mailFrom: { parameters: { ENVID: attempt.submissionToken } } } }] },
    };
    const request: JmapRequest = async (_using, [call]) => {
      if (!call || call[0] === "Email/set" || (call[0] === "EmailSubmission/query" && !answers.shift())) {
        throw new TypeError("Network request failed");
      }
      return { methodResponses: [[call[0], found[call[0]] ?? { ids: [], total: 0, position: 0 }, call[2]]] };
    };
    const message = input as Parameters<typeof sendJmapMessage>[0]; // The hook builds it; the client only passes it on.
    return sendJmapMessage(message, { attempt, request, mailAccountId: "account", submissionAccountId: "account", policy: null, onCleanupError: () => undefined }) as Promise<typeof RECEIPT>;
  });
}

let openCompose: (request?: ComposeRequest) => void;
let swipeShut: () => void;
/** Stands in for the list row, search result or push that opens a draft. */
function Drafts() {
  const compose = useMailCompose();
  useEffect(() => { openCompose = compose.openCompose; });
  return null;
}

/** Compose as the sheet wires it: autosaving while open, and still mounted once the send has closed it. */
function Composer({ open, sendScope = "compose:one", to = "peer@solace.test", attachments, htmlBody = "", flushBody }: ComposerProps) {
  const { openCompose } = useMailCompose();
  const form = { ...INITIAL_COMPOSE_FORM, to, subject: "Plans", body: "Typed just now", htmlBody, attachments };
  const { saveDraft: saveNow, stopDraftSave, beginHandOff, settleDraftSave } = useComposeDraftAutosave({
    sendScope,
    ...form,
    runtime,
    enabled: open,
    identityId: "self",
    answersMasked: false,
    draftId: "draft-older",
    setDraftId,
    setDraftSaveStatus: () => undefined,
  });
  const { send } = useComposeSend({
    sendScope,
    runtime,
    mode: undefined,
    sourceMessageId: undefined,
    sourceMessage: null,
    answersMasked: false,
    form,
    identityId: "self",
    composeContext: resolveComposeContext(runtime),
    settings: DEFAULT_MAIL_COMPOSE_SETTINGS,
    beginHandOff,
    settleDraftSave,
    setError: () => undefined,
    onHandOff,
    onRestore: openCompose,
    flushBody,
  });
  const { dismiss } = useComposeLeave({
    sendScope,
    runtime,
    mode: undefined,
    form,
    hasUserContent: true,
    saveDraft: saveNow,
    stopDraftSave,
    sheetRef: useRef(null),
    visible: open,
    identityPickerOpen: false,
    closeIdentityPicker: () => undefined,
    onClose: () => { discardMailSendAttempt(sendScope); mockSheet.onClose(); },
  });
  useEffect(() => { swipeShut = dismiss; });
  return <button type="button" onClick={() => send()} />;
}

/** The connection drops once the server may have queued the message, and stays gone when asked again. */
function neverAnswer() {
  sendMessage.mockImplementation(async (_session, input) => {
    getMailSendAttemptStore("account").get(String(input.sendScope), "self@solace.test").mayHaveSubmitted = true;
    throw new Error(UNKNOWN_SUBMISSION);
  });
}

describe("a message sent before its draft was autosaved", () => {
  let root: Root;
  let container: HTMLDivElement;
  let queryClient: QueryClient;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    jest.clearAllMocks();
    mockFingerprint = "a".repeat(64);
    clearMailSendAttempts();
    activateSessionData("owner");
    container = document.createElement("div");
    root = createRoot(container);
    queryClient = new QueryClient();
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    await closeSessionData();
    queryClient.clear();
    sendMessage.mockReset();
    sendMessage.mockResolvedValue(RECEIPT);
  });

  const render = (composer: ComposerProps | null) =>
    act(async () => root.render(
      <QueryClientProvider client={queryClient}>
        <MailComposeProvider><Drafts />{composer ? <Composer {...composer} /> : null}</MailComposeProvider>
      </QueryClientProvider>,
    ));
  const settle = (run: () => void = () => undefined) =>
    act(async () => { run(); await new Promise((resolve) => setTimeout(resolve, 0)); });

  async function sendAndClose(attachments: PendingComposeAttachment[] = [], editor: Pick<ComposerProps, "htmlBody" | "flushBody"> = {}) {
    await render({ open: true, attachments, ...editor });
    await settle(() => container.querySelector("button")?.click());
    await render({ open: false, attachments, ...editor });
  }

  const openDraft = (messageId: string) => settle(() => openCompose({ mode: "draft", messageId }));
  const press = (label: string) =>
    settle(() => jest.mocked(Alert.alert).mock.calls.at(-1)?.[2]?.find((button) => button.text === label)?.onPress?.());
  const failure = () => mockToast.mock.calls.find(([, , options]) => options?.action)?.[2] as { action: { onPress: () => void }; onDismiss: () => void };
  function dismissFailure() {
    failure().onDismiss();
    const [title, detail, buttons] = jest.mocked(Alert.alert).mock.calls[0] ?? [];
    return { title, detail, buttons };
  }

  it("is stored sealed in Drafts at the hand-off, and only the accepted send takes it out", async () => {
    await sendAndClose();
    expect(saveDraft).toHaveBeenCalledTimes(1);
    expect(saveDraft.mock.calls[0]?.[1]).toMatchObject({ previousDraftId: "draft-older", ciphertext: { blobId: "sealed-draft" } });
    expect(JSON.stringify(saveDraft.mock.calls[0]?.[1])).not.toContain("Typed just now");
    expect(mockSeal.mock.calls[0]?.[0].plaintext).toContain("Typed just now");
    expect(sendMessage.mock.calls[0]?.[1]).toMatchObject({ previousDraftId: "draft-final" });
  });

  it("closes compose without waiting for that draft", async () => {
    let stored: ((id: string) => void) | undefined;
    saveDraft.mockImplementationOnce(() => new Promise((resolve) => { stored = resolve; }));
    await sendAndClose();
    expect(onHandOff).toHaveBeenCalledTimes(1);
    expect(sendMessage).not.toHaveBeenCalled();
    await act(async () => { stored?.("draft-final"); await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("can be dismissed without a question when it fails, because Drafts has all of it", async () => {
    sendMessage.mockRejectedValueOnce(new Error("Offline"));
    await sendAndClose();
    expect(saveDraft).toHaveBeenCalledTimes(1);
    expect(mockToast).toHaveBeenCalledWith("Couldn't send your message.", "error", expect.anything());
    expect(dismissFailure().title).toBeUndefined();
    expect(queryClient.isMutating()).toBe(1);
    await settle();
    expect(queryClient.isMutating()).toBe(0);
    expect(isMailSendScopeOpen("compose:one")).toBe(false);
  });

  it("asks before its attachments go with the dismissed failure, and can still open it", async () => {
    sendMessage.mockRejectedValueOnce(new Error("Offline"));
    await sendAndClose([photo]);
    const { title, buttons } = dismissFailure();
    expect(title).toBe("Discard the attachments?");
    expect(buttons?.map((button) => button.text)).toEqual(["Open Message", "Discard"]);
    await settle(() => buttons?.[0]?.onPress?.());
    expect(mockSheet).toMatchObject({ visible: true, request: { restore: { attachments: [photo], draftId: "draft-final" } } });
  });

  it("asks before the only copy goes when Drafts could not take it either", async () => {
    saveDraft.mockRejectedValueOnce(new Error("Offline"));
    sendMessage.mockRejectedValueOnce(new Error("Offline"));
    await sendAndClose();
    expect(dismissFailure().title).toBe("Discard this message?");
  });

  it("stores the text the editor had not posted yet, not its older HTML", async () => {
    await sendAndClose([], { htmlBody: "<p>Older</p>", flushBody: async () => "<p>Newest words</p>" });
    expect(mockSeal.mock.calls.at(-1)?.[0].plaintext).toContain("<p>Newest words</p>");
    expect(mockSeal.mock.calls.at(-1)?.[0].plaintext).not.toContain("Older");
  });

  it.each(["draft-older", "draft-final"])("stays closed when its copy %s is opened from Drafts until the message was sent and that draft is gone", async (draftId) => {
    let accept: (() => void) | undefined;
    sendMessage.mockImplementationOnce(() => new Promise((resolve) => { accept = () => resolve(RECEIPT); }));
    await sendAndClose();
    await openDraft(draftId);
    expect(mockToast.mock.calls).toEqual([["This message is still being sent.", "info"]]);
    expect(mockSheet).toMatchObject({ visible: false, request: null });
    await settle(accept);
    expect(sendMessage.mock.calls[0]?.[1]).toMatchObject({ previousDraftId: "draft-final" });
    await openDraft(draftId);
    expect(mockToast.mock.calls.at(-1)).toEqual(["This message was already sent. Its draft is being removed.", "info"]);
    expect(mockSheet.visible).toBe(false);
    await act(async () => (sendMessage.mock.calls[0]?.[1].onFinished as () => void)());
    await openDraft(draftId);
    expect(mockSheet).toMatchObject({ visible: true, request: { mode: "draft", messageId: draftId } });
  });

  it("stays closed when any copy an earlier autosave stored or replaced is opened", async () => {
    let replaced: ((id: string) => void) | undefined;
    saveDraft
      .mockResolvedValueOnce("draft-autosaved")
      .mockImplementationOnce(() => new Promise((resolve) => { replaced = resolve; }));
    await render({ open: true, attachments: [], htmlBody: "<p>Older</p>", flushBody: async () => "<p>Newest words</p>" });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 2100)); });
    await settle(() => container.querySelector("button")?.click());
    expect(saveDraft.mock.calls.map(([, input]) => input.previousDraftId)).toEqual(["draft-older", "draft-autosaved"]);
    await openDraft("draft-older");
    await openDraft("draft-autosaved");
    expect(mockSheet.visible).toBe(false);
    expect(mockToast.mock.calls).toEqual([["This message is still being sent.", "info"], ["This message is still being sent.", "info"]]);
    await settle(() => replaced?.("draft-final"));
  });

  it("stays closed when the copy an autosave was still storing at the hand-off is opened", async () => {
    let autosaved: ((id: string) => void) | undefined;
    let replaced: ((id: string) => void) | undefined;
    saveDraft
      .mockImplementationOnce(() => new Promise((resolve) => { autosaved = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { replaced = resolve; }));
    await render({ open: true, attachments: [], htmlBody: "<p>Older</p>", flushBody: async () => "<p>Newest words</p>" });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 2100)); });
    await settle(() => container.querySelector("button")?.click());
    await settle(() => autosaved?.("draft-autosaved"));
    expect(saveDraft).toHaveBeenCalledTimes(2);
    await openDraft("draft-autosaved");
    expect(mockSheet.visible).toBe(false);
    await settle(() => replaced?.("draft-final"));
    expect(sendMessage.mock.calls[0]?.[1]).toMatchObject({ previousDraftId: "draft-final" });
  });

  it("asks before an unconfirmed message is dismissed, though Drafts has all of it", async () => {
    sendMessage.mockRejectedValue(new Error(UNKNOWN_SUBMISSION));
    await sendAndClose();
    const { title, detail, buttons } = dismissFailure();
    expect([title, detail]).toEqual(["This message may have been sent", "Check Sent before you send it again. Your message is in Drafts."]);
    expect(queryClient.isMutating()).toBe(1);
    await settle(() => buttons?.[1]?.onPress?.());
    expect(queryClient.isMutating()).toBe(0);
    await openDraft("draft-final");
    expect(mockSheet.request).toEqual({ mode: "draft", messageId: "draft-final" });
  });

  it.each(["draft-older", "draft-final"])("comes back in the scope it was sent in when an unconfirmed message is opened from Drafts as %s, and asks before it closes", async (draftId) => {
    neverAnswer();
    await sendAndClose([photo]);
    await openDraft(draftId);
    expect(mockSheet).toMatchObject({
      visible: true,
      request: { restore: { sendScope: "compose:one", draftId: "draft-final", attachments: [photo], error: UNKNOWN_SUBMISSION } },
    });
    // The toast has nothing left to ask about.
    failure().onDismiss();
    expect(Alert.alert).not.toHaveBeenCalled();

    await render({ open: true, attachments: [] });
    await settle(swipeShut);
    expect(jest.mocked(Alert.alert).mock.calls.at(-1)?.slice(0, 2)).toEqual(["This message may have been sent", "Check Sent before you send it again."]);
    expect(mockSheet.visible).toBe(true);
    await press("Save Draft");
    await settle(() => mockSheet.onCloseComplete());
    await settle(() => failure().action.onPress());
    expect(mockSheet).toMatchObject({ visible: false, request: null });
    // Answered, so its draft is an ordinary one from here on.
    await openDraft("draft-final");
    expect(mockSheet.request).toEqual({ mode: "draft", messageId: "draft-final" });
  });

  it("still says a message may be out when confirming it fails on something else", async () => {
    neverAnswer();
    await sendAndClose();
    await settle(() => failure().action.onPress());
    await settle(() => mockSheet.onClose());
    mockToast.mockClear();
    jest.mocked(refreshMailRuntimePolicy).mockRejectedValueOnce(new Error("Mailbox unavailable"));
    await sendAndClose();
    expect(mockToast.mock.calls[0]?.[0]).toBe("Couldn't confirm your message was sent.");
    expect(dismissFailure().title).toBe("This message may have been sent");
    await openDraft("draft-final");
    expect(mockSheet.request?.restore?.error).toBe(UNKNOWN_SUBMISSION);
  });

  it.each([[[true]], [[false, true]]])("says an earlier version was sent when an edited message finds the first one, answered %j", async (answers) => {
    // The real send hashes the message off this thread, so its toast takes more than one turn.
    const told = async () => {
      while (!mockToast.mock.calls.some(([, variant]) => variant === "error")) await settle();
      return mockToast.mock.calls.find(([, variant]) => variant === "error")?.[0];
    };
    queueFirstVersion([...Array<boolean>(7).fill(false), ...answers]);
    await sendAndClose();
    expect(await told()).toBe("Couldn't confirm your message was sent.");
    await settle(() => failure().action.onPress());
    await settle(() => mockSheet.onClose());
    mockToast.mockClear();
    mockFingerprint = "b".repeat(64);
    await sendAndClose();
    expect(await told()).toBe("An earlier version was sent, without your last changes.");
    const { title, detail, buttons } = dismissFailure();
    expect([title, detail]).toEqual(["An earlier version was sent", "If you send this one too, recipients get both. Your message is in Drafts."]);
    await settle(() => buttons?.[0]?.onPress?.());
    expect(mockSheet.request?.restore?.error).toContain("An earlier version of this message was already sent.");
  });

  it("leaves a message that failed again alone when the toast of its first failure is used", async () => {
    sendMessage.mockRejectedValue(new Error("Offline"));
    await sendAndClose();
    const first = failure();
    await settle(() => first.action.onPress());
    await settle(() => mockSheet.onClose());
    mockToast.mockClear();
    await sendAndClose([photo]);
    await settle(() => { first.onDismiss(); first.action.onPress(); });
    expect(mockSheet.visible).toBe(false);
    expect(queryClient.isMutating()).toBe(1);
    await settle(() => failure().action.onPress());
    expect(mockSheet).toMatchObject({ visible: true, request: { restore: { attachments: [photo] } } });
  });

  it.each(["opened", "discarded", "signed out of"])("counts a failed message as unsaved work until it is %s", async (end) => {
    sendMessage.mockRejectedValueOnce(new Error("Offline"));
    await sendAndClose([photo]);
    await render(null);
    expect(queryClient.isMutating()).toBe(1);
    if (end === "opened") await settle(() => failure().action.onPress());
    else if (end === "discarded") await settle(() => dismissFailure().buttons?.[1]?.onPress?.());
    else await settle(() => void closeSessionData().catch(() => undefined));
    expect(queryClient.isMutating()).toBe(0);
    expect(mockSheet.visible).toBe(end === "opened");
  });

  it("counts a failed message that waits behind the one being written", async () => {
    sendMessage.mockRejectedValueOnce(new Error("Offline"));
    await sendAndClose([photo]);
    await settle(() => openCompose({ to: "other@solace.test" }));
    await settle(() => failure().action.onPress());
    expect(mockSheet.request).toEqual({ to: "other@solace.test" });
    expect(queryClient.isMutating()).toBe(1);
    await settle(() => mockSheet.onClose());
    // Its draft is tapped before the sheet has finished closing: it opens once, as it was sent.
    await openDraft("draft-final");
    expect(mockSheet).toMatchObject({ visible: true, request: { restore: { attachments: [photo] } } });
    expect(queryClient.isMutating()).toBe(0);
    await settle(() => mockSheet.onClose());
    await settle(() => mockSheet.onCloseComplete());
    expect(mockSheet).toMatchObject({ visible: false, request: null });
  });

  it("never comes back once the account signed out, not even from the question", async () => {
    sendMessage.mockRejectedValueOnce(new Error("Offline"));
    await sendAndClose([photo]);
    const { buttons } = dismissFailure();
    await closeSessionData();
    activateSessionData("next");
    await settle(() => { buttons?.[0]?.onPress?.(); failure().action.onPress(); });
    expect(mockSheet).toMatchObject({ visible: false, request: null });
  });

  it("keeps the device's copy in step once it is open again: the files and recipient shown last, never a removed file", async () => {
    const sendScope = `compose:${"b".repeat(32)}`;
    const others: PendingComposeAttachment[] = [{ ...photo, id: "other", name: "other.txt", bytes: new Uint8Array([2]) }];
    const message = { sendScope, mode: null, messageId: null, identityId: "self", replyContext: null, answersMasked: false, sendAt: null };
    const fields = { to: "peer@solace.test", cc: "", bcc: "", subject: "Plans", body: "Typed just now", htmlBody: "" };
    const storedCopy = async () => {
      let copy: OutgoingCopy | undefined;
      await jest.isolateModulesAsync(async () => {
        jest.requireActual<typeof import("@workspace/native-core/lib/session-data-lifecycle")>("@workspace/native-core/lib/session-data-lifecycle").activateSessionData("owner");
        const store = jest.requireActual<typeof import("@/lib/mail/outgoing-message-store")>("@/lib/mail/outgoing-message-store");
        const [left] = (await store.readOutgoingMessages()).messages;
        if (left) copy = await store.openOutgoingMessage(left);
      });
      return copy && { to: copy.fields.to, attachments: copy.attachments, draft: copy.draft };
    };
    const expectStored = async (expected: Awaited<ReturnType<typeof storedCopy>>) => {
      const deadline = Date.now() + 6_000;
      while (JSON.stringify(await storedCopy()) !== JSON.stringify(expected) && Date.now() < deadline) await settle();
      expect(await storedCopy()).toEqual(expected);
    };
    await saveOutgoingMessage({ ...message, fields, attachments: [photo], draft: { draftId: "draft-older", saved: true } });
    await render({ open: true, sendScope, attachments: [photo] });
    // Long before an autosave is due, and though Drafts never holds files.
    await render({ open: true, sendScope, attachments: [] });
    await expectStored({ to: "peer@solace.test", attachments: [], draft: { draftId: "draft-older", saved: false } });
    expect(saveDraft).not.toHaveBeenCalled();
    saveDraft.mockRejectedValueOnce(new Error("Offline"));
    await render({ open: true, sendScope, attachments: others });
    await render({ open: true, sendScope, attachments: others, to: "someone-else@solace.test" });
    await expectStored({ to: "someone-else@solace.test", attachments: others, draft: { draftId: "draft-older", saved: false } });
  }, 15_000);

  it("leaves memory soon after it was sent, though compose was gone before the submission", async () => {
    let stored: ((id: string) => void) | undefined;
    saveDraft.mockImplementationOnce(() => new Promise((resolve) => { stored = resolve; }));
    await sendAndClose();
    await render(null);
    await settle(() => stored?.("draft-final"));
    expect(sendMessage).toHaveBeenCalledTimes(1);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 2100)); });
    expect(queryClient.getMutationCache().getAll()).toEqual([]);
  });
});
