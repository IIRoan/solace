/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { formatPickerDate, utcToPickerDate } from "@workspace/calendar-core";
import { nativeMailLightTheme } from "@workspace/design-tokens";
import { CalendarGrid } from "./CalendarGrid";

let mockTimezone = "Europe/Amsterdam";
type DayProps = { accessibilityLabel: string; accessibilityState?: { selected: boolean; disabled: boolean }; onPress: () => void; children?: ReactNode };

jest.mock("react-native", () => ({
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: ({ accessibilityLabel, accessibilityState, onPress, children }: DayProps) => (
    <button type="button" aria-label={accessibilityLabel} aria-pressed={accessibilityState?.selected} disabled={accessibilityState?.disabled} onClick={onPress}>{children}</button>
  ),
}));
jest.mock("react-native-gesture-handler", () => {
  const pan = { activeOffsetX: () => pan, failOffsetY: () => pan, onUpdate: () => pan, onEnd: () => pan };
  return { Gesture: { Pan: () => pan }, GestureDetector: ({ children }: { children?: ReactNode }) => children };
});
jest.mock("react-native-reanimated", () => ({
  __esModule: true,
  default: { View: ({ children }: { children?: ReactNode }) => <div>{children}</div> },
  Easing: { out: () => () => 0, cubic: () => 0 },
  useAnimatedStyle: () => ({}),
  useSharedValue: () => ({ get: () => 0, set: () => undefined }),
}));
jest.mock("@expo/vector-icons", () => ({ Feather: () => null }));
jest.mock("@workspace/native-core/hooks/use-user-timezone", () => ({ useUserTimezone: () => mockTimezone }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const onSelect = jest.fn();
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  onSelect.mockClear();
  mockTimezone = "Europe/Amsterdam";
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(() => act(() => root.unmount()));

function render(limits: { minDate?: Date; maxDate?: Date } = {}, selectedDate = new Date(2026, 11, 26)) {
  act(() => root.render(<CalendarGrid selectedDate={selectedDate} onSelect={onSelect} weekStartDay={1} theme={nativeMailLightTheme} {...limits} />));
}
const day = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label^="${label}"]`);

it("offers the first and the last allowed day and nothing outside them", () => {
  render({ minDate: new Date(2026, 11, 25, 15), maxDate: new Date(2026, 11, 28) });
  const open = [...container.querySelectorAll<HTMLButtonElement>('button[aria-label^="December"]')].filter((cell) => !cell.disabled);
  expect(open.map((cell) => cell.textContent)).toEqual(["25", "26", "27", "28"]);
  act(() => day("December 28")?.click());
  expect(onSelect).toHaveBeenCalledWith(new Date(2026, 11, 28));
});

it("offers every day without limits and marks the selected one", () => {
  render();
  expect(container.querySelectorAll("button:disabled")).toHaveLength(0);
  expect(day("December 26")?.getAttribute("aria-pressed")).toBe("true");
});

// These zones are never on the same date, so at least one of them differs from the device's.
it.each(["Pacific/Kiritimati", "Pacific/Pago_Pago"])("marks today in the account's zone, %s", (timezone) => {
  mockTimezone = timezone;
  const today = utcToPickerDate(new Date(), timezone);
  render({}, today);
  const marked = [...container.querySelectorAll("button")].map((cell) => cell.getAttribute("aria-label")).filter((name) => name?.endsWith(", today"));
  expect(marked).toEqual([`${formatPickerDate(today, "MMMM d, yyyy")}, today`]);
});
