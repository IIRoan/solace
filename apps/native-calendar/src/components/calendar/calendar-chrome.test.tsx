/** @jest-environment jsdom */

import React, { act, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { CalendarBottomChrome } from "./CalendarBottomChrome";
import { CalendarDateBar } from "./CalendarDateBar";
import { CalendarTopToolbar } from "./CalendarTopToolbar";
import type { ListsPageState } from "@/hooks/use-lists-page";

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
  TextInput: ({ accessibilityLabel }: { accessibilityLabel?: string }) => (
    <input aria-label={accessibilityLabel} />
  ),
}));
jest.mock("react-native-reanimated", () => ({
  __esModule: true,
  default: {
    View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  },
  useAnimatedKeyboard: () => ({ height: { value: 0 } }),
  useAnimatedStyle: (style: () => object) => style(),
}));
jest.mock("@expo/vector-icons", () => ({ Feather: () => null }));
jest.mock("@/components/lists/CatIcon", () => ({ CatIcon: () => null }));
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
jest.mock("@workspace/native-core/components/IdentityAvatar", () => ({
  IdentityAvatar: () => null,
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

it("keeps Today one tap away in the header when Lists has its place in the bottom bar", () => {
  const onTodayPress = jest.fn();
  render(
    <CalendarTopToolbar
      currentDate={new Date(2026, 10, 3)}
      timezone="Europe/Amsterdam"
      onTodayPress={onTodayPress}
      onOpenDrawer={jest.fn()}
      onOpenCalendars={jest.fn()}
      onOpenAccount={jest.fn()}
    />,
  );
  expect(container.querySelector('button[aria-label="Go to today"]')?.textContent).toBe("3");
  press("Go to today");
  expect(onTodayPress).toHaveBeenCalledTimes(1);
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

function listsPage(change: Partial<ListsPageState>): ListsPageState {
  return {
    enabled: true,
    shown: false,
    setMode: jest.fn(),
    text: "",
    setText: jest.fn(),
    clearText: jest.fn(),
    inputRef: { current: null },
    sheet: { root: "lists-settings", count: 0, open: false },
    openIdea: jest.fn(),
    openSearch: jest.fn(),
    openSettings: jest.fn(),
    closeSheet: jest.fn(),
    section: null,
    setSection: jest.fn(),
    cat: { count: 0, awake: false },
    wakeCat: jest.fn(),
    sendCatToSleep: jest.fn(),
    ...change,
  };
}

it("switches to Lists from the bottom bar in Today's place", () => {
  const lists = listsPage({});
  render(
    <CalendarBottomChrome
      onTodayPress={jest.fn()}
      onSearchPress={jest.fn()}
      onNewEvent={jest.fn()}
      lists={lists}
    />,
  );
  expect(container.querySelector('button[aria-label="Go to today"]')).toBeNull();
  press("Lists");
  expect(lists.setMode).toHaveBeenCalledWith("lists");
});

it("adds ideas from the bottom bar on the Lists page", () => {
  const focus = jest.fn();
  const onNewEvent = jest.fn();
  const lists = listsPage({ shown: true });
  Object.assign(lists.inputRef, { current: { focus } });
  render(
    <CalendarBottomChrome
      onTodayPress={jest.fn()}
      onSearchPress={jest.fn()}
      onNewEvent={onNewEvent}
      lists={lists}
    />,
  );
  expect(
    container.querySelector('input[aria-label="Search or paste a link to add an idea"]'),
  ).not.toBeNull();
  expect(container.querySelector('button[aria-label="Search events"]')).toBeNull();
  press("Add an idea");
  expect(focus).toHaveBeenCalledTimes(1);
  expect(onNewEvent).not.toHaveBeenCalled();
  press("Calendar");
  expect(lists.setMode).toHaveBeenCalledWith("calendar");
});

it("searches, wakes the cat, hides On hold and Done and opens Lists settings from the Lists toolbar", () => {
  const toggleHold = jest.fn();
  const toggleDone = jest.fn();
  const onOpenSearch = jest.fn();
  const onWakeCat = jest.fn();
  const onOpenSettings = jest.fn();
  const header = (hidden: boolean) => (
    <CalendarTopToolbar
      currentDate={new Date(2026, 11, 3)}
      timezone="Europe/Amsterdam"
      onOpenDrawer={jest.fn()}
      onOpenCalendars={jest.fn()}
      onOpenAccount={jest.fn()}
      lists={{
        hold: { hidden, count: 5, toggle: toggleHold },
        done: { hidden, count: 3, toggle: toggleDone },
        onOpenSearch,
        onWakeCat: hidden ? undefined : onWakeCat,
        onOpenSettings,
      }}
    />
  );
  render(header(false));
  expect(container.textContent).toBe("Lists");
  expect(container.querySelector('button[aria-label="Calendars"]')).toBeNull();
  press("Search your lists");
  press("Let the cat pick");
  press("Hide On hold");
  press("Hide Done");
  press("Lists settings");
  expect(toggleHold).toHaveBeenCalledTimes(1);
  expect(toggleDone).toHaveBeenCalledTimes(1);
  expect(onOpenSearch).toHaveBeenCalledTimes(1);
  expect(onWakeCat).toHaveBeenCalledTimes(1);
  expect(onOpenSettings).toHaveBeenCalledTimes(1);

  render(header(true));
  expect(container.querySelector('button[aria-label="Let the cat pick"]')).toBeNull();
  press("Show On hold, 5");
  press("Show Done, 3");
  expect(toggleHold).toHaveBeenCalledTimes(2);
  expect(toggleDone).toHaveBeenCalledTimes(2);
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
