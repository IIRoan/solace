/** @jest-environment jsdom */

import React, { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ListViewToken } from "react-native";
import { QueryClient, QueryClientProvider, useInfiniteQuery, type InfiniteData } from "@tanstack/react-query";
import { cancelMailMessageReads } from "@workspace/calendar-client";
import { MailServerError, reportReachability } from "@workspace/calendar-core";
import { nextMailboxPosition, type MailboxMessagesPage } from "@/lib/mail/mail-message-cache";
import { useMailboxPagePrefetch } from "./use-mailbox-page-prefetch";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mockToast = jest.fn();
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({ useToast: () => ({ toast: mockToast }) }));

const QUERY_KEY = ["mail", "messages", "inbox"];
const readPage = jest.fn<Promise<MailboxMessagesPage>, [number]>();
let folder: string[];
let list: ReturnType<typeof useMailboxPagePrefetch> & { rows: string[]; pull: () => void };
let client: QueryClient;
let root: Root;

function answer(position: number): MailboxMessagesPage {
  return {
    messages: folder.slice(position, position + 2).map((id) => ({ id, mailboxIds: { inbox: true } })),
    total: folder.length,
    position,
  };
}

let isPaused = false;
function Inbox({ folderId = "inbox" }: { folderId?: string }) {
  const query = useInfiniteQuery({
    queryKey: ["mail", "messages", folderId],
    initialPageParam: 0,
    retry: false,
    queryFn: ({ pageParam }) => readPage(pageParam),
    getNextPageParam: nextMailboxPosition,
  });
  const rows = query.data?.pages.flatMap((page) => page.messages.map(({ id }) => id)) ?? [];
  const prefetch = useMailboxPagePrefetch(query, rows.length, folderId, isPaused);
  const pull = () => { query.refetch().catch(() => undefined); };
  useLayoutEffect(() => {
    list = { ...prefetch, rows, pull };
  });
  return null;
}

const step = async (change: () => void) => {
  await act(async () => change());
  await act(async () => jest.advanceTimersByTimeAsync(5));
};
/** What FlatList does each time its content changes height, which the loading row at its end does too. */
const contentChanged = () => step(() => list.onEndReached());
const scrollTo = (index: number) => {
  const row: ListViewToken = { item: null, key: String(index), index, isViewable: true };
  return step(() => list.onViewableItemsChanged({ viewableItems: [row] }));
};

const show = (folderId?: string) =>
  step(() => root.render(<QueryClientProvider client={client}><Inbox folderId={folderId} /></QueryClientProvider>));
/** Pulls the list down; the answer comes once the list has shown that it refreshes, as over a network. */
const pullDown = async () => {
  let arrive = () => {};
  const answerNow = readPage.getMockImplementation() ?? (async (position: number) => answer(position));
  readPage.mockImplementationOnce((position) => new Promise((resolve) => {
    arrive = () => resolve(answerNow(position));
  }));
  await step(() => list.pull());
  await step(() => arrive());
};
const mailAnswers = (isReachable: boolean) => step(() => reportReachability("mail", isReachable));
const connectionCardGoes = () => act(async () => jest.advanceTimersByTimeAsync(3_000));
/** What starring a mail does to the list, which also clears the error of its last request. */
const starFirst = () =>
  step(() => client.setQueryData<InfiniteData<MailboxMessagesPage>>(QUERY_KEY, (data) => data && {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      messages: page.messages.map((message, index) => (index === 0 ? { ...message, keywords: { $flagged: true } } : message)),
    })),
  }));

beforeEach(async () => {
  isPaused = false;
  jest.useFakeTimers();
  folder = ["m1", "m2", "m3", "m4", "m5", "m6"];
  mockToast.mockClear();
  readPage.mockReset().mockImplementation(async (position) => answer(position));
  client = new QueryClient();
  root = createRoot(document.createElement("div"));
  await show();
  expect(list.rows).toEqual(["m1", "m2"]);
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  reportReachability("mail", true);
  jest.runOnlyPendingTimers();
  jest.useRealTimers();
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
  const answerAgain = async () => {
    await mailAnswers(false);
    await mailAnswers(true);
  };
  await answerAgain();
  expect(list.rows).toEqual(["m1", "m2", "m3", "m4"]);
  await answerAgain();
  expect(readPage).toHaveBeenCalledTimes(4);
  await contentChanged();
  expect(list.rows).toEqual(folder);
});

it("loads the page that failed once the list was pulled down, though a short list keeps its height", async () => {
  readPage.mockRejectedValueOnce(new MailServerError("serverFail"));
  await contentChanged();
  await contentChanged();
  expect(list.rows).toEqual(["m1", "m2"]);
  await pullDown();
  expect(list.rows).toEqual(["m1", "m2", "m3", "m4"]);
  expect(readPage.mock.calls).toEqual([[0], [2], [0], [2]]);
});

it("still loads the page that failed when mail answers again after a pull that failed too", async () => {
  await mailAnswers(false);
  readPage.mockRejectedValue(new TypeError("Network request failed"));
  await contentChanged();
  await pullDown();
  readPage.mockImplementation(async (position) => answer(position));
  await mailAnswers(true);
  expect(list.rows).toEqual(["m1", "m2", "m3", "m4"]);
});

