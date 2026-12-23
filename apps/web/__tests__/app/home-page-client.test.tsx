/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, expect, it, jest } from "@jest/globals";
import { createRoot } from "react-dom/client";
import { HomePageClient } from "@/app/home-page-client";
import { leaveDepartureNotice, takeDepartureNotice } from "@/lib/departure-notice";

const mockToast = jest.fn<(message: string, options?: unknown) => void>();
jest.mock("@workspace/ui/lib/toast", () => ({
  toast: (...args: Parameters<typeof mockToast>) => mockToast(...args),
}));
jest.mock("next/dynamic", () => () => () => null);
jest.mock("@/components/wallpaper", () => ({ Wallpaper: () => null }));
jest.mock("@/components/landing/landing-navbar", () => ({ LandingNavbar: () => null }));
jest.mock("@/components/landing/landing-sign-in-button", () => ({ LandingSignInButton: () => null }));
jest.mock("@/components/landing/warp-cta", () => ({ WarpCta: () => null }));
jest.mock("@/hooks/use-smooth-router", () => ({ useSmoothRouter: () => ({ push: jest.fn() }) }));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => sessionStorage.clear());

async function open() {
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<HomePageClient />));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 80)));
  act(() => root.unmount());
}

it("shows what the page that ended the session left behind, once", async () => {
  await open();
  expect(mockToast).not.toHaveBeenCalled();
  leaveDepartureNotice("Your account is deleted.");
  await open();
  await open();
  expect(mockToast.mock.calls.map(([message]) => message)).toEqual(["Your account is deleted."]);
  expect(takeDepartureNotice()).toBeNull();
});
