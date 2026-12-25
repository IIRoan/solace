/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { MailRuntime } from "@/lib/mail/mail-runtime";
import { ComposeScheduleSheet } from "./ComposeScheduleSheet";

type PickerProps = {
  visible: boolean;
  mode: "day" | "time";
  minDate: Date;
  maxDate: Date;
  onPickDay: (day: Date) => void;
  onPickTime: (time: Date) => void;
};
let mockPicker: PickerProps | null = null;

jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
jest.mock("@workspace/native-core/hooks/use-user-timezone", () => ({ useUserTimezone: () => "Europe/Amsterdam" }));
jest.mock("@workspace/native-core/hooks/use-user-time-format", () => ({ useUserTimeFormat: () => "24h" }));
jest.mock("@workspace/native-core/components/picker/DateTimePickerSheet", () => ({
  DateTimePickerSheet: (props: PickerProps) => {
    mockPicker = props;
    return null;
  },
}));
jest.mock("@workspace/native-core/components/BottomSheet", () => ({
  BottomSheet: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  BottomSheetHeader: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  BottomSheetTitle: ({ children }: { children?: ReactNode }) => <h2>{children}</h2>,
  BottomSheetFooter: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
jest.mock("@workspace/native-core/components/sheet/SheetSections", () => ({
  SheetScroll: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  SheetGroup: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  SheetSection: ({ children, footer }: { children?: ReactNode; footer?: string }) => <div>{children}<small>{footer}</small></div>,
  SheetItem: ({ label, value, onPress }: { label: string; value?: string; onPress: () => void }) => (
    <button type="button" aria-label={label} onClick={onPress}>{value}</button>
  ),
  SheetMessage: ({ text }: { text: string }) => <p role="alert">{text}</p>,
  SheetButton: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button type="button" aria-label={label} onClick={onPress} />
  ),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The sheet reads only these two parts of the runtime.
const runtime = { config: { defaultDomain: "solace.test" }, mailServerPolicy: { maxDelayedSendSeconds: 30 * 86_400 } } as unknown as MailRuntime;
let root: Root;
let container: HTMLDivElement;
const onSchedule = jest.fn();
const onDismiss = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-25T10:45:00Z"));
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  jest.restoreAllMocks();
});

const row = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

function render(to: string) {
  act(() => root.render(<ComposeScheduleSheet visible runtime={runtime} recipients={{ to, cc: "", bcc: "" }} onSchedule={onSchedule} onDismiss={onDismiss} />));
}

it("starts at a time that can be scheduled and sends the picked day and time in the user's zone", () => {
  render("tessa@solace.test");
  expect([row("Day")?.textContent, row("Time")?.textContent]).toEqual(["Fri, Dec 25", "12:00"]);

  act(() => row("Day")?.click());
  expect(mockPicker).toMatchObject({ visible: true, mode: "day" });
  act(() => mockPicker?.onPickDay(new Date(2026, 11, 26)));
  expect(mockPicker?.visible).toBe(false);
  act(() => row("Time")?.click());
  expect(mockPicker).toMatchObject({ visible: true, mode: "time" });
  act(() => mockPicker?.onPickTime(new Date(2000, 0, 1, 10, 0)));
  expect([row("Day")?.textContent, row("Time")?.textContent]).toEqual(["Sat, Dec 26", "10:00"]);

  act(() => row("Set time")?.click());
  expect(onSchedule).toHaveBeenCalledWith("2026-12-26T09:00:00Z");
  expect(onDismiss).toHaveBeenCalled();
});

it("offers only days the message may wait, one day ahead for people outside Solace", () => {
  render("tessa@solace.test");
  expect([mockPicker?.minDate, mockPicker?.maxDate]).toEqual([new Date(2026, 11, 25), new Date(2027, 0, 1)]);
  render("sam@example.com");
  expect(mockPicker?.maxDate).toEqual(new Date(2026, 11, 26));
});

it("offers a time that can be scheduled on the last day, until the user picks one", () => {
  render("sam@example.com");
  act(() => mockPicker?.onPickDay(new Date(2026, 11, 26)));
  expect(row("Time")?.textContent).toBe("11:00");
  act(() => row("Set time")?.click());
  expect(onSchedule).toHaveBeenCalledWith("2026-12-26T10:00:00Z");

  act(() => mockPicker?.onPickTime(new Date(2000, 0, 1, 15, 0)));
  expect(row("Time")?.textContent).toBe("15:00");
  act(() => mockPicker?.onPickDay(new Date(2026, 11, 25)));
  expect(row("Time")?.textContent).toBe("15:00");
});

it("refuses a time that has passed and drops the message once another is picked", () => {
  render("tessa@solace.test");
  act(() => mockPicker?.onPickTime(new Date(2000, 0, 1, 9, 0)));
  act(() => row("Set time")?.click());
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("Pick a time at least 2 minutes from now.");
  expect(onSchedule).not.toHaveBeenCalled();
  act(() => mockPicker?.onPickTime(new Date(2000, 0, 1, 14, 0)));
  expect(container.querySelector('[role="alert"]')).toBeNull();
});
