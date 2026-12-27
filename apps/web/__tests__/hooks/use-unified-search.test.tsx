/** @jest-environment jsdom */

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CalendarEvent } from "@workspace/calendar-core";
import { loadEventSearchCorpus } from "@workspace/calendar-client";
import { calendarCorpusQueryOptions } from "@/lib/search/calendar-corpus";
import { useUnifiedSearch } from "@/hooks/use-unified-search";
import type { JmapEmailMessage } from "@/lib/mail/types";

jest.mock("@workspace/calendar-client", () => ({
  loadEventSearchCorpus: jest.fn(),
}));
jest.mock("@/lib/calendar-api-service", () => ({
  calendarApiService: {
    getCalendars: jest.fn(async () => [{ id: "cal-1", name: "Work" }]),
  },
}));
jest.mock("@/lib/mail/api-service", () => ({ mailDemoApiService: {} }));
jest.mock("@/lib/mail/jmap-client", () => ({ StalwartJmapClient: jest.fn() }));
jest.mock("@/lib/mail/oauth-client", () => ({
  createMailOAuthTokenManager: jest.fn(),
}));
jest.mock("@/lib/search/private-title-index", () => ({
  mailDocumentToMessageStub: jest.fn(),
}));
jest.mock("@/hooks/use-private-title-index", () => ({
  usePrivateTitleIndex: () => ({
    accountId: "user-1",
    documents: [
      {
        id: "calendar:stub-1",
        source: "calendar",
        title: "Quarterly planning stub",
        eventId: "stub-1",
        encryptionStatus: "encrypted-indexed",
      },
    ],
    enabled: true,
    isIndexing: false,
  }),
}));

const mockLoadCorpus = jest.mocked(loadEventSearchCorpus);
const planning: CalendarEvent = {
  id: "event-1",
  title: "Quarterly planning",
  description: "Budget review",
  start: new Date("2026-05-01T10:00:00.000Z"),
  end: new Date("2026-05-01T11:00:00.000Z"),
  calendarId: "cal-1",
  userId: "user-1",
  createdAt: new Date("2026-04-01T10:00:00.000Z"),
  updatedAt: new Date("2026-04-01T10:00:00.000Z"),
};

let root: Root;
let container: HTMLDivElement;

const mailMessage = {
  id: "mail-1",
  subject: "Quarterly planning notes",
  receivedAt: "2026-04-02T10:00:00.000Z",
  mailboxIds: { inbox: true },
} as JmapEmailMessage;

function Harness({
  query,
  mailMessages,
  limitEachSource,
}: {
  query: string;
  mailMessages?: JmapEmailMessage[];
  limitEachSource?: boolean;
}) {
  const { results, retryEvents } = useUnifiedSearch({
    query,
    includeMail: Boolean(mailMessages),
    mailMessages,
    timezone: "Europe/Amsterdam",
    ...(limitEachSource ? { limit: 1, limitEachSource } : {}),
  });
  return (
    <>
      <p>{results.map((result) => result.id).sort().join(",")}</p>
      {retryEvents ? <button type="button" onClick={retryEvents}>Try again</button> : null}
    </>
  );
}

async function renderSearch(query: string, mailMessages?: JmapEmailMessage[], limitEachSource?: boolean) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <Harness query={query} mailMessages={mailMessages} limitEachSource={limitEachSource} />
      </QueryClientProvider>,
    );
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mockLoadCorpus.mockResolvedValue([planning]);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  jest.clearAllMocks();
});

it("shares only the same account’s fresh corpus with the private index", async () => {
  const client = new QueryClient();
  await client.fetchQuery(calendarCorpusQueryOptions("user-1"));
  await client.fetchQuery(calendarCorpusQueryOptions("user-1"));
  expect(mockLoadCorpus).toHaveBeenCalledTimes(1);
  await client.fetchQuery(calendarCorpusQueryOptions("user-2"));
  expect(mockLoadCorpus).toHaveBeenCalledTimes(2);
  client.clear();
});

it("searches calendar events on the device without sending the search words", async () => {
  await renderSearch("budget");

  expect(mockLoadCorpus).toHaveBeenCalledTimes(1);
  // A deleted or moved date of a series is no next date.
  expect(mockLoadCorpus.mock.calls[0]?.[1]).toEqual({ includeExceptions: true });
  expect(JSON.stringify(mockLoadCorpus.mock.calls[0]?.slice(0, 2))).not.toContain(
    "budget",
  );
  expect(container.textContent).toBe("calendar:event-1");
});

it("reads the events again after they failed to load", async () => {
  mockLoadCorpus.mockRejectedValueOnce(new Error("offline"));
  await renderSearch("budget");
  const retry = container.querySelector("button");
  expect(retry).not.toBeNull();

  await act(async () => {
    retry?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  expect(container.textContent).toBe("calendar:event-1");
});

it("keeps index stubs and mail for a plain query", async () => {
  await renderSearch("quarterly", [mailMessage]);

  expect(container.textContent).toBe("calendar:event-1,calendar:stub-1,mail:mail-1");
});

it("caps each source on its own, so events stay beside mail that scores higher", async () => {
  await renderSearch("quarterly", [mailMessage], true);

  expect(container.textContent).toMatch(/^calendar:[\w-]+,mail:mail-1$/);
});

it("applies calendar operators on the device and leaves out mail and index stubs", async () => {
  await renderSearch("quarterly calendar:work before:2026-06-01", [mailMessage]);

  expect(container.textContent).toBe("calendar:event-1");
  expect(JSON.stringify(mockLoadCorpus.mock.calls)).not.toContain("work");
});

it("skips calendar for an operator only mail understands", async () => {
  await renderSearch("from:ana quarterly");

  expect(container.textContent).toBe("");
});
