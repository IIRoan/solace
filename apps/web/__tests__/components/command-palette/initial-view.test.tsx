/** @jest-environment jsdom */

import React, { act } from "react";
import { expect, it, jest } from "@jest/globals";
import { createRoot } from "react-dom/client";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));
jest.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({}) }));
jest.mock("@/hooks/use-settings", () => ({ useSettings: () => ({ settings: null, loading: false }) }));
jest.mock("@/hooks/use-event-trash", () => ({ useEventTrash: () => ({ trash: { data: [] } }) }));
jest.mock("@/hooks/use-lists", () => ({ useListsHref: () => null }));
jest.mock("@/hooks/use-linked-auth-accounts", () => ({ useLinkedAuthAccounts: () => ({ data: [] }) }));
jest.mock("@/lib/auth-client", () => ({ useSession: () => ({ data: null, isPending: false }) }));
jest.mock("@/components/calendar-data-provider", () => ({ useSharedCalendarData: () => ({ calendars: [] }) }));
jest.mock("@/components/command-palette/command-palette-actions", () => ({}));

import { useCommandPaletteController } from "@/components/command-palette/use-command-palette-controller";

async function openAt(initialView: string, beside: boolean) {
  const seen: { view?: string; selected?: string } = {};
  function Probe() {
    const palette = useCommandPaletteController({ open: true, onOpenChange: () => {}, initialView, beside });
    seen.view = palette.currentView;
    seen.selected = palette.paletteList.items[palette.paletteList.selectedIndex]?.id;
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  await act(async () => root.unmount());
  return seen;
}

it("highlights the page it is opened at when the list stays beside it", async () => {
  const list = await openAt("main", true);
  const manager = await openAt("calendars", true);
  expect(manager.view).toBe("main");
  expect(manager.selected).toBeDefined();
  expect(manager.selected).not.toBe(list.selected);
});

it("opens the page itself when there is no list beside it", async () => {
  expect((await openAt("calendars", false)).view).toBe("calendars");
});
