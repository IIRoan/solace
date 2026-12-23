/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RECOVERY_KIT_FIRST_RUN_NOTICE } from "@workspace/calendar-core/product-info";
import { FirstRunPrompts } from "./FirstRunPrompts";

let mockReady: boolean;
let mockNewAccount: boolean;
let mockPermission: string;
const mockFinishNewAccount = jest.fn();
const mockRefreshRegistration = jest.fn(async () => true);

jest.mock("react-native", () => ({
  StyleSheet: { create: (styles: object) => styles },
}));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({
  useTheme: () => ({ theme: { spacing: {} } }),
}));
jest.mock("@workspace/native-core/providers/AuthProvider", () => ({
  useAuth: () => ({
    isNewAccount: mockNewAccount,
    finishNewAccount: mockFinishNewAccount,
  }),
}));
jest.mock("@workspace/native-core/providers/NavigationGuard", () => ({
  useWorkspaceReady: () => mockReady,
}));
jest.mock("@workspace/native-core/providers/PushProvider", () => ({
  usePushNotifications: () => ({
    permissionStatus: mockPermission,
    refreshRegistration: mockRefreshRegistration,
  }),
}));
jest.mock("@workspace/native-core/components/BottomSheet", () => {
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  const Pass = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  // As in the app, the close is reported once the open sheet has gone.
  const OpenSheet = ({
    children,
    onDismiss,
    onCloseComplete,
  }: {
    children: ReactNode;
    onDismiss: () => void;
    onCloseComplete: () => void;
  }) => {
    useEffect(() => onCloseComplete, [onCloseComplete]);
    return (
      <dialog open>
        {children}
        <button aria-label="Swipe away" onClick={onDismiss} />
      </dialog>
    );
  };
  return {
    BottomSheet: ({
      visible,
      ...props
    }: {
      visible: boolean;
      children: ReactNode;
      onDismiss: () => void;
      onCloseComplete: () => void;
    }) => (visible ? <OpenSheet {...props} /> : null),
    BottomSheetFooter: Pass,
    BottomSheetHeader: Pass,
    BottomSheetScrollView: Pass,
    BottomSheetTitle: ({ children }: { children?: ReactNode }) => <h2>{children}</h2>,
  };
});
jest.mock("@workspace/native-core/components/sheet/SheetSections", () => ({
  SheetMessage: ({ text }: { text: string }) => <p>{text}</p>,
  SheetButton: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button aria-label={label} onClick={onPress} />
  ),
}));
jest.mock("@workspace/native-core/components/settings/sections/RecoveryKitPage", () => ({
  RecoveryKitPage: ({ onClose, onCreated, cancelLabel }: { onClose: () => void; onCreated: () => void; cancelLabel: string }) => (
    <>
      <button aria-label="Create kit" onClick={onCreated} />
      <button aria-label={cancelLabel} onClick={onClose} />
    </>
  ),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root;
let container: HTMLDivElement;

const render = () =>
  act(() =>
    root.render(
      <FirstRunPrompts notifications={{ title: "Event reminders", body: "Why" }} />,
    ),
  );
const title = () => container.querySelector("h2")?.textContent ?? null;
const click = (label: string) =>
  act(() => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)?.click());

beforeEach(() => {
  jest.clearAllMocks();
  mockReady = true;
  mockNewAccount = false;
  mockPermission = "undetermined";
  mockFinishNewAccount.mockImplementation(() => {
    mockNewAccount = false;
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("waits for the workspace before asking anything", () => {
  mockReady = false;
  mockNewAccount = true;
  render();
  expect(title()).toBeNull();
});

it("offers the recovery kit after sign-up and explains notifications only after it closed", () => {
  mockNewAccount = true;
  render();
  expect(title()).toBe("Save a recovery kit");

  click("Not now");
  render();
  expect(mockFinishNewAccount).toHaveBeenCalledTimes(1);
  expect(mockRefreshRegistration).not.toHaveBeenCalled();
  expect(title()).toBe("Event reminders");
});

it("says a kit can be made later only until its key is on screen", () => {
  mockNewAccount = true;
  render();
  expect(container.textContent).toContain(RECOVERY_KIT_FIRST_RUN_NOTICE);
  click("Create kit");
  expect(container.textContent).not.toContain(RECOVERY_KIT_FIRST_RUN_NOTICE);
});

it.each(["Continue", "Swipe away"])("asks iOS for permission after %s", (control) => {
  render();
  click(control);
  expect(title()).toBeNull();
  expect(mockRefreshRegistration).toHaveBeenCalledTimes(1);
});

it.each(["unknown", "granted", "denied"])("explains nothing when the permission is %s", (status) => {
  mockPermission = status;
  render();
  expect(title()).toBeNull();
});
