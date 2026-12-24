/** @jest-environment jsdom */

import React, { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { MailRuntime } from "@/lib/mail/mail-runtime";
import type { JmapEmailMessage } from "@/lib/mail/types";
import type { MailRemovalInput } from "@/lib/mail/use-mail";
import type { MailMoveSnapshot } from "@/lib/mail/mail-move-cache";
import { activateSessionData, closeSessionData } from "@workspace/native-core/lib/session-data-lifecycle";
import { useMailMessageActions } from "./use-mail-message-actions";

const mockMarkRead = jest.fn();
const mockBack = jest.fn();
const mockReplace = jest.fn();
const mockPush = jest.fn();
const mockToast = jest.fn();
const mockShowMoveToast = jest.fn();
const mockSetReaderOrder = jest.fn();
const mockTrash = jest.fn();
const mockMove = jest.fn();
const mockResolveArchive = jest.fn<Promise<string>, []>();
const mockToggleFlagged = { isPending: false };
const mockSettings = { markAsReadDelay: "instant", autoAdvance: "next" };
let mockReaderOrder: string[] = [];
const runtime: Partial<MailRuntime> = { mailboxes: [] };

jest.mock("react-native", () => ({ Alert: { alert: jest.fn() } }));
jest.mock("expo-router", () => ({
  useRouter: () => ({ back: mockBack, canGoBack: () => true, push: mockPush, replace: mockReplace }),
}));
jest.mock("expo-web-browser", () => ({ openBrowserAsync: jest.fn() }));
jest.mock("@/providers/MailSelectionProvider", () => ({
  useMailSelection: () => ({
    readerOrder: mockReaderOrder,
    setReaderOrder: mockSetReaderOrder,
  }),
}));
jest.mock("@workspace/native-core/lib/constants", () => ({ CALENDAR_SCHEME: "solace" }));
jest.mock("@workspace/native-core/lib/query-keys", () => ({ QUERY_KEYS: {} }));
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({
  useToast: () => ({ toast: mockToast }),
}));
jest.mock("@/providers/MailComposeProvider", () => ({
  useMailCompose: () => ({ openCompose: jest.fn() }),
}));
jest.mock("./use-mail-list-settings", () => ({
  useMailListSettings: () => ({
    settings: mockSettings,
    isLoaded: true,
  }),
}));
jest.mock("./use-archive-mailbox", () => ({
  useArchiveMailbox: () => mockResolveArchive,
}));
jest.mock("./use-mail-undo-toast", () => ({
  useMailUndoToast: () => mockShowMoveToast,
}));
jest.mock("@/lib/mail/attachment-cache", () => ({}));
jest.mock("@/lib/mail/use-mail", () => ({
  useMailMutations: () => ({
    markAsRead: { mutate: mockMarkRead },
    markAsUnread: {},
    toggleFlagged: mockToggleFlagged,
    moveToTrash: { mutate: mockTrash },
    deleteMessage: {},
    moveToMailbox: { mutate: mockMove },
    setMessageLabel: {},
  }),
  useSimpleLoginAliasAction: () => ({}),
  useMailUnsubscribeAction: () => ({}),
  releaseMarkAsReadSuppression: jest.fn(),
  suppressMarkAsRead: jest.fn(),
}));

function Reader({ message }: { message: JmapEmailMessage | null }) {
  useMailMessageActions({
    messageId: "a",
    message,
    runtime: runtime as MailRuntime,
  });
  return null;
}

describe("reader auto-read readiness", () => {
  let root: Root;
  beforeEach(() => {
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    mockMarkRead.mockClear();
    root = createRoot(document.createElement("div"));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
  });

  it.each([null, { id: "previous" }])(
    "waits for the requested message when the current copy is %p",
    async (message) => {
      await act(async () => {
        root.render(<Reader message={message} />);
      });
      expect(mockMarkRead).not.toHaveBeenCalled();
      await act(async () => {
        root.render(<Reader message={{ id: "a", keywords: {} }} />);
      });
      expect(mockMarkRead).toHaveBeenCalledTimes(1);
      expect(mockMarkRead).toHaveBeenCalledWith("a");
      await act(async () => {
        root.render(<Reader message={{ id: "a", keywords: {} }} />);
      });
      expect(mockMarkRead).toHaveBeenCalledTimes(1);
    },
  );
});

function TrashButton() {
  const { handleMoveToTrash } = useMailMessageActions({
    messageId: "a",
    message: { id: "a", keywords: { $seen: true } },
    runtime: runtime as MailRuntime,
  });
  return <button type="button" onClick={handleMoveToTrash} />;
}

