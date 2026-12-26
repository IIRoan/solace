/** @jest-environment jsdom */

import React, { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider, useInfiniteQuery } from "@tanstack/react-query";
import { Alert } from "react-native";
import { MailServerError, type MailMailboxRestore } from "@workspace/calendar-core";
import { activateSessionData, closeSessionData } from "@workspace/native-core/lib/session-data-lifecycle";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import type { MailRuntime } from "@/lib/mail/mail-runtime";
import { MailSelectionProvider, useMailSelection, type MailSelectionContextValue } from "@/providers/MailSelectionProvider";
import { useMailMutations, useUndoMailMove } from "@/lib/mail/use-mail";
import { useMailBulkActions } from "./use-mail-bulk-actions";
import { useMailMessageActions, type MailMessageActions } from "./use-mail-message-actions";
import { useMailRowHandlers } from "./use-mail-row-handlers";

const mockRouter = { back: jest.fn(), canGoBack: jest.fn(() => true), push: jest.fn(), replace: jest.fn() };
const mockToast = jest.fn();
const mockShowMoveToast = jest.fn();
const mockResolveArchive = jest.fn<Promise<string>, []>();

jest.mock("react-native", () => ({ Alert: { alert: jest.fn() } }));
jest.mock("expo-router", () => ({ useRouter: () => mockRouter }));
jest.mock("expo-web-browser", () => ({}));
jest.mock("@workspace/native-core/providers/AuthProvider", () => ({ useAuth: () => ({ user: { id: "owner" } }) }));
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

const moveToMailbox = jest.fn(async (): Promise<void> => undefined);
const bulkMoveToMailbox = jest.fn(async (): Promise<void> => undefined);
const destroyMessagesIn = jest.fn(async (): Promise<MailMailboxRestore[]> => []);
const bulkMarkAsRead = jest.fn(async (): Promise<void> => undefined);
const toggleFlagged = jest.fn(async (): Promise<void> => undefined);
const restoreMessageMailboxes = jest.fn(async (): Promise<MailMailboxRestore[]> => []);
const emptyMailbox = jest.fn(async () => ({ deletedIds: ["junk"], left: [] }));
const runtime = {
  client: { moveToMailbox, bulkMoveToMailbox, destroyMessagesIn, emptyMailbox, bulkMarkAsRead, toggleFlagged, restoreMessageMailboxes },
  session: {},
  mailboxes: [{ id: "inbox", role: "inbox" }, { id: "trash", role: "trash" }],
} as unknown as MailRuntime; // Only the client calls the moves make are exercised.

let actions: MailMessageActions;
let bulkActions: ReturnType<typeof useMailBulkActions>;
let selection: MailSelectionContextValue;
let rows: ReturnType<typeof useMailRowHandlers>;
let listMutations: ReturnType<typeof useMailMutations>;

function Reader({ id, folder = "inbox" }: { id: string; folder?: string }) {
  const current = useMailMessageActions({
    messageId: id,
    message: { id, keywords: { $seen: true }, mailboxIds: { [folder]: true } },
    runtime,
  });
  useEffect(() => { actions = current; });
  return null;
}

function SelectedMail({ ids, folder, connected }: { ids: string[]; folder: string; connected: MailRuntime }) {
  const mutations = useMailMutations(connected);
  const current = useMailBulkActions({
    mutations,
    runtime: connected,
    mailboxes: connected.mailboxes,
    mailboxId: folder,
    labels: [],
    isInTrash: folder === "trash",
    bulkIds: ids,
    unreadSelectedIds: [],
    readSelectedIds: [],
    unflaggedSelectedIds: [],
    flaggedSelectedIds: [],
    clearSelection: () => undefined,
    closeSheet: () => undefined,
    showMoveToast: mockShowMoveToast,
  });
  useEffect(() => { bulkActions = current; });
  return null;
}

