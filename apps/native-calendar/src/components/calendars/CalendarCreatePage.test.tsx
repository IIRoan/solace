/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Platform, type TextInputProps } from "react-native";
import type { EventColor } from "@workspace/calendar-core";
import { CalendarCreatePage } from "./CalendarCreatePage";

const mockMutate = jest.fn();
jest.mock("react-native", () => ({ Platform: { OS: "android" } }));
let mockField: TextInputProps | undefined;
let mockCreate: (() => void) | undefined;
let mockSelectColor: ((color: EventColor) => void) | undefined;
let mockSetDefault: ((value: boolean) => void) | undefined;
let mockFieldRenders = 0;

jest.mock("@/hooks/use-calendar-management", () => ({
  useCreateCalendar: () => ({ mutate: mockMutate, isPending: false }),
}));
jest.mock("@/components/event/ColorPicker", () => ({
  ColorPicker: ({ onColorSelect }: { onColorSelect: (color: EventColor) => void }) => {
    mockSelectColor = onColorSelect;
    return null;
  },
}));
jest.mock("@workspace/native-core/components/sheet/SheetPageStack", () => ({
  useSheetPageNavigator: () => ({ back: jest.fn() }),
}));
jest.mock("@workspace/native-core/components/sheet/SheetSections", () => {
  const Slot = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    SheetScroll: Slot, SheetSection: Slot, SheetGroup: Slot, SheetGroupBlock: Slot,
    SheetMessage: ({ text }: { text: string }) => <div>{text}</div>,
    SheetTextField: (props: TextInputProps) => {
      mockField = props;
      mockFieldRenders++;
      return null;
    },
    SheetSwitchItem: ({ onValueChange }: { onValueChange: (value: boolean) => void }) => {
      mockSetDefault = onValueChange;
      return null;
    },
    SheetButton: ({ onPress }: { onPress: () => void }) => {
      mockCreate = onPress;
      return null;
    },
  };
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;

afterEach(() => {
  act(() => root.unmount());
  mockMutate.mockClear();
  jest.restoreAllMocks();
});

it("keeps typing local to the uncontrolled field and retains it across other form edits", () => {
  root = createRoot(document.createElement("div"));
  act(() => root.render(<CalendarCreatePage />));
  const renders = mockFieldRenders;

  expect(mockField).not.toHaveProperty("value");
  expect(mockField?.autoFocus).toBe(false);
  act(() => mockField?.onChangeText?.("  Project calendar  "));
  expect(mockFieldRenders).toBe(renders);
  act(() => mockSelectColor?.("green"));
  act(() => mockSetDefault?.(true));
  act(() => mockCreate?.());

  expect(mockMutate).toHaveBeenCalledWith({ name: "Project calendar", color: "green", isDefault: true }, expect.anything());
});

it("keeps autofocus on iOS", () => {
  jest.replaceProperty(Platform, "OS", "ios");
  root = createRoot(document.createElement("div"));
  act(() => root.render(<CalendarCreatePage />));
  expect(mockField?.autoFocus).toBe(true);
});
