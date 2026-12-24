/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { CalendarLoadGate } from "./CalendarLoadGate";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

jest.mock("react-native", () => ({
  StyleSheet: { create: (styles: object) => styles, absoluteFillObject: {} },
  View: ({ children, pointerEvents }: { children?: ReactNode; pointerEvents?: string }) => (
    <div data-touches={pointerEvents}>{children}</div>
  ),
}));
jest.mock("@workspace/native-core/components/ui/loading", () => ({ CenteredLoader: () => <i>Loading</i> }));
jest.mock("@workspace/native-core/components/ui/LoadError", () => ({
  LoadError: ({ title, onRetry }: { title: string; onRetry: () => void }) => <button onClick={onRetry}>{title}</button>,
}));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({
  useTheme: () => ({ theme: jest.requireActual("@workspace/design-tokens").nativeLightTheme }),
}));

const query = (isLoadingError: boolean) => ({ isLoadingError, refetch: jest.fn(async () => undefined) });

function show(account: ReturnType<typeof query>, events: ReturnType<typeof query>, waiting = false) {
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() =>
    root.render(
      <CalendarLoadGate account={[account]} events={events} waiting={waiting}>
        <p>March</p>
      </CalendarLoadGate>,
    ),
  );
  act(() => container.querySelector("button")?.click());
  return container;
}

it("keeps the view under the notice when only its dates failed to load, so it can be swiped back", () => {
  const [account, events] = [query(false), query(true)];
  const container = show(account, events);
  expect(container.textContent).toBe("MarchCouldn't load these dates");
  expect(container.querySelector("[data-touches]")?.getAttribute("data-touches")).toBe("box-none");
  expect(events.refetch).toHaveBeenCalledTimes(1);
  expect(account.refetch).not.toHaveBeenCalled();
});

it("gives way to the error when the account's own settings or calendars are missing", () => {
  const [account, events] = [query(true), query(true)];
  expect(show(account, events, true).textContent).toBe("Couldn't load your calendar");
  expect(account.refetch).toHaveBeenCalledTimes(1);
  expect(events.refetch).toHaveBeenCalledTimes(1);
});

it("waits for the time zone before showing any day", () => {
  expect(show(query(false), query(false), true).textContent).toBe("Loading");
  expect(show(query(false), query(false)).textContent).toBe("March");
});
