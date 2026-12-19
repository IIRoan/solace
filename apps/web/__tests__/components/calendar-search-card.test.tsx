/** @jest-environment jsdom */

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, jest } from "@jest/globals";
import { CalendarSearchCard } from "@/components/calendar-search-card";

jest.mock("lucide-react", () => ({ Mail: () => null, Repeat: () => null, Search: () => null, X: () => null }));
jest.mock("@workspace/ui/components/ui/button", () => ({ Button: () => null }));
jest.mock("@/hooks/use-calendar-search", () => ({
  useCalendarSearch: () => ({ days: [], query: "", rowCount: 0, searching: false }),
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
