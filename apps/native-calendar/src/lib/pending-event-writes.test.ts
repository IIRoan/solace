import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { QueryClient } from "@tanstack/react-query";
import type { CalendarEvent } from "@workspace/calendar-core";

jest.mock("@workspace/native-core/lib/session-data-lifecycle", () => ({
  captureSessionDataScope: () => null,
  isSessionDataScopeCurrent: () => true,
  subscribeSessionDataScope: () => () => undefined,
}));

import { beginEventWrite, isLatestEventWrite } from "./pending-event-writes";

const queryClient = new QueryClient();
const event = (id: string, parentEventId: string) =>
  ({ id, parentEventId, start: new Date("2026-06-08T09:00:00.000Z"), end: new Date("2026-06-08T10:00:00.000Z") }) as CalendarEvent;

describe("isLatestEventWrite", () => {
  afterEach(() => queryClient.clear());

  it.each([
    ["its series and then by itself", "all", "this_only"],
    ["itself and then through its series", "this_only", "all"],
  ] as const)("knows only the later change of an occurrence changed through %s", (_name, first, second) => {
    const detached = event(`row-${first}`, `series-${first}`);
    const earlier = beginEventWrite(queryClient, detached, first);
    const later = beginEventWrite(queryClient, detached, second);
    expect([isLatestEventWrite(earlier), isLatestEventWrite(later)]).toEqual([false, true]);
  });

  it("keeps the way back of a series when another of its occurrences is changed", () => {
    const series = beginEventWrite(queryClient, event("row-1", "series-1"), "all");
    const other = beginEventWrite(queryClient, event("row-2", "series-1"), "this_only");
    expect([isLatestEventWrite(series), isLatestEventWrite(other)]).toEqual([true, true]);
  });
});
