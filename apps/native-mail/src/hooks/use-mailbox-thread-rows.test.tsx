/** @jest-environment jsdom */

import React, { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DEFAULT_MAIL_LIST_FILTERS } from "@workspace/calendar-core";
import { useMailboxThreadRows } from "./use-mailbox-thread-rows";

const loadedPage = {
  data: { pages: [{ messages: [{ id: "m", threadId: "t", receivedAt: "2026-03-28T15:00:00Z" }] }] },
};
let mockPage: object = loadedPage;
const mockExtras: never[] = [];
const client = new QueryClient();
const mockPreviewed = jest.fn();
const mockReadMailHasFile = jest.fn(async (_client: unknown, _runtime: unknown, { id }: { id: string }) => {
  if (id === "unread") throw new Error("No key");
  return id === "file";
});
jest.mock("@workspace/native-core/lib/search/title-index-store", () => ({ isNativeTitleIndexEnabled: async () => true }));
jest.mock("@/lib/search/stored-mail-documents", () => ({
  loadStoredMailDocuments: async () => ({ documents: [{ id: "mail:indexed", source: "mail", title: "", hasFile: false }] }),
}));
jest.mock("@/lib/mail/use-mail", () => ({ useMailboxMessages: () => mockPage }));
jest.mock("@/lib/mail/use-conversation-thread", () => ({ useConversationListExtras: () => mockExtras }));
jest.mock("@/lib/mail/use-conversation-decrypted-previews", () => ({
  readMailHasFile: (...args: Parameters<typeof mockReadMailHasFile>) => mockReadMailHasFile(...args),
  useConversationDecryptedPreviews: (_runtime: unknown, messages: { id: string }[]) => {
    mockPreviewed(messages.map(({ id }) => id));
    return { previews: {}, attachments: {} };
  },
}));
const mockPagePrefetch = jest.fn((..._args: unknown[]) => ({}));
jest.mock("./use-mailbox-page-prefetch", () => ({ useMailboxPagePrefetch: (...args: unknown[]) => mockPagePrefetch(...args) }));
jest.mock("./use-mail-reader-prefetch", () => ({ useMailReaderPrefetch: () => ({}) }));

it("keeps grouped rows stable until the day filter changes", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement("div"));
  const changed = jest.fn();
  const params: Parameters<typeof useMailboxThreadRows>[0] = {
    runtime: undefined,
    mailboxId: "inbox",
    searchActive: false,
    searchRevision: 0,
    searchMessages: [],
    searchQuery: {} as Parameters<typeof useMailboxThreadRows>[0]["searchQuery"],
    listFilters: { ...DEFAULT_MAIL_LIST_FILTERS, age: "today" },
    listFilterActive: true,
    timezone: "UTC",
    dayKey: "2026-03-28",
    refetchRuntime: async () => undefined,
  };
  function Rows({ day }: { day: string }) {
    const { threadRows } = useMailboxThreadRows({ ...params, dayKey: day });
    useEffect(() => changed(threadRows.length), [threadRows]);
    return null;
  }
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><Rows day="2026-03-28" /></QueryClientProvider>));
    await act(async () => root.render(<QueryClientProvider client={client}><Rows day="2026-03-28" /></QueryClientProvider>));
    expect(changed.mock.calls).toEqual([[1]]);
    await act(async () => root.render(<QueryClientProvider client={client}><Rows day="2026-03-29" /></QueryClientProvider>));
    expect(changed.mock.calls).toEqual([[1], [0]]);
  } finally {
    await act(async () => root.unmount());
  }
});

it("calls a mailbox failed only while it has nothing to show", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement("div"));
  const refetch = jest.fn();
  let state: ReturnType<typeof useMailboxThreadRows> | undefined;
  function Rows() {
    const rows = useMailboxThreadRows({
      runtime: undefined,
      mailboxId: "inbox",
      searchActive: false,
      searchRevision: 0,
      searchMessages: [],
      searchQuery: {} as Parameters<typeof useMailboxThreadRows>[0]["searchQuery"],
      listFilters: DEFAULT_MAIL_LIST_FILTERS,
      listFilterActive: false,
      timezone: "UTC",
      dayKey: "2026-03-28",
      refetchRuntime: async () => undefined,
    });
    useEffect(() => { state = rows; });
    return null;
  }
  try {
    mockPage = { isError: true, isPending: false, data: undefined, refetch };
    await act(async () => root.render(<QueryClientProvider client={client}><Rows /></QueryClientProvider>));
    expect(state).toMatchObject({ listFailed: true, listPending: false });
    state?.retryList();
    expect(refetch).toHaveBeenCalledTimes(1);

    mockPage = { ...loadedPage, isError: true };
    await act(async () => root.render(<QueryClientProvider client={client}><Rows /></QueryClientProvider>));
    expect(state).toMatchObject({ listFailed: false });
    expect(state?.threadRows).toHaveLength(1);
  } finally {
    mockPage = loadedPage;
    await act(async () => root.unmount());
  }
});

it("pages the folder and each search in it as lists of their own", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement("div"));
  function Rows({ searchRevision }: { searchRevision: number }) {
    useMailboxThreadRows({
      runtime: undefined,
      mailboxId: "inbox",
      searchActive: searchRevision > 0,
      searchRevision,
      searchMessages: [],
      searchQuery: {} as Parameters<typeof useMailboxThreadRows>[0]["searchQuery"],
      listFilters: DEFAULT_MAIL_LIST_FILTERS,
      listFilterActive: searchRevision > 0,
      timezone: "UTC",
      dayKey: "2026-03-28",
      refetchRuntime: async () => undefined,
    });
    return null;
  }
  try {
    const listIds = new Set<unknown>();
    for (const searchRevision of [0, 1, 2]) {
      await act(async () => root.render(<QueryClientProvider client={client}><Rows searchRevision={searchRevision} /></QueryClientProvider>));
      listIds.add(mockPagePrefetch.mock.lastCall?.[2]);
    }
    expect(listIds.size).toBe(3);
  } finally {
    await act(async () => root.unmount());
  }
});

it("drops encrypted mail from the attachment filter once it was read to hold no file", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement("div"));
  mockPreviewed.mockClear();
  let shown: string[] = [];
  function Rows() {
    const { threadRows } = useMailboxThreadRows({
      runtime: {} as Parameters<typeof useMailboxThreadRows>[0]["runtime"],
      mailboxId: "inbox",
      searchActive: false,
      searchRevision: 0,
      searchMessages: [],
      searchQuery: {} as Parameters<typeof useMailboxThreadRows>[0]["searchQuery"],
      listFilters: { ...DEFAULT_MAIL_LIST_FILTERS, attachments: true },
      listFilterActive: true,
      timezone: "UTC",
      dayKey: "2026-03-28",
      refetchRuntime: async () => undefined,
    });
    useEffect(() => { shown = threadRows.map((row) => row.latestMessage.id); });
    return null;
  }
  try {
    const messages = ["file", "text", "indexed", "unread"].map((id) => ({ id, threadId: id, hasAttachment: true, bodyStructure: { type: "multipart/encrypted" } }));
    mockPage = { data: { pages: [{ messages }] } };
    await act(async () => root.render(<QueryClientProvider client={client}><Rows /></QueryClientProvider>));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(shown.sort()).toEqual(["file", "unread"]);
    expect(mockReadMailHasFile.mock.calls.map(([, , { id }]) => id)).toEqual(["file", "text", "unread"]);
    expect(mockPreviewed.mock.calls.flat(2)).not.toContain("text");
  } finally {
    mockPage = loadedPage;
    await act(async () => root.unmount());
  }
});
