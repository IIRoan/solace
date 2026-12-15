/** @jest-environment jsdom */

import React, { act } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";

import { PageLoadingOverlay } from "./logo-spinner";
import { loopMotion } from "../../lib/motion";

let mockReducedMotion = false;
const mockCancelAnimation = jest.fn();
jest.mock("../../lib/motion", () => ({
  loopMotion: jest.fn(() => ({ cancel: mockCancelAnimation })),
}));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../hooks/use-cycling-message", () => ({
  useCyclingMessage: () => ({
    message: "Loading",
    isTransitioning: false,
  }),
}));

jest.mock("../../hooks/use-prefers-reduced-motion", () => ({
  usePrefersReducedMotion: () => mockReducedMotion,
}));

function getExpectedDateParts(date: Date) {
  return {
    dayName: new Intl.DateTimeFormat(undefined, {
      weekday: "long",
    }).format(date),
    dayNum: date.getDate().toString().padStart(2, "0"),
    monthName: new Intl.DateTimeFormat(undefined, {
      month: "long",
    }).format(date),
    year: date.getFullYear().toString(),
  };
}

describe("PageLoadingOverlay", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    jest.clearAllMocks();
    mockReducedMotion = false;
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-05-01T12:00:00.000Z"));
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    delete document.documentElement.dataset.calendarBootstrapDate;
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    delete document.documentElement.dataset.calendarBootstrapDate;
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  it("uses long alternating background passes without slowing the progress sweep", () => {
    act(() => root.render(<PageLoadingOverlay isLoading={true} />));
    const sky = container.querySelector<SVGImageElement>("svg image");
    const curtain = container.querySelector<SVGRectElement>("rect[fill^='url(#']");
    if (!sky || !curtain) throw new Error("Starlight background missing");
    const calls = jest.mocked(loopMotion).mock.calls;
    expect(calls.find(([element]) => element === curtain)?.[2]).toEqual({
      duration: 30_000,
      alternate: true,
      easing: "linear",
    });
    expect(calls.find(([element]) => element === sky)?.[2]).toEqual({
      duration: 60_000,
      alternate: true,
      easing: "linear",
    });
    expect(calls.find(([element]) => element === sky)?.[1]).toEqual([
      { transform: "translateX(-270px)" },
      { transform: "translateX(-18px)" },
    ]);
    expect(Number(sky.getAttribute("width"))).toBe(648);
    expect(loopMotion).toHaveBeenCalledWith(expect.anything(), expect.any(Array), { duration: 2800 });
    act(() => root.render(null));
    expect(mockCancelAnimation).toHaveBeenCalledTimes(3);
  });

  it("keeps the background still for reduced motion", () => {
    mockReducedMotion = true;
    act(() => root.render(<PageLoadingOverlay isLoading={true} />));
    expect(loopMotion).not.toHaveBeenCalled();
  });

  it("renders immediately visible when loading starts", () => {
    act(() => {
      root.render(<PageLoadingOverlay isLoading={true} fadeDurationMs={300} />);
    });

    const overlay = document.querySelector<HTMLElement>(
      "[data-page-loading-overlay='true']",
    );

    expect(overlay).not.toBeNull();
    expect(overlay?.style.opacity).toBe("1");
    expect(overlay?.style.visibility).toBe("");
    expect(overlay?.querySelector<HTMLElement>("[style*='mask-image']")?.style.maskImage).toContain("solace-mark.png");
    const starlightSvg = overlay?.querySelector("svg[data-starlight-window='true']");
    expect(starlightSvg).not.toBeNull();
    const skyImage = starlightSvg?.querySelector("image");
    expect(skyImage?.getAttribute("href")).toContain("loading-starlight.jpg");
    expect(Number(skyImage?.getAttribute("opacity"))).toBeLessThanOrEqual(0.5);
    const strokeText = starlightSvg?.querySelector("text[fill='none']");
    expect(Number(strokeText?.getAttribute("stroke-opacity"))).toBeLessThanOrEqual(0.35);
  });

  it("keeps the corner labels readable without competing with the date", () => {
    act(() => root.render(<PageLoadingOverlay isLoading={true} message="Preparing your view…" />));
    const labels = Array.from(container.querySelectorAll('[aria-hidden="true"] span, [aria-hidden="true"] p'));
    for (const text of ["Solace", getExpectedDateParts(new Date()).dayName, "Preparing your view…"]) {
      const label = labels.find((element) => element.textContent === text);
      expect(label?.classList.contains("text-sm")).toBe(true);
      expect(label?.classList.contains(text === "Preparing your view…" ? "text-muted-foreground/70" : "text-muted-foreground/60")).toBe(true);
    }
  });

  it("announces one steady loading status instead of the cycling board", () => {
    act(() => {
      root.render(<PageLoadingOverlay isLoading={true} />);
    });

    const overlay = document.querySelector<HTMLElement>(
      "[data-page-loading-overlay='true']",
    );

    expect(overlay?.getAttribute("role")).toBe("status");
    expect(overlay?.querySelector(".sr-only")?.textContent).toBe("Loading…");
    expect(
      overlay?.querySelector(".sr-only")?.nextElementSibling?.getAttribute(
        "aria-hidden",
      ),
    ).toBe("true");
  });

  it("fades out before unmounting", () => {
    act(() => {
      root.render(<PageLoadingOverlay isLoading={true} fadeDurationMs={300} />);
    });

    act(() => {
      root.render(
        <PageLoadingOverlay isLoading={false} fadeDurationMs={300} />,
      );
    });

    let overlay = document.querySelector<HTMLElement>(
      "[data-page-loading-overlay='true']",
    );

    expect(overlay).not.toBeNull();
    expect(overlay?.style.opacity).toBe("0");
    expect(overlay?.style.pointerEvents).toBe("none");

    act(() => {
      jest.advanceTimersByTime(299);
    });

    overlay = document.querySelector<HTMLElement>(
      "[data-page-loading-overlay='true']",
    );
    expect(overlay).not.toBeNull();

    act(() => {
      jest.advanceTimersByTime(1);
    });

    expect(
      document.querySelector("[data-page-loading-overlay='true']"),
    ).toBeNull();
  });

  it("restores opacity if loading resumes before the fade completes", () => {
    act(() => {
      root.render(<PageLoadingOverlay isLoading={true} fadeDurationMs={300} />);
    });

    act(() => {
      root.render(
        <PageLoadingOverlay isLoading={false} fadeDurationMs={300} />,
      );
    });

    act(() => {
      jest.advanceTimersByTime(150);
    });

    act(() => {
      root.render(<PageLoadingOverlay isLoading={true} fadeDurationMs={300} />);
    });

    const overlay = document.querySelector<HTMLElement>(
      "[data-page-loading-overlay='true']",
    );

    expect(overlay).not.toBeNull();
    expect(overlay?.style.opacity).toBe("1");

    act(() => {
      jest.advanceTimersByTime(300);
    });

    expect(
      document.querySelector("[data-page-loading-overlay='true']"),
    ).not.toBeNull();
  });

  it("uses the current loading date instead of the selected calendar date", () => {
    const staleCalendarDate = new Date("1999-04-17T12:00:00.000Z");
    const loadingNow = new Date("2026-05-01T12:34:00.000Z");
    const expected = getExpectedDateParts(loadingNow);

    jest.setSystemTime(loadingNow);
    document.documentElement.dataset.calendarBootstrapDate =
      staleCalendarDate.toISOString();

    act(() => {
      root.render(<PageLoadingOverlay isLoading={true} fadeDurationMs={300} />);
    });

    const renderedText = container.textContent ?? "";

    expect(renderedText).toContain(expected.dayName);
    expect(renderedText).toContain(expected.dayNum);
    expect(renderedText).toContain(expected.monthName);
    expect(renderedText).toContain(expected.year);
    expect(renderedText).not.toContain("1999");
  });

  it("refreshes the displayed date while the overlay is visible", () => {
    const initialTime = new Date("2026-05-01T23:59:00.000Z");
    const nextMinute = new Date("2026-05-02T00:00:00.000Z");

    jest.setSystemTime(initialTime);

    act(() => {
      root.render(<PageLoadingOverlay isLoading={true} fadeDurationMs={300} />);
    });

    expect(container.textContent ?? "").toContain(
      getExpectedDateParts(initialTime).dayNum,
    );

    act(() => {
      jest.setSystemTime(nextMinute);
      jest.advanceTimersByTime(60_000);
    });

    expect(container.textContent ?? "").toContain(
      getExpectedDateParts(nextMinute).dayNum,
    );
  });
});
