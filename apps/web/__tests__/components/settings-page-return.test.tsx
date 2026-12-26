/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";

let mockFrom: string | null = null;

jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));
jest.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(mockFrom === null ? {} : { from: mockFrom }),
}));
jest.mock("@workspace/ui/components/ui", () => ({ PageLoadingOverlay: () => null }));
jest.mock("@/components/calendar-data-provider", () => ({
  CalendarDataProvider: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("@/components/calendar-provider-wrapper", () => ({
  CalendarProviderWrapper: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("@/components/settings/unified-settings-workspace", () => ({
  UnifiedSettingsWorkspace: ({ backHref }: { backHref: string }) => <a href={backHref}>Back</a>,
}));
jest.mock("@/hooks/use-smooth-router", () => ({ useSmoothRouter: () => ({}) }));
jest.mock("@/lib/auth-client", () => ({
  useSession: () => ({ data: { user: { id: "user-1" } }, isPending: false }),
}));

import { SettingsPageClient } from "@/app/(app)/settings/_client";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  process.env.SOLACE_APP_URL = "https://app.solace.test";
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => act(() => root.unmount()));

describe("the way back out of settings", () => {
  it.each([
    [null, "/calendar"],
    ["/mail?folder=inbox", "/mail?folder=inbox"],
    ["//other.test", "/home"],
    ["/\\other.test", "/home"],
    ["/\t/other.test", "/home"],
    ["https://other.test/mail", "/home"],
  ])("from %j leads to %s", (from, href) => {
    mockFrom = from;
    act(() => root.render(<SettingsPageClient />));
    expect(container.querySelector("a")?.getAttribute("href")).toBe(href);
  });
});