function SwipedList() {
  const mutations = useMailMutations(runtime);
  const current = useMailRowHandlers({
    mutations,
    runtime,
    mailboxId: "inbox",
    isInTrash: false,
    orderedMessageIds: [],
    onToggleSelect: () => undefined,
    onMove: () => undefined,
    showMoveToast: mockShowMoveToast,
  });
  useEffect(() => { rows = current; listMutations = mutations; });
  return null;
}

/** The inbox as the server answers it, one page per list of ids. */
let serverPages: string[][];
/** Answers of list reads held back until the test lets them go. */
let heldReads: (() => void)[] | null;
let undoMove: ReturnType<typeof useUndoMailMove>["mutate"];
let readNextPage: () => Promise<unknown>;

function Inbox() {
  const { fetchNextPage } = useInfiniteQuery({
    queryKey: QUERY_KEYS.mailMessages("inbox"),
    staleTime: Infinity,
    initialPageParam: 0,
    queryFn: async ({ pageParam }) => {
      const messages = (serverPages[pageParam] ?? []).map((id) => ({ id, mailboxIds: { inbox: true }, receivedAt: "2026-12-01T10:00:00Z" }));
      if (heldReads) {
        const held = pending<void>();
        heldReads.push(() => held.resolve());
        await held.promise;
      }
      return { messages, total: serverPages.flat().length, position: pageParam };
    },
    getNextPageParam: ({ position }) => (position + 1 < serverPages.length ? position + 1 : undefined),
  });
  const { mutate } = useUndoMailMove(runtime);
  useEffect(() => { undoMove = mutate; readNextPage = fetchNextPage; });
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

  describe("deleting forever", () => {
    const ELSEWHERE = "Nothing was deleted, because this mail was moved or deleted elsewhere.";
    const show = (screen: React.ReactNode) =>
      act(async () => root.render(
        <QueryClientProvider client={queryClient}><MailSelectionProvider>{screen}</MailSelectionProvider></QueryClientProvider>,
      ));
    const confirm = () => flush(() => {
      const buttons = jest.mocked(Alert.alert).mock.calls.at(-1)?.[2];
      buttons?.find(({ text }) => text === "Delete")?.onPress?.();
    });
    const list = (folder: string) => QUERY_KEYS.mailMessages(folder);
    const isStale = (folder: string) => queryClient.getQueryState(list(folder))?.isInvalidated;
    beforeEach(() => {
      const messages = ["a", "b", "c"].map((id) => ({ id, mailboxIds: { trash: true } }));
      queryClient.setQueryData(list("trash"), { messages, total: 3 });
      queryClient.setQueryData(list("inbox"), { messages: [], total: 0 });
    });

    it.each([
      ["deletes the open message only from Trash", [], "Message deleted.", false],
      ["leaves the open message another device took out of Trash", [{ id: "a", mailboxIds: { inbox: true } }], ELSEWHERE, true],
      ["says so when the open message is gone already", [{ id: "a", mailboxIds: {} }], ELSEWHERE, false],
    ])("%s", async (_, left, said, isInboxStale) => {
      destroyMessagesIn.mockResolvedValueOnce(left);
      await show(<Reader id="a" folder="trash" />);
      actions.handleMoveToTrash();
      await confirm();
      expect(destroyMessagesIn.mock.calls).toEqual([[runtime.session, ["a"], "trash"]]);
      expect(mockToast.mock.calls).toEqual([[said]]);
      expect(queryClient.getQueryData(list("trash"))).toMatchObject({ messages: [{ id: "b" }, { id: "c" }] });
      expect(isStale("inbox")).toBe(isInboxStale);
    });

    it.each(["trash", "junk"])("deletes selected mail only from %s, and counts what was deleted", async (folder) => {
      destroyMessagesIn.mockResolvedValueOnce([{ id: "a", mailboxIds: { inbox: true } }]);
      await show(<SelectedMail ids={["a", "b", "c"]} folder={folder} connected={runtime} />);
      bulkActions.handleBulkDeleteForever();
      await confirm();
      expect(destroyMessagesIn.mock.calls).toEqual([[runtime.session, ["a", "b", "c"], folder]]);
      expect(mockToast.mock.calls).toEqual([["Deleted 2 messages."]]);
      expect(isStale("inbox")).toBe(true);
    });

    it("never deletes mail that was only meant for Trash, also when there is no such folder", async () => {
      const withoutTrash = { ...runtime, mailboxes: runtime.mailboxes.filter(({ role }) => role !== "trash") };
      await show(<SelectedMail ids={["a"]} folder="inbox" connected={withoutTrash} />);
      await flush(() => bulkActions.handleBulkTrash());
      expect(destroyMessagesIn).not.toHaveBeenCalled();
      expect(mockToast.mock.calls).toEqual([["Trash folder not found.", "error"]]);
      await show(<SelectedMail ids={["a"]} folder="inbox" connected={runtime} />);
      await flush(() => bulkActions.handleBulkTrash());
      expect(bulkMoveToMailbox.mock.calls).toEqual([[runtime.session, ["a"], "trash"]]);
    });
  });

  describe("in the list", () => {
    beforeEach(() => act(async () => root.render(
      <QueryClientProvider client={queryClient}><MailSelectionProvider><SwipedList /></MailSelectionProvider></QueryClientProvider>,
    )));

    it("tells the outcome of every quick swipe, not only the last", async () => {
      const [first, second, third] = [pending<void>(), pending<void>(), pending<void>()];
      for (const { promise } of [first, second, third]) bulkMoveToMailbox.mockReturnValueOnce(promise);
      mockResolveArchive.mockResolvedValueOnce("archive");
      const settled: string[] = [];
      const swipe = (id: string, run: ((ids: string[]) => void | Promise<unknown>) | undefined) =>
        flush(() => { Promise.resolve(run?.([id])).catch(() => undefined).finally(() => settled.push(id)); });
      await swipe("a", rows.onTrash);
      await swipe("b", rows.onArchive);
      await swipe("c", rows.onTrash);
      await flush(() => { first.reject(new MailServerError("Email/set: forbidden")); second.resolve(); third.resolve(); });
      expect(mockToast.mock.calls).toEqual([["Failed to move message to trash.", "error"]]);
      expect(mockShowMoveToast.mock.calls.map(([said, { messageIds }]) => [said, messageIds])).toEqual([
        ["Archived", ["b"]],
        ["Moved to trash", ["c"]],
      ]);
      expect(settled.sort()).toEqual(["a", "b", "c"]);
    });

    it.each([
      ["read", bulkMarkAsRead, (id: string) => rows.onToggleRead([id], false)],
      ["star", toggleFlagged, (id: string) => rows.onToggleStar(id, false)],
    ])("says that a quick %s swipe failed, also when another followed", async (_, call, swipe) => {
      const [first, second] = [pending<void>(), pending<void>()];
      call.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
      await flush(() => swipe("a"));
      await flush(() => swipe("b"));
      await flush(() => { first.reject(new MailServerError("Email/set: forbidden")); second.resolve(); });
      expect(mockToast.mock.calls).toEqual([["Failed to update message.", "error"]]);
    });

    describe("while the list is being read again", () => {
      const shown = () => queryClient
        .getQueryData<{ pages: { messages: { id: string }[] }[] }>(QUERY_KEYS.mailMessages("inbox"))
        ?.pages.map(({ messages }) => messages.map(({ id }) => id));
      const trash = (id: string) => flush(() => { Promise.resolve(rows.onTrash?.([id])).catch(() => undefined); });
      const answerReads = () => flush(() => {
        const held = heldReads ?? [];
        heldReads = null;
        for (const answer of held) answer();
      });
      const showInbox = async (pages: string[][]) => {
        serverPages = pages;
        heldReads = null;
        await act(async () => root.render(
          <QueryClientProvider client={queryClient}><MailSelectionProvider><SwipedList /><Inbox /></MailSelectionProvider></QueryClientProvider>,
        ));
        await flush(() => undefined);
      };

      it("keeps mail in the list that Undo put back", async () => {
        await showInbox([["a", "b"]]);
        serverPages = [["b"]];
        heldReads = [];
        await trash("a");
        expect(shown()).toEqual([["b"]]);
        serverPages = [["a", "b"]];
        await flush(() => undoMove(mockShowMoveToast.mock.calls[0][1]));
        await answerReads();
        expect(shown()).toEqual([["a", "b"]]);
      });

      it("keeps the next mail that was moved out of the list", async () => {
        await showInbox([["a", "b", "c"]]);
        serverPages = [["b", "c"]];
        heldReads = [];
        await trash("a");
        const answer = pending<void>();
        bulkMoveToMailbox.mockReturnValueOnce(answer.promise);
        await trash("b");
        await answerReads();
        expect(shown()).toEqual([["c"]]);
        serverPages = [["c"]];
        await flush(() => answer.resolve());
        expect(shown()).toEqual([["c"]]);
      });

      it("reads a next page on that quick moves interrupted", async () => {
        await showInbox([["a", "b", "c"], ["d"]]);
        heldReads = [];
        await flush(() => { readNextPage().catch(() => undefined); });
        const answers = [pending<void>(), pending<void>()];
        for (const { promise } of answers) bulkMoveToMailbox.mockReturnValueOnce(promise);
        await trash("a");
        await trash("b");
        await answerReads();
        expect(shown()).toEqual([["c"]]);
        serverPages = [["c"], ["d"]];
        await flush(() => answers[0]?.resolve());
        await flush(() => answers[1]?.resolve());
        await flush(() => undefined);
        expect(shown()).toEqual([["c"], ["d"]]);
      });
    });

    it("deletes nothing from a folder while mail is still being moved", async () => {
      const answer = pending<void>();
      moveToMailbox.mockReturnValueOnce(answer.promise);
      await flush(() => listMutations.moveToMailbox.mutate({ messageId: "rescued", targetMailboxId: "inbox" }));
      const emptied: unknown[] = [];
      const empty = () => flush(() => listMutations.emptyMailbox.mutate("trash", { onSettled: (count, error) => emptied.push(error?.message ?? count) }));
      await empty();
      expect(emptyMailbox).not.toHaveBeenCalled();
      await flush(() => answer.resolve());
      await empty();
      expect(emptied).toEqual([expect.stringMatching(/^Nothing was deleted/), 1]);
    });
  });

  it("goes to the mail list when a push opened the message and nothing is behind it", async () => {
    mockRouter.canGoBack.mockReturnValue(false);
    await open("a");
    await flush(() => actions.handleMoveToTrash());
    expect(moveToMailbox.mock.calls).toEqual([[runtime.session, "a", "trash"]]);
    expect(mockRouter.back).not.toHaveBeenCalled();
    expect(mockRouter.replace.mock.calls).toEqual([["/mail"]]);
  });

  it("frees the actions once the move went through, should the reader still be there", async () => {
    const answer = pending<void>();
    moveToMailbox.mockReturnValueOnce(answer.promise);
    await open("a");
    await flush(() => actions.handleMoveToTrash());
    expect(actions.isActionBusy).toBe(true);
    await flush(() => answer.resolve());
    expect(mockShowMoveToast).toHaveBeenCalledTimes(1);
    expect(actions.isActionBusy).toBe(false);
  });

  it("lists a message again where it was when its move fails", async () => {
    moveToMailbox.mockRejectedValueOnce(new MailServerError("Email/set: forbidden"));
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
      moveToMailbox.mockReturnValueOnce(answer.promise);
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
