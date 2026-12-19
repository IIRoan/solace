/** @jest-environment jsdom */

import React, { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { DEFAULT_MAIL_LIST_FILTERS } from "@workspace/calendar-core";
import { useMailboxThreadRows } from "./use-mailbox-thread-rows";

const mockPage = {
  data: { pages: [{ messages: [{ id: "m", threadId: "t", receivedAt: "2026-03-28T15:00:00Z" }] }] },
};
const mockExtras: never[] = [];
jest.mock("../lib/mail/use-mail", () => ({ useMailboxMessages: () => mockPage }));
jest.mock("../lib/mail/use-conversation-thread", () => ({ useConversationListExtras: () => mockExtras }));
jest.mock("../lib/mail/use-conversation-decrypted-previews", () => ({
  useConversationDecryptedPreviews: () => ({ previews: {} }),
}));
jest.mock("./use-mailbox-page-prefetch", () => ({ useMailboxPagePrefetch: () => ({}) }));
jest.mock("./use-mail-reader-prefetch", () => ({ useMailReaderPrefetch: () => ({}) }));

it("keeps grouped rows stable until the day filter changes", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement("div"));
  const changed = jest.fn();
  const params: Parameters<typeof useMailboxThreadRows>[0] = {
    runtime: undefined,
    mailboxId: "inbox",
    searchActive: false,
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
    await act(async () => root.render(<Rows day="2026-03-28" />));
    await act(async () => root.render(<Rows day="2026-03-28" />));
    expect(changed.mock.calls).toEqual([[1]]);
    await act(async () => root.render(<Rows day="2026-03-29" />));
    expect(changed.mock.calls).toEqual([[1], [0]]);
  } finally {
    await act(async () => root.unmount());
  }
});
