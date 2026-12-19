/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";

import { MobileTopNav } from "./mobile-top-nav";
import type { CalendarView } from "@workspace/ui/components/calendar/types";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

describe("MobileTopNav", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    // The year shows only outside the current one.
    jest.useFakeTimers({ now: new Date("2026-06-01T12:00:00.000Z") });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    jest.useRealTimers();
  });

  it("names the period and wires its actions", () => {
    const actions = {
      onToday: jest.fn(),
      onOpenQuickNav: jest.fn(),
      onOpenSearch: jest.fn(),
      onOpenCalendars: jest.fn(),
    };

    act(() => {
      root.render(
        <MobileTopNav
          currentDate={new Date("2026-05-21T12:00:00.000Z")}
          currentView="week"
          timezone="UTC"
          {...actions}
        />,
      );
    });

    const buttons = Array.from(container.querySelectorAll("button"));
    expect(buttons.map((button) => button.getAttribute("aria-label") ?? button.textContent)).toEqual([
      "18 – 24 May, change date or view",
      "Today",
      "Search",
      "Calendars",
    ]);
    act(() => buttons.forEach((button) => button.click()));
    for (const action of Object.values(actions)) expect(action).toHaveBeenCalledTimes(1);
  });

  // Noon on March 1 in Kiritimati is still February 28 in every zone west of UTC+12.
  it.each([
    ["day", "Sun 1 Mar"],
    ["3day", "28 Feb – 2 Mar"],
    ["month", "March 2026"],
    ["agenda", "1 – 30 Mar"],
  ] as Array<[CalendarView, string]>)(
    "titles the %s view with the account-zone day",
    (view, title) => {
      act(() => {
        root.render(
          <MobileTopNav
            currentDate={new Date("2026-02-28T22:00:00.000Z")}
            currentView={view}
            timezone="Pacific/Kiritimati"
            onToday={() => {}}
            onOpenQuickNav={() => {}}
            onOpenCalendars={() => {}}
          />,
        );
      });

      expect(document.body.textContent).toContain(title);
    },
  );
});