describe("reader auto-advance", () => {
  let root: Root;
  let container: HTMLDivElement;
  beforeEach(() => {
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    jest.clearAllMocks();
    container = document.createElement("div");
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    mockSettings.autoAdvance = "next";
    mockReaderOrder = [];
  });

  async function trashOpenMessage() {
    await act(async () => root.render(<TrashButton />));
    await act(async () => container.querySelector("button")?.click());
  }

  it("opens the next message in list order", async () => {
    mockReaderOrder = ["z", "a", "b"];
    await trashOpenMessage();
    expect(mockReplace).toHaveBeenCalledWith("/mail/message/b");
    const removed = mockSetReaderOrder.mock.calls[0]?.[0] as (order: string[]) => string[];
    expect(removed(mockReaderOrder)).toEqual(["z", "b"]);
    expect(mockBack).not.toHaveBeenCalled();
  });

  it("leaves before the server answers, and offers Undo or a way back once it has", async () => {
    await trashOpenMessage();
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(mockToast).not.toHaveBeenCalled();
    const removal = mockTrash.mock.calls[0]?.[0] as MailRemovalInput;
    expect(removal.messageId).toBe("a");
    await act(async () => root.unmount());

    const snapshot = { messageIds: ["a"] } as MailMoveSnapshot;
    removal.onRemoved?.(snapshot, []);
    expect(mockShowMoveToast).toHaveBeenCalledWith("Message moved to trash", snapshot);

    removal.onRemoveFailed?.(new Error("Offline"));
    const [message, variant, options] = mockToast.mock.calls[0] as [string, string, { action: { label: string; onPress: () => void } }];
    expect([message, variant, options.action.label]).toEqual(["Offline", "error", "Open"]);
    options.action.onPress();
    expect(mockPush).toHaveBeenCalledWith("/mail/message/a");
    root = createRoot(container);
  });

  it("returns to the list without a known order", async () => {
    await trashOpenMessage();
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("returns to the list when set to", async () => {
    mockSettings.autoAdvance = "list";
    mockReaderOrder = ["a", "b"];
    await trashOpenMessage();
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(mockReplace).not.toHaveBeenCalled();
  });
});

const inboxRuntime: Partial<MailRuntime> = {
  mailboxes: [{ id: "inbox", name: "Inbox", role: "inbox" }],
};

function ArchiveButton() {
  const { handleArchive, canArchive } = useMailMessageActions({
    messageId: "a",
    message: { id: "a", keywords: { $seen: true }, mailboxIds: { inbox: true } },
    runtime: inboxRuntime as MailRuntime,
  });
  return canArchive ? <button type="button" onClick={handleArchive} /> : null;
}

describe("reader archive", () => {
  it("moves the open message into the Archive folder the account resolves, even a new one", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    mockBack.mockClear();
    activateSessionData("owner");
    mockResolveArchive.mockResolvedValue("arc-new");
    const container = document.createElement("div");
    const root = createRoot(container);

    await act(async () => root.render(<ArchiveButton />));
    await act(async () => container.querySelector("button")?.click());

    expect(mockMove).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: "a", targetMailboxId: "arc-new" }),
    );
    expect(mockBack).toHaveBeenCalledTimes(1);
    await act(async () => root.unmount());
    await closeSessionData();
  });
});

function BusyState({ onRender }: { onRender: (state: { busy: boolean; starPending: boolean }) => void }) {
  const { isActionBusy, isStarPending } = useMailMessageActions({
    messageId: "a",
    message: { id: "a", keywords: { $seen: true } },
    runtime: runtime as MailRuntime,
  });
  onRender({ busy: isActionBusy, starPending: isStarPending });
  return null;
}

it("offers no sender list for the owner's own mail, also when their identities did not load", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let address: string | null | undefined;
  function Open({ from }: { from: string }) {
    const { senderAddress } = useMailMessageActions({
      messageId: "a",
      message: { id: "a", keywords: { $seen: true }, from: [{ email: from }] },
      runtime: { mailboxes: [], identities: [], session: { username: "alice@solace.test" } } as unknown as MailRuntime, // Only what the hook reads.
    });
    useEffect(() => { address = senderAddress; });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Open from="eve@shop.test" />));
  expect(address).toBe("eve@shop.test");
  await act(async () => root.render(<Open from="Alice@solace.test" />));
  expect(address).toBeNull();
  await act(async () => root.unmount());
});

it("knows a message is in Spam when it is also in another folder", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const mailboxes = [{ id: "inbox", name: "Inbox", role: "inbox" }, { id: "junk", name: "Junk Mail", role: "junk" }];
  let found: boolean | undefined;
  function Open({ mailboxIds }: { mailboxIds: Record<string, boolean> }) {
    const { inSpam } = useMailMessageActions({
      messageId: "a",
      message: { id: "a", keywords: { $seen: true }, mailboxIds },
      runtime: { mailboxes } as MailRuntime,
    });
    useEffect(() => { found = inSpam; });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Open mailboxIds={{ inbox: true, junk: true }} />));
  expect(found).toBe(true);
  await act(async () => root.render(<Open mailboxIds={{ inbox: true }} />));
  expect(found).toBe(false);
  await act(async () => root.unmount());
});

describe("reader busy state", () => {
  it("frees the actions for the next mail while the last one still moves", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    let state: { busy: boolean; trash: () => void } | undefined;
    function Open({ id }: { id: string }) {
      const { isActionBusy, handleMoveToTrash } = useMailMessageActions({
        messageId: id,
        message: { id, keywords: { $seen: true } },
        runtime: runtime as MailRuntime,
      });
      useEffect(() => { state = { busy: isActionBusy, trash: handleMoveToTrash }; });
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(<Open id="a" />));
    await act(async () => state?.trash());
    expect(state?.busy).toBe(true);
    await act(async () => root.render(<Open id="b" />));
    expect(state?.busy).toBe(false);
    await act(async () => root.unmount());
  });

  it("keeps Reply and the other actions available while a star saves", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    mockToggleFlagged.isPending = true;
    const onRender = jest.fn();
    const root = createRoot(document.createElement("div"));

    await act(async () => root.render(<BusyState onRender={onRender} />));

    expect(onRender.mock.lastCall?.[0]).toMatchObject({ starPending: true });
    expect(onRender.mock.lastCall?.[0].busy).toBeFalsy();
    await act(async () => root.unmount());
    mockToggleFlagged.isPending = false;
  });
});
