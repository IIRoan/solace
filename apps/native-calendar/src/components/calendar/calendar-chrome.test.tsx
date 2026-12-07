/** @jest-environment jsdom */

import React, { act, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { CalendarBottomChrome } from "./CalendarBottomChrome";
import { CalendarDateBar } from "./CalendarDateBar";
import { CalendarTopToolbar } from "./CalendarTopToolbar";

jest.mock("./useCurrentDateTime", () => ({
  useCurrentDateTime: () => new Date("2026-12-03T13:20:00.000Z"),
}));
jest.mock("react-native", () => ({
  StyleSheet: { create: (styles: object) => styles },
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Text: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  Pressable: ({
    accessibilityLabel,
    children,
    onPress,
  }: {
    accessibilityLabel?: string;
    children?: ReactNode;
    onPress: () => void;
  }) => (
    <button type="button" aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
}));
jest.mock("@expo/vector-icons", () => ({ Feather: () => null }));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 34, left: 0 }),
}));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({
  useTheme: () => ({
    theme: jest.requireActual("@workspace/design-tokens").nativeLightTheme,
  }),
}));
jest.mock("@workspace/native-core/providers/AuthProvider", () => ({
  useAuth: () => ({ user: { email: "me@example.com", name: "Me" } }),
}));
jest.mock("@workspace/native-core/components/BlobatarAvatar", () => ({
  BlobatarAvatar: () => null,
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
});

function render(element: ReactElement) {
  act(() => root.render(element));
}

function press(label: string) {
  const target = container.querySelector<HTMLButtonElement>(
    `button[aria-label="${label}"]`,
  );
  if (!target) throw new Error(`No button labelled ${label}`);
  act(() => target.click());
}

it("opens the date drawer, calendars and account from the header", () => {
  const onOpenDrawer = jest.fn();
  const onOpenCalendars = jest.fn();
  const onOpenAccount = jest.fn();
  const header = (currentDate: Date) => (
    <CalendarTopToolbar
      currentDate={currentDate}
      timezone="Europe/Amsterdam"
      onOpenDrawer={onOpenDrawer}
      onOpenCalendars={onOpenCalendars}
      onOpenAccount={onOpenAccount}
    />
  );
  render(header(new Date(2026, 11, 3)));
  expect(container.textContent).toBe("December");
  press("Choose date and view");
  press("Calendars");
  press("Settings");
  expect(onOpenDrawer).toHaveBeenCalledTimes(1);
  expect(onOpenCalendars).toHaveBeenCalledTimes(1);
  expect(onOpenAccount).toHaveBeenCalledTimes(1);

  render(header(new Date(2027, 0, 4)));
  expect(container.textContent).toBe("January 2027");
});

it("goes to today, searches and creates from the bottom bar", () => {
  const onTodayPress = jest.fn();
  const onSearchPress = jest.fn();
  const onNewEvent = jest.fn();
  render(
    <CalendarBottomChrome
      onTodayPress={onTodayPress}
      onSearchPress={onSearchPress}
      onNewEvent={onNewEvent}
    />,
  );
  press("Go to today");
  press("Search events");
  press("Create new event");
  expect(onTodayPress).toHaveBeenCalledTimes(1);
  expect(onSearchPress).toHaveBeenCalledTimes(1);
  expect(onNewEvent).toHaveBeenCalledTimes(1);
});

it("steps the view back and forward from the drawer", () => {
  const onForwardPress = jest.fn();
  const onBackwardPress = jest.fn();
  render(
    <CalendarDateBar
      activeView="month"
      currentDate={new Date(2026, 11, 3)}
      timezone="Europe/Amsterdam"
      onForwardPress={onForwardPress}
      onBackwardPress={onBackwardPress}
    />,
  );
  expect(container.textContent).toContain("December");
  press("Navigate backward");
  press("Navigate forward");
  expect(onBackwardPress).toHaveBeenCalledTimes(1);
  expect(onForwardPress).toHaveBeenCalledTimes(1);
});