it("does not read on behind rows that could not be refreshed", async () => {
  let fail = () => {};
  readPage.mockImplementationOnce(() => new Promise((_, reject) => {
    fail = () => reject(new MailServerError("serverFail"));
  }));
  folder = ["m2", "m3", "m4", "m5", "m6"];
  await step(() => list.pull());
  await contentChanged();
  await step(() => fail());
  expect(list.rows).toEqual(["m1", "m2"]);
  expect(readPage.mock.calls).toEqual([[0], [0]]);
  await starFirst();
  await scrollTo(1);
  expect(list.rows).toEqual(["m2", "m3", "m4", "m5"]);
  expect(readPage.mock.calls).toEqual([[0], [0], [0], [2]]);
});

it.each(["succeeded", "failed"])("waits for a refresh that a star interrupted, when the one before %s", async (before) => {
  folder = ["m2", "m3", "m4", "m5", "m6"];
  if (before === "failed") {
    readPage.mockRejectedValueOnce(new MailServerError("serverFail"));
    await step(() => list.pull());
    await starFirst();
  }
  readPage.mockImplementationOnce(() => new Promise(() => {}));
  await step(() => list.pull());
  await scrollTo(1);
  // A page asked for now would still be on its way when the star is saved.
  readPage.mockImplementation((position) => new Promise((resolve) => setTimeout(() => resolve(answer(position)), 20)));
  let resume = async () => {};
  await step(async () => {
    resume = await cancelMailMessageReads(client, [["mail", "messages"]]);
  });
  await starFirst();
  await act(async () => {
    resume().catch(() => undefined);
    await jest.advanceTimersByTimeAsync(100);
  });
  expect(list.rows).toEqual(["m2", "m3", "m4", "m5"]);
});

it.each(["is still wanted", "was read meanwhile"])("tells of a refresh that fails after a star only while the page %s", async (page) => {
  readPage.mockImplementationOnce(() => new Promise(() => {}));
  await step(() => list.pull());
  await scrollTo(1);
  let resume = async () => {};
  await step(async () => {
    resume = await cancelMailMessageReads(client, [["mail", "messages"]]);
  });
  await starFirst();
  if (page === "was read meanwhile") await scrollTo(1);
  readPage.mockImplementationOnce(() => new Promise((_resolve, reject) => setTimeout(() => reject(new MailServerError("serverFail")), 20)));
  await act(async () => {
    resume().catch(() => undefined);
    await jest.advanceTimersByTimeAsync(100);
  });
  expect(mockToast).toHaveBeenCalledTimes(page === "is still wanted" ? 1 : 0);
  await scrollTo(1);
  expect(list.rows.slice(0, 4)).toEqual(["m1", "m2", "m3", "m4"]);
});

it("says once per folder that a page failed, and nothing while the connection card says it", async () => {
  readPage.mockImplementation(async (position) => {
    if (position > 0) throw new MailServerError("serverFail");
    return answer(position);
  });
  await mailAnswers(false);
  await scrollTo(1);
  expect(mockToast).not.toHaveBeenCalled();
  await mailAnswers(true);
  await scrollTo(1);
  expect(mockToast).not.toHaveBeenCalled();
  await connectionCardGoes();
  await scrollTo(1);
  expect(mockToast).toHaveBeenCalledTimes(1);
  await pullDown();
  expect(readPage.mock.calls.slice(-2)).toEqual([[0], [2]]);
  expect(mockToast).toHaveBeenCalledTimes(1);
  await show("archive");
  await scrollTo(1);
  expect(mockToast).toHaveBeenCalledTimes(2);
});

it("does not ask for the page another list is owed", async () => {
  await show("search 1");
  readPage.mockRejectedValueOnce(new MailServerError("serverFail"));
  await scrollTo(1);
  expect(mockToast).toHaveBeenCalledTimes(1);
  await show();
  readPage.mockClear();
  await pullDown();
  await mailAnswers(false);
  await mailAnswers(true);
  expect(readPage.mock.calls).toEqual([[0]]);
});

it("leaves the list that is open now alone when an answer for the last one comes late", async () => {
  await show("search 1");
  let fail = () => {};
  readPage.mockImplementationOnce(() => new Promise((_, reject) => {
    fail = () => reject(new MailServerError("serverFail"));
  }));
  await scrollTo(1);
  await show();
  await scrollTo(1);
  expect(list.rows).toEqual(["m1", "m2", "m3", "m4"]);
  await step(() => fail());
  expect(mockToast).not.toHaveBeenCalled();

  await show("search 2");
  let arrive = () => {};
  readPage.mockImplementationOnce((position) => new Promise((resolve) => {
    arrive = () => resolve(answer(position));
  }));
  await step(() => list.pull());
  await scrollTo(1);
  await show();
  await step(() => arrive());
  expect(list.rows).toEqual(["m1", "m2", "m3", "m4"]);
});

it("reads the page wanted while paused once the list goes on", async () => {
  isPaused = true;
  await show();
  await contentChanged();
  expect(readPage).toHaveBeenCalledTimes(1);
  isPaused = false;
  await show();
  expect(list.rows).toEqual(["m1", "m2", "m3", "m4"]);
});
