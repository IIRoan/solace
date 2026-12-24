import { describe, expect, it } from "@jest/globals";
import { QueryClient } from "@tanstack/react-query";
import { invalidateEventRanges } from "@/hooks/use-calendar-data";
import { webQueryKeys } from "@/lib/query-keys";

const ZONE = "Europe/Amsterdam";

function refreshedBy(start: string | null, end?: string) {
  const queryClient = new QueryClient();
  const lists = {
    december: webQueryKeys.monthEvents("2026-12", ZONE),
    january: webQueryKeys.monthEvents("2027-01", ZONE),
    february: webQueryKeys.monthEvents("2027-02", ZONE),
    upcoming: webQueryKeys.upcomingEvents("user-1"),
  };
  for (const key of Object.values(lists)) queryClient.setQueryData(key, []);
  invalidateEventRanges(queryClient, start, end, ZONE);
  return Object.entries(lists)
    .filter(([, key]) => queryClient.getQueryState(key)?.isInvalidated)
    .map(([name]) => name);
}

describe("invalidateEventRanges", () => {
  it("leaves the months an event is not in alone", () => {
    expect(refreshedBy("2027-01-15T09:00:00Z", "2027-01-15T10:00:00Z")).toEqual(["january", "upcoming"]);
  });

  it("refreshes the neighbouring month whose padding shows the event", () => {
    expect(refreshedBy("2027-01-02T09:00:00Z", "2027-01-02T10:00:00Z")).toEqual(["december", "january", "upcoming"]);
  });

  it("refreshes each month a long event crosses", () => {
    expect(refreshedBy("2026-12-20T09:00:00Z", "2027-02-10T10:00:00Z")).toEqual(["december", "january", "february", "upcoming"]);
  });

  it("refreshes everything when the event's time is unknown", () => {
    expect(refreshedBy(null)).toEqual(["december", "january", "february", "upcoming"]);
  });
});
