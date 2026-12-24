/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Alert, type AlertButton } from "react-native";
import {
  RECOVERY_KEY_ONCE_NOTICE,
  RECOVERY_KIT_NOTICE,
  RECOVERY_KIT_RENEWAL_NOTICE,
} from "@workspace/calendar-core/product-info";
import { RecoveryKitPage } from "./RecoveryKitPage";

const mockMutate = jest.fn();
const mockReset = jest.fn();
const mockCopy = jest.fn(async (_value: string) => true);
const mockShare = jest.fn(async (_content: { message: string }) => ({}));
const mockSheetLock = jest.fn();
const mockDispatch = jest.fn();
const mockPreventRemove = jest.fn<void, [boolean, (event: { data: { action: object } }) => void]>();
const mockUnsavedWork = jest.fn<void, [() => boolean]>();
let mockAuthenticated = true;
let mockKitState: {
  data?: string;
  exists: boolean;
  requiresRenewal?: boolean;
  isPending?: boolean;
};

jest.mock("react-native", () => ({
  Alert: { alert: jest.fn() },
  Share: { share: (content: { message: string }) => mockShare(content) },
  StyleSheet: { create: (styles: object) => styles },
  Text: ({ children }: { children?: ReactNode }) => <p>{children}</p>,
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
jest.mock("@workspace/native-core/components/BottomSheet", () => ({
  useSheetLock: (locked: boolean) => mockSheetLock(locked),
}));
jest.mock("expo-router", () => ({
  useNavigation: () => ({ dispatch: mockDispatch }),
  usePreventRemove: (...input: Parameters<typeof mockPreventRemove>) => mockPreventRemove(...input),
}));
jest.mock("@workspace/native-core/lib/unsaved-work", () => ({
  useUnsavedWork: (isUnsaved: () => boolean) => mockUnsavedWork(isUnsaved),
}));
jest.mock("@workspace/native-core/providers/AuthProvider", () => ({
  useAuth: () => ({ isAuthenticated: mockAuthenticated }),
}));
jest.mock("expo-clipboard", () => ({
  setStringAsync: (value: string) => mockCopy(value),
}));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({
  useTheme: () => ({
    theme: {
      spacing: { "2": 8, "3": 12 },
      colors: { foreground: "fg" },
      typography: {
        fontFamily: { mono: "mono" },
        fontSize: { base: { size: 16, lineHeight: 24 } },
      },
    },
  }),
}));
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({
  useToast: () => ({ toast: jest.fn() }),
}));
jest.mock("@workspace/native-core/hooks/use-recovery-kit", () => ({
  useRecoveryKit: () => ({
    statusQuery: {
      data: {
        exists: mockKitState.exists,
        requiresRenewal: mockKitState.requiresRenewal,
      },
    },
    createMutation: {
      data: mockKitState.data,
      error: null,
      isPending: mockKitState.isPending ?? false,
      mutate: mockMutate,
      reset: mockReset,
    },
    deleteMutation: { isPending: false, mutate: jest.fn() },
  }),
}));
jest.mock("@workspace/native-core/components/sheet/SheetSections", () => {
  const Pass = ({ children }: { children?: ReactNode }) => (
    <div>{children}</div>
  );
  return {
    SheetGroup: Pass,
    SheetSection: ({
      footer,
      children,
    }: {
      footer?: string;
      children?: ReactNode;
    }) => (
      <section>
        {children}
        <footer>{footer}</footer>
      </section>
    ),
    SheetMessage: ({ text }: { text: string }) => <p role="alert">{text}</p>,
    SheetButton: ({
      label,
      onPress,
      disabled,
    }: {
      label: string;
      onPress: () => void;
      disabled?: boolean;
    }) => (
      <button type="button" aria-label={label} disabled={disabled} onClick={onPress} />
    ),
    SheetTextField: ({
      accessibilityLabel,
      value,
      onChangeText,
    }: {
      accessibilityLabel: string;
      value: string;
      onChangeText: (value: string) => void;
    }) => (
      <input
        aria-label={accessibilityLabel}
        value={value}
        onChange={(event) => onChangeText(event.target.value)}
      />
    ),
  };
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root;
let container: HTMLDivElement;

function click(label: string) {
  act(() => {
    container
      .querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)
      ?.click();
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("creates a kit with the current password", () => {
  mockKitState = { exists: false };
  act(() => root.render(<RecoveryKitPage onClose={jest.fn()} />));
  const input = container.querySelector<HTMLInputElement>(
    '[aria-label="Current password"]',
  );
  const setValue = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set;
  act(() => {
    setValue?.call(input, "current-pw");
    input?.dispatchEvent(new Event("input", { bubbles: true }));
  });

  click("Create kit");

  expect(mockMutate).toHaveBeenCalledWith("current-pw", expect.anything());
});

it("shows the new key once, copies or shares it, and forgets it when saved", async () => {
  mockKitState = {
    exists: true,
    data: "ABCD-EFGH-JKMN-PQRS-TVWX-YZ01-2345-6789",
  };
  const onClose = jest.fn();
  act(() => root.render(<RecoveryKitPage onClose={onClose} />));

  expect(container.textContent).toContain(mockKitState.data);
  expect(container.textContent).toContain(RECOVERY_KEY_ONCE_NOTICE);
  expect(container.textContent).toContain(RECOVERY_KIT_NOTICE);
  click("Copy");
  click("Share");
  expect(mockCopy).toHaveBeenCalledWith(mockKitState.data);
  expect(mockShare).toHaveBeenCalledWith({
    message: `Solace recovery key: ${mockKitState.data}`,
  });

  click("I saved it");

  expect(mockReset).toHaveBeenCalled();
  expect(onClose).toHaveBeenCalled();
});

it("holds its drawer open from the moment a kit is asked for until its key was saved", () => {
  const onClose = jest.fn();
  const show = (state: Partial<typeof mockKitState>) => {
    mockKitState = { exists: false, ...state };
    act(() => root.render(<RecoveryKitPage cancelLabel="Not now" onClose={onClose} />));
  };
  show({});
  expect(mockSheetLock).toHaveBeenLastCalledWith(false);

  show({ isPending: true });
  expect(mockSheetLock).toHaveBeenLastCalledWith(true);
  click("Not now");
  expect(onClose).not.toHaveBeenCalled();

  show({ data: "ABCD-EFGH" });
  expect(mockSheetLock).toHaveBeenLastCalledWith(true);
});

it("asks before its own page is left with a key nobody saved, and never blocks an ended session", () => {
  const show = (state: Partial<typeof mockKitState>) => {
    mockKitState = { exists: false, ...state };
    act(() => root.render(<RecoveryKitPage onRoute onClose={jest.fn()} />));
  };
  show({});
  expect(mockPreventRemove.mock.lastCall?.[0]).toBe(false);
  expect(mockUnsavedWork.mock.lastCall?.[0]()).toBe(false);
  show({ isPending: true });
  expect(mockPreventRemove.mock.lastCall?.[0]).toBe(true);
  show({ data: "ABCD-EFGH" });
  expect(mockPreventRemove.mock.lastCall?.[0]).toBe(true);
  expect(mockUnsavedWork.mock.lastCall?.[0]()).toBe(true);

  const action = { type: "GO_BACK" };
  mockPreventRemove.mock.lastCall?.[1]({ data: { action } });
  expect(mockDispatch).not.toHaveBeenCalled();
  const buttons: AlertButton[] = jest.mocked(Alert.alert).mock.lastCall?.[2] ?? [];
  buttons.find(({ text }) => text === "Leave")?.onPress?.();
  expect(mockDispatch).toHaveBeenCalledWith(action);

  mockAuthenticated = false;
  show({ data: "ABCD-EFGH" });
  expect(mockPreventRemove.mock.lastCall?.[0]).toBe(false);
  mockAuthenticated = true;
});

it("leaves the drawer's own lock to a drawer, which has no route to hold", () => {
  mockKitState = { exists: false, data: "ABCD-EFGH" };
  act(() => root.render(<RecoveryKitPage onClose={jest.fn()} />));
  expect(mockPreventRemove).not.toHaveBeenCalled();
});

it("asks for a fresh kit after the encryption keys change", () => {
  mockKitState = { exists: false, requiresRenewal: true };
  act(() => root.render(<RecoveryKitPage onClose={() => undefined} />));
  expect(container.textContent).toContain(RECOVERY_KIT_RENEWAL_NOTICE);
});
