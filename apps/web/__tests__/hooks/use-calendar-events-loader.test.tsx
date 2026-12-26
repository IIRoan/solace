/** @jest-environment jsdom */

import React, { act } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot, type Root } from "react-dom/client";
import {
  buildPaddedCalendarMonthRanges,
  getZonedDayUtcBounds,
  wallClockToUtc,
  EVENTS_QUERY_KEY,
  type CalendarEvent,
  type CalendarView,
} from "@workspace/calendar-core";

jest.mock("@/lib/calendar-api-service", () => ({
  calendarApiService: { getEvents: jest.fn() },
}));

import { calendarApiService } from "@/lib/calendar-api-service";
import {
  useCalendarEventsLoader,
} from "@/hooks/use-calendar-events-loader";
import { webQueryKeys } from "@/lib/query-keys";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const mockGetEvents = jest.mocked(calendarApiService.getEvents);

// Zones far from any test machine's zone, so browser-local months would pick the wrong cache.
const ZONES = ["Pacific/Pago_Pago", "UTC", "Pacific/Kiritimati"];

function event(id: string, start: Date, end: Date): CalendarEvent {
  return {
    id,
    title: id,
    start,
    end,
    calendarId: "cal-1",
    userId: "user-1",
    createdAt: start,
    updatedAt: start,
  };
}

let container: HTMLDivElement;
let queryClient: QueryClient;
let root: Root;
let serverEvents: CalendarEvent[];
const loader: { current: ReturnType<typeof useCalendarEventsLoader> | null } = {
  current: null,
};

function Harness({
  autoRefetch,
  initialDate,
  timezone,
  view,
}: {
  autoRefetch: boolean;
  initialDate?: Date;
  timezone: string;
  view?: CalendarView;
}) {
  const value = useCalendarEventsLoader({
    autoRefetch,
    preloadMonthsAhead: 0,
    timezone,
    initialDate,
    view,
  });
  React.useEffect(() => {
    loader.current = value;
  });
  return null;
}

/** Re-rendering keeps the loader mounted, so a new zone reuses its state. */
function renderLoader(
  timezone: string,
  autoRefetch: boolean,
  initialDate?: Date,
  view?: CalendarView,
) {
  act(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <Harness
          autoRefetch={autoRefetch}
          initialDate={initialDate}
          timezone={timezone}
          view={view}
        />
      </QueryClientProvider>,
    );
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  serverEvents = [];
  mockGetEvents.mockImplementation(async (start, end) => ({
    events: serverEvents.filter(
      (item) => item.start < end && item.end > start,
    ),
    categories: [],
    calendars: [],
  }));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  queryClient.clear();
  jest.clearAllMocks();
});

