/** @jest-environment jsdom */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import React, { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { PackedEvent } from "@howljs/calendar-kit";
import type { DecoratedCalendarEvent } from "@workspace/calendar-core";
import { TimelineEventBlock } from "./TimelineEventBlock";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

interface FocusedProps {
  accessible?: boolean;
  accessibilityRole?: string;
  accessibilityLabel?: string;
  accessibilityValue?: { text: string };
  accessibilityActions?: { name: string; label: string }[];
  onAccessibilityAction?: (event: { nativeEvent: { actionName: string } }) => void;
  onAccessibilityTap?: () => void;
  onPress?: () => void;
  children?: ReactNode;
}

const mockFocused: FocusedProps[] = [];

const mockPlatform = { OS: "ios" };

jest.mock("react-native", () => ({
  get Platform() {
    return mockPlatform;
  },
  StyleSheet: { create: (styles: object) => styles, absoluteFill: {} },
  // A Pressable is accessible unless told otherwise, a View only when told so.
  View: (props: FocusedProps) => {
    if (props.accessible) mockFocused.push(props);
    return <div>{props.children}</div>;
  },
  Pressable: (props: FocusedProps) => {
    if (props.accessible !== false) mockFocused.push(props);
    return <div>{props.children}</div>;
  },
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
jest.mock("./use-calendar-text-scale", () => ({ GRID_TEXT_MAX_SCALE: 1.35, useCalendarTextScale: () => 1, useGridLineHeightScale: () => 1 }));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({
  useTheme: () => ({ theme: jest.requireActual("@workspace/design-tokens").nativeLightTheme }),
}));

const source = {
  id: "evt-1",
  title: "Focus",
  calendarId: "cal-1",
  userId: "user-1",
  start: new Date("2026-08-18T07:00:00.000Z"),
  end: new Date("2026-08-18T08:00:00.000Z"),
} as DecoratedCalendarEvent;
const packed: PackedEvent = {
  id: source.id,
  localId: source.id,
  start: { dateTime: source.start.toISOString() },
  end: { dateTime: source.end.toISOString() },
  _internal: { startUnix: source.start.getTime(), endUnix: source.end.getTime(), duration: 60 },
};
const onEventPress = jest.fn();
const onEventAction = jest.fn();

function focusedElement({
  allDay = false,
  editable = true,
  overrides = {},
}: { allDay?: boolean; editable?: boolean; overrides?: Partial<DecoratedCalendarEvent> } = {}): FocusedProps {
  mockFocused.length = 0;
  const root = createRoot(document.createElement("div"));
  act(() =>
    root.render(
      <TimelineEventBlock
        event={{ ...packed, editable }}
        source={{ ...source, ...overrides }}
        allDay={allDay}
        narrow={false}
        timezone="Europe/Amsterdam"
        timeFormat="24h"
        onEventPress={onEventPress}
        onEventAction={onEventAction}
      />,
    ),
  );
  act(() => root.unmount());
  // One element for the whole event: an accessible one inside another is never reached on iOS.
  expect(mockFocused).toHaveLength(1);
  return mockFocused[0];
}

beforeEach(() => {
  jest.clearAllMocks();
  mockPlatform.OS = "ios";
});

it.each([
  ["an event you can change", { editable: true }],
  ["a read-only event", { editable: false }],
])("reads %s as a button with its title, day and time", (_, options) => {
  expect(focusedElement(options)).toMatchObject({
    accessibilityRole: "button",
    accessibilityLabel: "Focus",
    accessibilityValue: { text: "Tuesday 18 August, 09:00 to 10:00" },
  });
});

it("opens the event on a double tap", () => {
  focusedElement().onAccessibilityTap?.();
  expect(onEventPress).toHaveBeenCalledWith(expect.objectContaining({ id: "evt-1" }));
  onEventPress.mockClear();
  focusedElement({ editable: false }).onPress?.();
  expect(onEventPress).toHaveBeenCalledWith(expect.objectContaining({ id: "evt-1" }));
});

it("offers moving and resizing on a timed event you can change", () => {
  const focused = focusedElement();
  expect(focused.accessibilityActions?.map(({ label }) => label)).toEqual([
    "Move 15 minutes earlier",
    "Move 15 minutes later",
    "Move to the previous day",
    "Move to the next day",
    "Start 15 minutes earlier",
    "Start 15 minutes later",
    "End 15 minutes earlier",
    "End 15 minutes later",
  ]);
  focused.onAccessibilityAction?.({ nativeEvent: { actionName: "end-later" } });
  expect(onEventAction).toHaveBeenCalledWith("evt-1", "end-later");
});

it("offers no such actions where dragging does nothing", () => {
  expect(focusedElement({ editable: false }).accessibilityActions).toBeUndefined();
  const allDay = focusedElement({ allDay: true, overrides: { allDay: true } });
  expect(allDay.accessibilityRole).toBe("button");
  expect(allDay.accessibilityValue).toEqual({ text: "Tuesday 18 August, All day" });
  expect(allDay.accessibilityActions).toEqual([]);
});

it("opens the event on Android, which has no tap event for a view", () => {
  mockPlatform.OS = "android";
  for (const allDay of [false, true]) {
    const focused = focusedElement({ allDay });
    expect(focused.accessibilityActions?.[0]).toEqual({ name: "activate" });
    focused.onAccessibilityAction?.({ nativeEvent: { actionName: "activate" } });
  }
  expect(onEventPress).toHaveBeenCalledTimes(2);
  expect(onEventAction).not.toHaveBeenCalled();
});

it.each(["EventItem", "SingleDayBarItem", "MultiDayBarItem"])(
  "is not hidden behind the kit's own touchable in %s",
  (component) => {
    const kitRoot = dirname(require.resolve("@howljs/calendar-kit/package.json"));
    const kitSource = readFileSync(resolve(kitRoot, `src/components/${component}.tsx`), "utf8");
    const touchable = kitSource.match(/<(?:Pressable|TouchableOpacity)\b(?:(?!<(?:Pressable|TouchableOpacity)\b)[\s\S])*?\{renderEvent \?/);
    expect(touchable?.[0]).toContain("accessible={!renderEvent}");
  },
);
