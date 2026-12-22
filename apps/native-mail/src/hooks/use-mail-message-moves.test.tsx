/** @jest-environment jsdom */

import React, { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MailServerError } from "@workspace/calendar-core";
import { activateSessionData, closeSessionData } from "@workspace/native-core/lib/session-data-lifecycle";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import type { MailRuntime } from "@/lib/mail/mail-runtime";
import { MailSelectionProvider, useMailSelection, type MailSelectionContextValue } from "@/providers/MailSelectionProvider";
import { useMailMessageActions, type MailMessageActions } from "./use-mail-message-actions";

const mockRouter = { back: jest.fn(), canGoBack: jest.fn(() => true), push: jest.fn(), replace: jest.fn() };
const mockToast = jest.fn();
const mockShowMoveToast = jest.fn();
const mockResolveArchive = jest.fn<Promise<string>, []>();

jest.mock("react-native", () => ({ Alert: { alert: jest.fn() } }));
jest.mock("expo-router", () => ({ useRouter: () => mockRouter }));
jest.mock("expo-web-browser", () => ({}));
jest.mock("@workspace/native-core/providers/AuthProvider", () => ({}));
jest.mock("@workspace/native-core/providers/E2eeProvider", () => ({}));
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({ useToast: () => ({ toast: mockToast }) }));
jest.mock("@workspace/native-core/lib/constants", () => ({ CALENDAR_SCHEME: "solace" }));
jest.mock("@workspace/native-core/lib/api", () => ({ mailApiService: {} }));
jest.mock("@/providers/MailComposeProvider", () => ({ useMailCompose: () => ({ openCompose: jest.fn() }) }));
jest.mock("./use-mail-list-settings", () => ({ useMailListSettings: () => ({ settings: { markAsReadDelay: "never", autoAdvance: "next" }, isLoaded: true }) }));
jest.mock("./use-archive-mailbox", () => ({ useArchiveMailbox: () => mockResolveArchive }));
jest.mock("./use-mail-undo-toast", () => ({ useMailUndoToast: () => mockShowMoveToast }));
jest.mock("@/lib/mail/attachment-cache", () => ({}));
jest.mock("@/lib/mail/mail-api", () => ({}));
jest.mock("@/lib/mail/account-bootstrap", () => ({}));
jest.mock("@/lib/mail/outgoing-message-crypto", () => ({}));
jest.mock("@/lib/search/local-mail-search", () => ({}));

const moveToTrash = jest.fn(async (): Promise<void> => undefined);
const moveToMailbox = jest.fn(async (): Promise<void> => undefined);
const runtime = {
  client: { moveToTrash, moveToMailbox },
  session: {},
  mailboxes: [{ id: "inbox", role: "inbox" }, { id: "trash", role: "trash" }],
} as unknown as MailRuntime; // Only the client calls the moves make are exercised.

let actions: MailMessageActions;
let selection: MailSelectionContextValue;

function Reader({ id }: { id: string }) {
  const current = useMailMessageActions({
    messageId: id,
    message: { id, keywords: { $seen: true }, mailboxIds: { inbox: true } },
    runtime,
  });
  useEffect(() => { actions = current; });
  return null;
}

function SelectionProbe() {
  const current = useMailSelection();
  useEffect(() => { selection = current; });
  return null;
}

