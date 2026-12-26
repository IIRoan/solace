/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Alert } from "react-native";
import { nativeMailLightTheme as mockTheme } from "@workspace/design-tokens";
import { MailLabelsSheet } from "./MailLabelsSheet";

type InputProps = { value: string; onChangeText: (text: string) => void; onSubmitEditing: () => void };

const mockToast = jest.fn();
let mockInput: InputProps;

jest.mock("react-native", () => ({
  Alert: { alert: jest.fn() },
  Pressable: ({ children, onPress, accessibilityLabel }: { children: ReactNode; onPress: () => void; accessibilityLabel: string }) => (
    <button aria-label={accessibilityLabel} onClick={onPress}>{children}</button>
  ),
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  TextInput: (props: InputProps) => {
    mockInput = props;
    return null;
  },
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
jest.mock("@expo/vector-icons", () => ({ Feather: () => null }));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({ useTheme: () => ({ theme: mockTheme }) }));
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({ useToast: () => ({ toast: mockToast }) }));
jest.mock("@workspace/native-core/components/sheet", () => ({ SheetNavButton: () => null }));
jest.mock("./MailSheetList", () => ({ MailSheetList: ({ children }: { children: ReactNode }) => children }));
jest.mock("@/lib/mail/use-labels", () => ({ LABEL_COLOR_OPTIONS: [] }));

describe("MailLabelsSheet", () => {
  const onCreateLabel = jest.fn<Promise<void>, [string, string]>();
  const onDeleteLabel = jest.fn<Promise<void>, [string]>();
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    jest.clearAllMocks();
    container = document.createElement("div");
    root = createRoot(container);
    await act(async () => root.render(
      <MailLabelsSheet
        labels={[{ id: "work", name: "Work", color: "blue" }]}
        messageKeywords={{}}
        onToggleLabel={jest.fn()}
        onCreateLabel={onCreateLabel}
        onDeleteLabel={onDeleteLabel}
        onBack={jest.fn()}
      />,
    ));
  });
  afterEach(() => act(async () => root.unmount()));

  it("asks before it deletes a label, and says when that failed", async () => {
    onDeleteLabel.mockRejectedValueOnce(new Error("You are offline."));
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Delete label Work"]')?.click());
    expect(onDeleteLabel).not.toHaveBeenCalled();
    const buttons = jest.mocked(Alert.alert).mock.calls[0]?.[2];
    await act(async () => buttons?.find(({ text }) => text === "Delete")?.onPress?.());
    expect(onDeleteLabel.mock.calls).toEqual([["work"]]);
    expect(mockToast.mock.calls).toEqual([["You are offline.", "error"]]);
  });

  it("keeps the typed name until the label was made", async () => {
    onCreateLabel.mockRejectedValueOnce(new Error("You are offline."));
    await act(async () => mockInput.onChangeText("Travel"));
    await act(async () => mockInput.onSubmitEditing());
    expect(mockToast.mock.calls).toEqual([["You are offline.", "error"]]);
    expect(mockInput.value).toBe("Travel");
    onCreateLabel.mockResolvedValueOnce();
    await act(async () => mockInput.onSubmitEditing());
    expect(mockInput.value).toBe("");
  });
});
