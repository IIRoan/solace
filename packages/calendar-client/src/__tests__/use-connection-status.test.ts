/** @jest-environment jsdom */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, jest } from "@jest/globals";

// The package root pulls in mail crypto, which needs a TextEncoder jsdom lacks.
jest.mock("@workspace/calendar-core", () => jest.requireActual<object>("@workspace/calendar-core/service-reachability"));

import { reportReachability, type ConnectionStatus } from "@workspace/calendar-core";
import { useConnectionStatus, type ReachabilityProbes } from "../use-connection-status";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

afterEach(() => {
  act(() => {
    reportReachability("api", true);
    reportReachability("mail", true);
  });
  jest.useRealTimers();
});

function mount(probes: ReachabilityProbes) {
  const seen: { current: ConnectionStatus | null } = { current: null };
  function Probe() {
    seen.current = useConnectionStatus(probes);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() => root.render(React.createElement(Probe)));
  return { seen, unmount: () => act(() => root.unmount()) };
}

it("shows only the servers this screen can check, with a countdown, then says it is back", () => {
  jest.useFakeTimers({ now: Date.UTC(2026, 11, 17, 12, 0, 0) });
  const api = jest.fn(async () => undefined);
  const { seen, unmount } = mount({ api });

  act(() => reportReachability("mail", false));
  expect(seen.current).toBeNull();

  act(() => reportReachability("api", false));
  expect(seen.current).toMatchObject({ kind: "down", label: "Can't reach Solace", retryText: "Retrying in 10s" });
  act(() => jest.advanceTimersByTime(4_000));
  expect(seen.current).toMatchObject({ retryText: "Retrying in 6s" });

  act(() => reportReachability("api", true));
  expect(seen.current).toMatchObject({ kind: "recovered", label: "Back online" });
  act(() => jest.advanceTimersByTime(3_000));
  expect(seen.current).toBeNull();
  unmount();
});
