/** @jest-environment jsdom */

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { formatInstantCalendarDayKey } from "@workspace/calendar-core";
import { useZonedDayKey, zonedDayKeyInstant } from "./use-zoned-day-key";

it("updates the list day at local midnight without a mailbox change", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const nativeIntl = Intl;
  jest.useFakeTimers().setSystemTime(new Date("2026-03-28T22:59:30Z"));
  // Sinon assumes formatRange exists, but native Jest removes it to match Hermes.
  Object.assign(globalThis, { Intl: nativeIntl });
  const timezone = "Europe/Amsterdam";
  const container = document.createElement("div");
  const root = createRoot(container);
  function Day() {
    const key = useZonedDayKey(timezone);
    return <span>{formatInstantCalendarDayKey(zonedDayKeyInstant(key, timezone), timezone)}</span>;
  }
  try {
    await act(async () => root.render(<Day />));
    expect(container.textContent).toBe("2026-03-28");
    await act(async () => { jest.advanceTimersByTime(60_000); });
    expect(container.textContent).toBe("2026-03-29");
  } finally {
    await act(async () => root.unmount());
    jest.useRealTimers();
  }
});
