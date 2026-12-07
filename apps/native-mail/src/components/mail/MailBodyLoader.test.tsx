/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MAIL_BODY_LOADER_DELAY_MS, MailBodyLoader } from "./MailBodyLoader";

const mockLoop = { start: jest.fn(), stop: jest.fn() };
let mockReduceMotion = false;

jest.mock("react-native", () => ({
  Animated: {
    Value: class {
      setValue = jest.fn();
      interpolate = () => "0deg";
    },
    View: () => null,
    loop: () => mockLoop,
    timing: () => ({}),
  },
  Easing: { linear: (value: number) => value },
  StyleSheet: { create: (styles: object) => styles, absoluteFill: {} },
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  View: ({ children, accessibilityLabel }: { children?: ReactNode; accessibilityLabel?: string }) => (
    <div aria-label={accessibilityLabel}>{children}</div>
  ),
}));
jest.mock("@expo/vector-icons", () => ({ Feather: ({ name }: { name: string }) => <i data-icon={name} /> }));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({
  useTheme: () => ({ theme: jest.requireActual<typeof import("@workspace/design-tokens")>("@workspace/design-tokens").nativeMailLightTheme }),
}));
jest.mock("@workspace/native-core/components/mail/mail-ui", () => ({
  useMailSkin: () => ({ meta: {}, accent: "synthetic", textSecondary: "synthetic" }),
}));
jest.mock("@workspace/native-core/lib/use-reduce-motion", () => ({ useReduceMotion: () => mockReduceMotion }));

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  jest.useFakeTimers();
  jest.clearAllMocks();
  mockReduceMotion = false;
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  jest.useRealTimers();
});

function render(openedAt: number, encrypted = true) {
  act(() => root.render(<MailBodyLoader openedAt={openedAt} encrypted={encrypted} />));
}

it("waits a moment before showing, so mail that opens at once never flashes it", () => {
  render(Date.now());
  expect(container.textContent).toBe("");
  expect(container.querySelector('[aria-label="Decrypting on this device"]')).not.toBeNull();
  act(() => jest.advanceTimersByTime(MAIL_BODY_LOADER_DELAY_MS));
  expect(container.textContent).toBe("Decrypting on this device");
  expect(container.querySelector("[data-icon]")?.getAttribute("data-icon")).toBe("lock");
  expect(mockLoop.start).toHaveBeenCalled();
});

it("shows at once while the page draws after a decrypt that already showed it", () => {
  render(Date.now() - 1000);
  expect(container.textContent).toBe("Decrypting on this device");
});

it("never claims to decrypt a plain mail", () => {
  render(Date.now() - 1000, false);
  expect(container.textContent).toBe("Opening mail");
  expect(container.querySelector("[data-icon]")?.getAttribute("data-icon")).toBe("mail");
});

it("holds the ring still under Reduce Motion", () => {
  mockReduceMotion = true;
  render(Date.now() - 1000);
  expect(container.textContent).toBe("Decrypting on this device");
  expect(mockLoop.start).not.toHaveBeenCalled();
});
