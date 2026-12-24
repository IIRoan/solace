import { describe, expect, it, jest } from "@jest/globals";
import { calendarTitleDocuments } from "@workspace/calendar-core";
import type {
  CalendarEvent,
  EventSearchCorpusParams,
  EventSearchCorpusResult,
} from "@workspace/calendar-core";

import { CalendarApiService } from "../calendar-api-service";
import {
  loadEventSearchCorpus,
  sealReadableInvitations,
} from "../event-search-corpus";
import { HttpClient } from "../http-client";
import { spyOnRequests } from "./spy-on-requests";

const event = (id: string): CalendarEvent => ({
  id,
  title: `Event ${id}`,
  start: new Date("2026-08-24T09:00:00.000Z"),
  end: new Date("2026-08-24T09:30:00.000Z"),
  calendarId: "cal-1",
  userId: "user-1",
  createdAt: new Date("2026-08-01T00:00:00.000Z"),
  updatedAt: new Date("2026-08-01T00:00:00.000Z"),
});

function pagedCorpus(pages: CalendarEvent[][]) {
  return jest.fn(
    async (params: EventSearchCorpusParams = {}): Promise<EventSearchCorpusResult> => {
      const index = pages.findIndex((page) => page.at(-1)?.id === params.afterId) + 1;
      return {
        events: pages[index] ?? [],
        nextAfterId: index + 1 < pages.length ? (pages[index]?.at(-1)?.id ?? null) : null,
      };
    },
  );
}

describe("loadEventSearchCorpus", () => {
  it("indexes readable titles from every page and forwards cancellation", async () => {
    const getEventSearchCorpus = pagedCorpus([[{ ...event("a"), title: " " }], [event("b")]]);
    const { signal } = new AbortController();
    const documents = calendarTitleDocuments(await loadEventSearchCorpus({ getEventSearchCorpus }, {}, signal));
    expect(documents.map((document) => document.id)).toEqual(["calendar:b"]);
    expect(getEventSearchCorpus).toHaveBeenLastCalledWith({ limit: 1000, afterId: "a" }, signal);
  });

  it("reads every page and never sends a search word", async () => {
    const getEventSearchCorpus = pagedCorpus([[event("a")], [event("b")]]);

    const events = await loadEventSearchCorpus({ getEventSearchCorpus });

    expect(events.map((e) => e.id)).toEqual(["a", "b"]);
    expect(getEventSearchCorpus.mock.calls.map(([params]) => params)).toEqual([
      { limit: 1000 },
      { limit: 1000, afterId: "a" },
    ]);
  });
});

describe("CalendarApiService.getEventSearchCorpus", () => {
  it("asks for series exceptions only when an export needs them", async () => {
    const client = new HttpClient({ baseURL: "https://api.test", retries: 0 });
    const get = spyOnRequests(client, "get")
      .mockResolvedValue({ events: [], nextAfterId: null } as never);
    const service = new CalendarApiService(client);

    await loadEventSearchCorpus(service, { includeExceptions: true });
    await loadEventSearchCorpus(service);

    expect(get.mock.calls.map(([path]) => path)).toEqual([
      "/api/events/search-corpus?includeExceptions=true&limit=1000",
      "/api/events/search-corpus?limit=1000",
    ]);
  });
});

describe("sealReadableInvitations", () => {
  it("seals every readable invitation copy the server lists", async () => {
    const getEventSearchCorpus = pagedCorpus([[event("a"), event("b")]]);
    const sealImportedInvitationIfNeeded = jest.fn(async (e: CalendarEvent) => e);

    await sealReadableInvitations(
      { getEventSearchCorpus, sealImportedInvitationIfNeeded },
      () => true,
    );

    expect(getEventSearchCorpus).toHaveBeenCalledWith(
      { readableInvitations: true, limit: 1000 },
      undefined,
    );
    expect(sealImportedInvitationIfNeeded.mock.calls.map(([e]) => e.id)).toEqual([
      "a",
      "b",
    ]);
  });

  it("seals nothing more once another account took over", async () => {
    let current = true;
    const sealImportedInvitationIfNeeded = jest.fn(async (e: CalendarEvent) => {
      current = false;
      return e;
    });

    await sealReadableInvitations(
      {
        getEventSearchCorpus: pagedCorpus([["a", "b", "c", "d", "e"].map((id) => event(id))]),
        sealImportedInvitationIfNeeded,
      },
      () => current,
    );

    expect(sealImportedInvitationIfNeeded).toHaveBeenCalledTimes(4);
  });
});
