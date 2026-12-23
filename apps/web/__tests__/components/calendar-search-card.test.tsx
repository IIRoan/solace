/** @jest-environment jsdom */

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, jest } from "@jest/globals";
import { CalendarSearchCard } from "@/components/calendar-search-card";

jest.mock("lucide-react", () => ({ Mail: () => null, Repeat: () => null, Search: () => null, X: () => null }));
jest.mock("@workspace/ui/components/ui/button", () => ({
  Button: ({ children, onClick }: { children?: unknown; onClick?: () => void }) => (
    <button onClick={onClick}>{typeof children === "string" ? children : null}</button>
  ),
}));
const mockSearch = { days: [], mail: [], query: "", debouncedQuery: "", rowCount: 0, searching: false };
const mockRetry = jest.fn();
let mockFailed = false;
jest.mock("@/hooks/use-calendar-search", () => ({
  useCalendarSearch: () =>
    mockFailed
      ? { ...mockSearch, query: "budget", debouncedQuery: "budget", searching: true, retry: mockRetry }
      : mockSearch,
}));
jest.mock("@/hooks/use-settings", () => ({ useSettings: () => ({ settings: null }) }));
jest.mock("@/hooks/use-user-time-format", () => ({ useUserTimeFormat: () => "24h" }));
jest.mock("@workspace/ui/hooks", () => ({ useShortcutLabel: () => false }));
jest.mock("@workspace/ui/components/calendar", () => ({ getColorSwatchValue: jest.fn() }));
jest.mock("@/components/command-palette/private-search-index-prompt", () => ({
  PrivateSearchIndexPrompt: () => null,
}));
jest.mock("@/components/mail/mail-helpers", () => ({ formatMessageDate: jest.fn() }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it.each([true, false])("restores search focus only if the loading popover still has it (%s)", (focused) => {
  const popover = document.createElement("div");
  popover.dataset.slot = "popover-content";
  popover.tabIndex = -1;
  const outside = document.createElement("button");
  document.body.append(popover, outside);
  const root = createRoot(popover);
  try {
    (focused ? popover : outside).focus();
    act(() => root.render(<CalendarSearchCard onClose={jest.fn()} />));
    expect(document.activeElement).toBe(focused ? popover.querySelector("input") : outside);
  } finally {
    act(() => root.unmount());
    outside.remove();
    popover.remove();
  }
});

it("says the events couldn't be searched instead of finding nothing, and keeps typing possible on another try", () => {
  mockFailed = true;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    act(() => root.render(<CalendarSearchCard onClose={jest.fn()} />));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Couldn't search your events");
    expect(container.textContent).not.toContain("No events or mail match");
    expect(container.querySelector('[role="status"]')?.textContent).toBe("");

    const retry = [...container.querySelectorAll("button")].find((button) => button.textContent === "Try again");
    act(() => retry?.click());

    expect(mockRetry).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(container.querySelector("input"));
  } finally {
    mockFailed = false;
    act(() => root.unmount());
    container.remove();
  }
});