describe("useCalendarEventsLoader in the account time zone", () => {
  it("reports same-count month updates in this zone until unsubscribed", () => {
    renderLoader("UTC", false);
    const notify = jest.fn();
    const unsubscribe = loader.current?.subscribeToCachedEvents(notify);
    const key = webQueryKeys.monthEvents("2026-03", "UTC");
    const start = new Date("2026-03-01T10:00:00Z");
    const first = event("moved", start, new Date("2026-03-01T11:00:00Z"));
    queryClient.setQueryData(key, [first]);
    notify.mockClear();
    queryClient.setQueryData(webQueryKeys.monthEvents("2026-03", "Asia/Tokyo"), [first]);
    expect(notify).not.toHaveBeenCalled();
    queryClient.setQueryData(key, [{ ...first, start: new Date("2026-03-01T09:00:00Z") }]);
    expect(notify).toHaveBeenCalledTimes(1);
    unsubscribe?.();
    queryClient.removeQueries({ queryKey: key });
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("loads the initial date's account-zone month before the calendar moves", async () => {
    // 22:00 UTC on February 28 is already March 1 in Kiritimati.
    renderLoader("Pacific/Kiritimati", true, new Date("2026-02-28T22:00:00.000Z"));
    await act(async () => {
      await Promise.resolve();
    });

    expect(
      queryClient
        .getQueryCache()
        .findAll({ queryKey: EVENTS_QUERY_KEY })
        .map((query) => query.queryKey[1]),
    ).toEqual(["2026-03"]);
  });

  it("loads every day the agenda shows, also when it touches three months", async () => {
    const at = (month: number, day: number) => wallClockToUtc(new Date(2027, month, day), 9, 0, "UTC");
    serverEvents = [at(0, 31), at(1, 3), at(1, 15), at(2, 1)].map((start, index) =>
      event(`event-${index}`, start, new Date(start.getTime() + 30 * 60 * 1000)),
    );
    const settled = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    renderLoader("UTC", true, at(0, 31), "agenda");
    await settled();
    expect(loader.current?.events.map(({ id }) => id)).toEqual(["event-0", "event-1", "event-2", "event-3"]);

    renderLoader("UTC", true, at(0, 31), "month");
    await settled();
    expect(loader.current?.events.map(({ id }) => id)).toEqual(["event-0", "event-1"]);
  });

  it("counts a month as failed only until it was loaded once", async () => {
    const settled = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    const start = new Date("2026-06-10T09:00:00Z");
    const answer = mockGetEvents.getMockImplementation();
    mockGetEvents.mockRejectedValue(new Error("Offline"));
    renderLoader("UTC", true, start);
    await settled();
    expect(loader.current).toMatchObject({ eventsFailed: true, eventsLoading: false, events: [] });

    // The mini calendar asks for the shown month too; that must not take the error away.
    act(() => loader.current?.prefetchRange({ start, end: start }));
    expect(loader.current?.eventsFailed).toBe(true);
    expect(mockGetEvents).toHaveBeenCalledTimes(1);

    serverEvents = [event("a", start, new Date("2026-06-10T10:00:00Z"))];
    if (answer) mockGetEvents.mockImplementation(answer);
    await act(async () => loader.current?.refetchEvents());
    await settled();
    expect(loader.current?.eventsFailed).toBe(false);

    mockGetEvents.mockRejectedValue(new Error("Offline"));
    await act(async () => loader.current?.refetchEvents());
    await settled();
    expect(loader.current?.eventsFailed).toBe(false);
    expect(loader.current?.events.map(({ id }) => id)).toEqual(["a"]);
  });

  it("refetches a month when the account zone changes", async () => {
    // Just after the Kiritimati-padded range of March, but inside the UTC-padded one.
    const edge = new Date("2026-04-07T12:00:00.000Z");
    serverEvents = [event("edge", edge, new Date(edge.getTime() + 30 * 60 * 1000))];
    const month = wallClockToUtc(new Date(2026, 2, 15), 12, 0, "UTC");

    renderLoader("Pacific/Kiritimati", true);
    await act(async () => {
      loader.current?.setMonth(month);
    });
    expect(loader.current?.events.map((item) => item.id)).toEqual([]);

    renderLoader("UTC", true);
    // Await the fetch before its timed observer notification, so an idle timer cannot win the race.
    await act(async () => {
      await queryClient.getQueryCache().find({
        queryKey: webQueryKeys.monthEvents("2026-03", "UTC"),
        exact: true,
      })?.promise;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(mockGetEvents).toHaveBeenCalledTimes(2);
    expect(loader.current?.events.map((item) => item.id)).toEqual(["edge"]);
  });

  it("loads the latest date's month after a zone change", async () => {
    renderLoader("Europe/Amsterdam", true);
    // 00:30 on March 1 in Amsterdam is still February in London.
    await act(async () => {
      loader.current?.setMonth(
        wallClockToUtc(new Date(2026, 2, 1), 0, 30, "Europe/Amsterdam"),
      );
    });
    await act(async () => {
      loader.current?.setMonth(
        wallClockToUtc(new Date(2026, 2, 20), 12, 0, "Europe/Amsterdam"),
      );
    });
    renderLoader("Europe/London", true);

    expect(
      queryClient
        .getQueryCache()
        .findAll({ queryKey: EVENTS_QUERY_KEY, type: "active" })
        .map((query) => query.queryKey[1]),
    ).toEqual(["2026-03"]);
  });

  it.each(ZONES)(
    "caches the whole six-week mini calendar grid of a month in %s",
    async (timezone) => {
      // February 2026 starts on a Sunday, so a Sunday-start grid ends 14 days after the month.
      const lastGridDay = new Date(2026, 2, 14);
      const gridRange = {
        start: getZonedDayUtcBounds(new Date(2026, 1, 1), timezone).start,
        end: getZonedDayUtcBounds(lastGridDay, timezone).end,
      };
      serverEvents = [
        event(
          "last-row",
          wallClockToUtc(lastGridDay, 23, 0, timezone),
          wallClockToUtc(lastGridDay, 23, 30, timezone),
        ),
      ];
      renderLoader(timezone, false);

      // The mini calendar prefetches the neighbouring months too; the last row lives in March's cache.
      await act(async () => {
        for (const range of buildPaddedCalendarMonthRanges(new Date(2026, 1, 1), {
          adjacentMonthDepth: 1,
          timezone,
        })) {
          loader.current?.prefetchRange(range);
        }
      });

      expect(
        loader.current?.getCachedEventsForRange(gridRange)?.map((item) => item.id),
      ).toEqual(["last-row"]);
    },
  );

  it.each(
    ZONES.flatMap((timezone): Array<[string, Date, number, string]> => [
      [timezone, new Date(2026, 10, 30), 23, "2026-11"],
      [timezone, new Date(2026, 11, 1), 0, "2026-12"],
    ]),
  )(
    "loads the %s month of a date at the edge of a month",
    async (timezone, day, hour, month) => {
      renderLoader(timezone, true);

      await act(async () => {
        loader.current?.setMonth(wallClockToUtc(day, hour, 30, timezone));
      });

      expect(
        queryClient
          .getQueryCache()
          .findAll({ queryKey: EVENTS_QUERY_KEY })
          .map((query) => query.queryKey[1])
          .filter((key) => key !== "none"),
      ).toEqual([month]);
    },
  );
});
