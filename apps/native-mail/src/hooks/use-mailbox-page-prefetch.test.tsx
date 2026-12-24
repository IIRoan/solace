/** @jest-environment jsdom */

import React, { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ListViewToken } from "react-native";
import { QueryClient, QueryClientProvider, useInfiniteQuery } from "@tanstack/react-query";
import { MailServerError, reportReachability } from "@workspace/calendar-core";
import { nextMailboxPosition, type MailboxMessagesPage } from "@/lib/mail/mail-message-cache";
import { useMailboxPagePrefetch } from "./use-mailbox-page-prefetch";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mockToast = jest.fn();
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({ useToast: () => ({ toast: mockToast }) }));

const QUERY_KEY = ["mail", "messages", "inbox"];
const readPage = jest.fn<Promise<MailboxMessagesPage>, [number]>();
let folder: string[];
let list: ReturnType<typeof useMailboxPagePrefetch> & { rows: string[] };
let client: QueryClient;
let root: Root;

function answer(position: number): MailboxMessagesPage {
  return {
    messages: folder.slice(position, position + 2).map((id) => ({ id, mailboxIds: { inbox: true } })),
    total: folder.length,
    position,
  };
}

function Inbox() {
  const query = useInfiniteQuery({
    queryKey: QUERY_KEY,
    initialPageParam: 0,
    retry: false,
    queryFn: ({ pageParam }) => readPage(pageParam),
    getNextPageParam: nextMailboxPosition,
  });
  const rows = query.data?.pages.flatMap((page) => page.messages.map(({ id }) => id)) ?? [];
  const prefetch = useMailboxPagePrefetch(query, rows.length);
  useLayoutEffect(() => {
    list = { ...prefetch, rows };
  });
  return null;
}

const step = async (change: () => void) => {
  await act(async () => change());
  await act(async () => new Promise((done) => setTimeout(done, 5)));
};
/** What FlatList does each time its content changes height, which the loading row at its end does too. */
const contentChanged = () => step(() => list.onEndReached());
const scrollTo = (index: number) => {
  const row: ListViewToken = { item: null, key: String(index), index, isViewable: true };
  return step(() => list.onViewableItemsChanged({ viewableItems: [row] }));
};

beforeEach(async () => {
  folder = ["m1", "m2", "m3", "m4", "m5", "m6"];
  mockToast.mockClear();
  readPage.mockReset().mockImplementation(async (position) => answer(position));
  client = new QueryClient();
  root = createRoot(document.createElement("div"));
  await step(() => root.render(<QueryClientProvider client={client}><Inbox /></QueryClientProvider>));
  expect(list.rows).toEqual(["m1", "m2"]);
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
});

it("lets a refresh finish before it reads on, so mail that moved up is not skipped", async () => {
  let arrive = () => {};
  readPage.mockImplementationOnce((position) => new Promise((resolve) => {
    arrive = () => resolve(answer(position));
  }));
  folder = ["m2", "m3", "m4", "m5", "m6"];
  await step(() => {
    client.invalidateQueries({ queryKey: QUERY_KEY }).catch(() => undefined);
  });
  await contentChanged();
  await contentChanged();
  await step(() => arrive());
  expect(list.rows).toEqual(["m2", "m3", "m4", "m5"]);
  expect(readPage.mock.calls).toEqual([[0], [0], [2]]);
});

it("asks for a page that failed again when the user scrolls or mail answers again, not by itself", async () => {
  readPage.mockRejectedValue(new MailServerError("serverFail"));
  await contentChanged();
  expect(mockToast.mock.calls).toEqual([["Could not load more messages. Pull down to try again.", "error"]]);
  await contentChanged();
  await contentChanged();
  expect(readPage).toHaveBeenCalledTimes(2);
  await scrollTo(1);
  expect(readPage).toHaveBeenCalledTimes(3);
  await contentChanged();
  expect(readPage).toHaveBeenCalledTimes(3);

  readPage.mockImplementation(async (position) => answer(position));
  const answerAgain = () => step(() => {
    reportReachability("mail", false);
    reportReachability("mail", true);
  });
  await answerAgain();
  expect(list.rows).toEqual(["m1", "m2", "m3", "m4"]);
  await answerAgain();
  expect(readPage).toHaveBeenCalledTimes(4);
  await contentChanged();
  expect(list.rows).toEqual(folder);
});
