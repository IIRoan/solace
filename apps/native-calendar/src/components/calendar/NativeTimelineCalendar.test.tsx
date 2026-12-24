/** @jest-environment jsdom */

import React, { act, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { CalendarContainer, CalendarHeader } from "@howljs/calendar-kit";
import { KIT_COMPACT_HOUR_HEIGHT, KIT_HOUR_HEIGHT } from "./calendar-kit-adapter";
import { NativeTimelineCalendar } from "./NativeTimelineCalendar";
import { useTimelineTextHourHeight } from "./timeline-hour-height";

type ContainerProps = React.ComponentProps<typeof CalendarContainer>;
type HeaderProps = React.ComponentProps<typeof CalendarHeader>;

const mockUseState = useState;
const mockUseTextHourHeight = useTimelineTextHourHeight;
const mockMounted = jest.fn<void, [ContainerProps]>();
const mockHeader = jest.fn<void, [HeaderProps]>();
const mockTextHourHeight = jest.fn<void, [number]>();

jest.mock("react-native", () => ({
  Platform: { OS: "ios", select: (options: { default?: object }) => options.default },
  Pressable: () => null,
  StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1, absoluteFill: {} },
  Text: () => null,
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  useWindowDimensions: () => ({ fontScale: 1 }),
}));
jest.mock("react-native-gesture-handler", () => ({ Gesture: {}, GestureDetector: () => null }));
jest.mock("react-native-reanimated", () => ({ __esModule: true, default: { View: () => null } }));
jest.mock("@howljs/calendar-kit", () => ({
  CalendarContainer: function MockContainer(props: ContainerProps) {
    mockUseState(() => mockMounted(props));
    return <div>{props.children}</div>;
  },
  CalendarHeader: (props: HeaderProps) => {
    mockHeader(props);
    return null;
  },
  CalendarBody: function MockBody() {
    mockTextHourHeight(mockUseTextHourHeight());
    return null;
  },
}));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({
  useTheme: () => ({
    theme: jest.requireActual("@workspace/design-tokens").nativeLightTheme,
  }),
}));

let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  jest.clearAllMocks();
  root = createRoot(document.createElement("div"));
});

afterEach(() => act(() => root.unmount()));

function render(compact: boolean) {
  act(() =>
    root.render(
      <NativeTimelineCalendar
        view="week"
        selectedDate={new Date(2026, 11, 22)}
        events={[]}
        timezone="Europe/Amsterdam"
        weekStartDay={1}
        workingDays={[1, 2, 3, 4, 5]}
        timeFormat="24h"
        defaultEventDuration={60}
        compact={compact}
        onEventPress={() => {}}
        onTimeSlotPress={() => {}}
        onTimeRangeCreate={() => {}}
        onDateChange={() => {}}
        onEventMove={() => {}}
      />,
    ),
  );
}

it("redraws the open timeline with shorter hours as soon as compact view is switched on", () => {
  render(false);
  expect(mockMounted).toHaveBeenCalledTimes(1);
  expect(mockMounted.mock.lastCall?.[0]).toMatchObject({
    initialTimeIntervalHeight: KIT_HOUR_HEIGHT,
    maxTimeIntervalHeight: KIT_HOUR_HEIGHT,
  });

  render(true);
  expect(mockMounted).toHaveBeenCalledTimes(2);
  expect(mockMounted.mock.lastCall?.[0]).toMatchObject({
    initialTimeIntervalHeight: KIT_COMPACT_HOUR_HEIGHT,
    minTimeIntervalHeight: KIT_COMPACT_HOUR_HEIGHT,
    maxTimeIntervalHeight: KIT_COMPACT_HOUR_HEIGHT,
    initialDate: "2026-12-22",
    allowDragToEdit: true,
    allowDragToCreate: true,
  });
  expect(mockTextHourHeight).toHaveBeenLastCalledWith(KIT_COMPACT_HOUR_HEIGHT);
});

it("keeps all-day events as tall in compact view", () => {
  const rowHeight = (hourHeight: number) =>
    ((mockHeader.mock.lastCall?.[0].eventInitialMinutes ?? 0) / 60) * hourHeight;
  render(false);
  const regular = rowHeight(KIT_HOUR_HEIGHT);
  expect(regular).toBeCloseTo(32);
  render(true);
  expect(rowHeight(KIT_COMPACT_HOUR_HEIGHT)).toBeCloseTo(regular);
});
