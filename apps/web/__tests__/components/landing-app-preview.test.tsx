/** @jest-environment jsdom */

import React, { act } from "react";
import { expect, it, jest } from "@jest/globals";
import { createRoot } from "react-dom/client";

Object.assign(globalThis, {
  IS_REACT_ACT_ENVIRONMENT: true,
  ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
});
window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));
jest.mock("@workspace/ui/lib/motion", () => ({
  ...(jest.requireActual("@workspace/ui/lib/motion") as object),
  slideFadeIn: () => null,
}));
jest.mock("@/lib/calendar-api-service", () => ({ calendarApiService: {} }));

import { AppPreview } from "@/components/landing/app-preview";

/** The landing page gives the app's own components what the signed-in screens around them otherwise set. */
it("lays out the sample week and mail as the apps do", async () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(<AppPreview />));

  const rows = Array.from(container.querySelectorAll<HTMLElement>(".group\\/row"));
  expect(rows.map((row) => row.style.height)).toEqual(["64px", "64px", "64px", "64px"]);
  expect(rows.map((row) => row.querySelector("svg[role=img]")?.getAttribute("aria-label"))).toEqual([
    "Maya Lindqvist",
    "Studio Noord",
    "Sam de Vries",
    "Dr. Patel's office",
  ]);
  expect(container.querySelector("[class*='[--calendar-hours-width:']")?.textContent).toContain("Standup");

  await act(async () => root.unmount());
  container.remove();
});
