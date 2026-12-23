/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { unknownPrivateSearchCoverage } from "@workspace/calendar-core";
import { CommandPalette } from "./CommandPalette";

const mockRefetch = jest.fn();
const mockRetryConnection = jest.fn();
let mockConnection: { runtime?: object; provisioned: boolean; connecting: boolean; failed: boolean; retry: () => void };
let mockSearch: { data?: { messages: unknown[] }; isFetching: boolean; isLoadingError: boolean; refetch: () => void };
let mockIndex: { enabled: boolean; documents: unknown[]; isIndexing: boolean; pendingBodies: number; coverage: unknown };
let mockType: (text: string) => void;

jest.mock("react-native", () => ({}));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("@workspace/native-core/providers/CommandPaletteProvider", () => ({ useCommandPalette: () => ({ isOpen: true, close: jest.fn() }) }));
jest.mock("@workspace/native-core/hooks/use-deferred-sheet-action", () => ({ useDeferredSheetAction: () => ({ runAfterClose: jest.fn(), onCloseComplete: jest.fn() }) }));
jest.mock("@workspace/native-core/hooks/use-user-timezone", () => ({ useUserTimezone: () => "UTC" }));
jest.mock("@workspace/native-core/hooks/use-user-time-format", () => ({ useUserTimeFormat: () => "24h" }));
jest.mock("@workspace/native-core/components/BottomSheet", () => ({ BottomSheet: ({ children }: { children?: ReactNode }) => <>{children}</> }));
jest.mock("@workspace/native-core/components/sheet/SheetPageStack", () => ({
  useSheetPageStack: () => ({ push: jest.fn(), reset: jest.fn() }),
  SheetPageStack: ({ renderPage }: { renderPage: (page: string) => ReactNode }) => <>{renderPage("search")}</>,
}));
jest.mock("@workspace/native-core/components/IdentityAvatar", () => ({ IdentityAvatar: () => null }));
jest.mock("@workspace/native-core/components/ui/LoadError", () => ({
  LoadError: ({ title, onRetry }: { title: string; onRetry: () => void }) => <button type="button" onClick={onRetry}>{title}</button>,
}));
jest.mock("@workspace/native-core/components/sheet/SheetSections", () => {
  const Box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    SheetCenteredState: ({ message }: { message: string }) => <p>{message}</p>,
    SheetGroup: Box,
    SheetItem: ({ label }: { label: string }) => <p>{label}</p>,
    SheetScroll: Box,
    SheetSearchField: ({ onChangeText }: { onChangeText: (text: string) => void }) => { mockType = onChangeText; return null; },
    SheetSection: Box,
  };
});
jest.mock("./command-palette/MailSearchFilters", () => ({ MailFilterPage: () => null, MailSearchFilterSection: () => null }));
jest.mock("./command-palette/use-palette-mail-search", () => ({ usePaletteMailSearch: () => mockSearch }));
jest.mock("@/providers/MailSelectionProvider", () => ({ useMailSelection: () => ({ selectedMailboxId: "inbox" }) }));
jest.mock("@/hooks/use-mail-connection", () => ({ useMailConnection: () => mockConnection }));
jest.mock("@/hooks/use-native-title-index", () => ({ useNativeTitleIndex: () => mockIndex }));
jest.mock("@/lib/mail/use-labels", () => ({ useLabels: () => ({ labels: [] }) }));

describe("mail search states", () => {
  let root: Root;
  let container: HTMLDivElement;
  const render = () => act(async () => root.render(<CommandPalette />));
  async function search() {
    await render();
    await act(async () => mockType("invoice"));
    await act(async () => { jest.advanceTimersByTime(300); });
    return container.textContent;
  }

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    jest.useFakeTimers();
    jest.clearAllMocks();
    mockConnection = { runtime: { mailboxes: [] }, provisioned: true, connecting: false, failed: false, retry: mockRetryConnection };
    mockSearch = { data: { messages: [] }, isFetching: false, isLoadingError: false, refetch: mockRefetch };
    mockIndex = { enabled: false, documents: [], isIndexing: false, pendingBodies: 0, coverage: unknownPrivateSearchCoverage() };
    container = document.createElement("div");
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    jest.useRealTimers();
  });

  it("says nothing matched only when the search answered", async () => {
    expect(await search()).toBe("No matches in indexed mail.");
  });

  it("offers to try a failed search again", async () => {
    mockSearch = { isFetching: false, isLoadingError: true, refetch: mockRefetch };
    expect(await search()).toBe("Couldn't search your mail");
    await act(async () => container.querySelector("button")?.click());
    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });

  it("waits for the mailbox, and retries the connection when that is what failed", async () => {
    mockSearch = { isFetching: false, isLoadingError: false, refetch: mockRefetch };
    mockConnection = { ...mockConnection, runtime: undefined, connecting: true };
    expect(await search()).toBe("Searching…");
    mockConnection = { ...mockConnection, connecting: false, failed: true };
    await render();
    await act(async () => container.querySelector("button")?.click());
    expect(mockRetryConnection).toHaveBeenCalledTimes(1);
  });

  it("answers from the on-device index without the mailbox", async () => {
    mockIndex = { ...mockIndex, enabled: true, coverage: unknownPrivateSearchCoverage() };
    mockConnection = { ...mockConnection, runtime: undefined, failed: true };
    expect(await search()).toContain("No matches in indexed mail.");
  });
});
