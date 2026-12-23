/** @jest-environment jsdom */

import React, { act, useEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { wallClockToUtc, type DecoratedCalendarEvent } from "@workspace/calendar-core";
import { NativeMonthCalendar } from "./NativeMonthCalendar";

const TZ = "Europe/Amsterdam";

jest.mock("./useCurrentDateTime", () => ({
  useCurrentDateTime: () => new Date("2026-12-22T12:00:00.000Z"),
}));
interface MockProps {
  accessibilityLabel?: string;
  children?: ReactNode;
  onLayout?: (event: object) => void;
  onPress?: () => void;
}

const mockUseEffect = useEffect;

jest.mock("react-native", () => {
  const View = ({ accessibilityLabel, children, onLayout }: MockProps) => {
    mockUseEffect(() => {
      onLayout?.({ nativeEvent: { layout: { width: 390, height: 590 } } });
    }, [onLayout]);
    return <div aria-label={accessibilityLabel}>{children}</div>;
  };
  return {
    StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1 },
    ActivityIndicator: () => null,
    Text: ({ children }: MockProps) => <span>{children}</span>,
    View,
    Pressable: ({ accessibilityLabel, children, onPress }: MockProps) => (
      <div
        role="button"
        aria-label={accessibilityLabel}
        onClick={(event) => {
          event.stopPropagation();
          onPress?.();
        }}
      >
        {children}
      </div>
    ),
    Platform: { OS: "ios" },
    useWindowDimensions: () => ({ fontScale: 1 }),
  };
});
jest.mock("react-native-gesture-handler", () => {
  const pan: object = new Proxy({}, { get: () => () => pan });
  return {
    Gesture: { Pan: () => pan },
    GestureDetector: ({ children }: { children: ReactNode }) => children,
  };
});
jest.mock("react-native-reanimated", () => ({
  __esModule: true,
  default: { View: ({ children }: { children?: ReactNode }) => <div>{children}</div> },
  cancelAnimation: () => {},
  useAnimatedStyle: (style: () => object) => style(),
  useSharedValue: (value: number) => ({ get: () => value, set: () => {} }),
  withSpring: (value: number) => value,
}));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({
  useTheme: () => ({
    theme: jest.requireActual("@workspace/design-tokens").nativeLightTheme,
  }),
}));

let container: HTMLDivElement;
let root: Root;
const onDayPress = jest.fn();
const onEventPress = jest.fn();

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  jest.clearAllMocks();
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => act(() => root.unmount()));

const EVENTS = Array.from({ length: 7 }, (_, index) => ({
  id: `event-${index}`,
  title: `Event ${index}`,
  start: wallClockToUtc(new Date(2026, 11, 22), 9 + index, 0, TZ),
  end: wallClockToUtc(new Date(2026, 11, 22), 10 + index, 0, TZ),
  calendarId: "cal-1",
  userId: "user-1",
})) as DecoratedCalendarEvent[];

function render(props: Partial<React.ComponentProps<typeof NativeMonthCalendar>> = {}) {
  act(() =>
    root.render(
      <NativeMonthCalendar
        selectedDate={new Date(2026, 11, 22)}
        events={EVENTS}
        timezone={TZ}
        weekStartDay={1}
        workingDays={[1, 2, 3, 4, 5]}
        timeFormat="24h"
        showWeekNumbers={false}
        compact={false}
        onDayPress={onDayPress}
        onCreateAtDay={() => {}}
        onEventPress={onEventPress}
        onMonthChange={() => {}}
        {...props}
      />,
    ),
  );
}

const labelled = (prefix: string) =>
  Array.from(container.querySelectorAll<HTMLElement>(`[aria-label^="${prefix}"]`));

/** The grid draws the months before and after too; this reads the one in the middle. */
function shownWeekNumbers(month: Date, weekStartDay: number): string[] {
  render({ showWeekNumbers: true, selectedDate: month, weekStartDay });
  const page = container.querySelectorAll(`[aria-label^="Week "]`)[0]?.parentElement?.parentElement
    ?.parentElement?.children[1];
  return Array.from(page?.querySelectorAll(`[aria-label^="Week "]`) ?? [], (cell) =>
    cell.textContent ?? "",
  );
}

// Web's month-view.test.tsx holds the same rows, so the two apps cannot drift apart.
it.each([
  [new Date(2022, 11, 15), 0, ["48", "49", "50", "51", "52"]],
  [new Date(2024, 11, 15), 1, ["48", "49", "50", "51", "52", "1"]],
  [new Date(2026, 11, 15), 1, ["49", "50", "51", "52", "53"]],
  [new Date(2027, 0, 15), 1, ["53", "1", "2", "3", "4"]],
  [new Date(2027, 0, 15), 0, ["53", "1", "2", "3", "4", "5"]],
])("numbers the weeks of %s starting on day %i as web does", (month, weekStartDay, expected) => {
  expect(shownWeekNumbers(month, weekStartDay)).toEqual(expected);
});

it("leaves week numbers out until they are switched on", () => {
  render();
  expect(labelled("Week")).toHaveLength(0);
});

it("keeps every day's spoken name with week numbers and compact view on", () => {
  render({ showWeekNumbers: true, compact: true });
  expect(labelled("Tuesday 22 December, today, 7 events")).toHaveLength(1);
});

it("opens an event from its chip in the regular view", () => {
  render();
  act(() => labelled("Event 0")[0]?.click());
  expect(onEventPress).toHaveBeenCalledWith("event-0");
});

it("shows more events in compact view and makes the whole day the target", () => {
  render();
  expect(container.textContent).toContain("+4 more");
  render({ compact: true });
  expect(container.textContent).toContain("+2 more");
  expect(container.textContent).toContain("Event 4");

  expect(labelled("Event")).toHaveLength(0);
  const chip = Array.from(container.querySelectorAll("span")).find((span) =>
    span.textContent?.includes("Event 0"),
  );
  act(() => chip?.click());
  expect(onEventPress).not.toHaveBeenCalled();
  expect(onDayPress).toHaveBeenCalledWith(new Date(2026, 11, 22));
});