/** A promise settled by the test, standing in for a server that takes its time. */
function pending<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<T>((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
  return { promise, resolve, reject };
}

describe("moving the open message with its real mutations", () => {
  let root: Root;
  let queryClient: QueryClient;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    jest.clearAllMocks();
    mockRouter.canGoBack.mockReturnValue(true);
    activateSessionData("owner");
    queryClient = new QueryClient();
    root = createRoot(document.createElement("div"));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    await closeSessionData();
    queryClient.clear();
  });

  const open = (id: string | null) =>
    act(async () => root.render(
      <QueryClientProvider client={queryClient}>
        <MailSelectionProvider><SelectionProbe />{id === null ? null : <Reader id={id} />}</MailSelectionProvider>
      </QueryClientProvider>,
    ));
  async function openFromList(id: string, order: string[]) {
    await open(id);
    await act(async () => selection.setReaderOrder(order));
  }
  const flush = (run: () => void) =>
    act(async () => { run(); await new Promise((resolve) => setTimeout(resolve, 0)); });

  it("goes to the mail list when a push opened the message and nothing is behind it", async () => {
    mockRouter.canGoBack.mockReturnValue(false);
    await open("a");
    await flush(() => actions.handleMoveToTrash());
    expect(moveToTrash).toHaveBeenCalledTimes(1);
    expect(mockRouter.back).not.toHaveBeenCalled();
    expect(mockRouter.replace.mock.calls).toEqual([["/mail"]]);
  });

  it("frees the actions once the move went through, should the reader still be there", async () => {
    const answer = pending<void>();
    moveToTrash.mockReturnValueOnce(answer.promise);
    await open("a");
    await flush(() => actions.handleMoveToTrash());
    expect(actions.isActionBusy).toBe(true);
    await flush(() => answer.resolve());
    expect(mockShowMoveToast).toHaveBeenCalledTimes(1);
    expect(actions.isActionBusy).toBe(false);
  });

  it("lists a message again where it was when its move fails", async () => {
    moveToTrash.mockRejectedValueOnce(new MailServerError("Email/set: forbidden"));
    await openFromList("b", ["a", "b", "c"]);
    await flush(() => actions.handleMoveToTrash());
    expect(mockRouter.replace).toHaveBeenCalledWith("/mail/message/c");
    expect(selection.readerOrder).toEqual(["a", "b", "c"]);
    expect(mockToast).toHaveBeenCalledWith("Failed to move message to trash.", "error", expect.anything());
  });

  it("is busy while the first archive makes its folder", async () => {
    const folder = pending<string>();
    mockResolveArchive.mockReturnValueOnce(folder.promise);
    await open("a");
    await flush(() => void actions.handleArchive().catch(() => undefined));
    expect(actions.isActionBusy).toBe(true);
    expect(moveToMailbox).not.toHaveBeenCalled();
    await flush(() => folder.resolve("archive"));
    expect(moveToMailbox).toHaveBeenCalledWith(runtime.session, "a", "archive");
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
  });

  it.each([["another message is open", "b"], ["the reader was closed", null]])(
    "archives the message it was asked for and stays put when %s by then",
    async (_case, next) => {
      const folder = pending<string>();
      mockResolveArchive.mockReturnValueOnce(folder.promise);
      await openFromList("a", ["a", "b", "c"]);
      await flush(() => void actions.handleArchive().catch(() => undefined));
      await open(next);
      await flush(() => folder.resolve("archive"));
      expect(moveToMailbox.mock.calls).toEqual([[runtime.session, "a", "archive"]]);
      expect(mockRouter.back).not.toHaveBeenCalled();
      expect(mockRouter.replace).not.toHaveBeenCalled();
      expect(selection.readerOrder).toEqual(["b", "c"]);
    },
  );

  it("archives nothing once the account has signed out", async () => {
    const folder = pending<string>();
    mockResolveArchive.mockReturnValueOnce(folder.promise);
    await open("a");
    await flush(() => void actions.handleArchive().catch(() => undefined));
    await closeSessionData();
    await flush(() => folder.resolve("archive"));
    expect(moveToMailbox).not.toHaveBeenCalled();
  });

  it.each(["refused", "accepted"] as const)(
    "brings nothing back and says nothing when a move is %s after sign-out",
    async (outcome) => {
      const answer = pending<void>();
      moveToTrash.mockReturnValueOnce(answer.promise);
      queryClient.setQueryData(QUERY_KEYS.mailMessages("inbox"), { messages: [{ id: "a" }, { id: "b" }], total: 2 });
      await open("a");
      await flush(() => actions.handleMoveToTrash());
      await open(null);
      await closeSessionData();
      queryClient.clear();
      await flush(() => (outcome === "refused" ? answer.reject(new Error("Timed out")) : answer.resolve()));
      expect(queryClient.getQueryCache().getAll()).toEqual([]);
      expect(mockToast).not.toHaveBeenCalled();
      expect(mockShowMoveToast).not.toHaveBeenCalled();
    },
  );
});
