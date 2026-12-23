/** @jest-environment jsdom */

import React, { act } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";

const mockDismiss = jest.fn();
let renderedToast: React.ReactElement | null = null;

jest.mock("@workspace/ui/lib/toast", () => ({
  toast: {
    custom: (
      render: (id: string) => React.ReactElement,
      opts?: Record<string, unknown>,
    ) => {
      renderedToast = render((opts?.id as string) ?? "toast-1");
      return (opts?.id as string) ?? "toast-1";
    },
    dismiss: (id: string | number) => mockDismiss(id),
    success: jest.fn(),
    error: jest.fn(),
  },
}));

const mockSlideFadeIn = jest.fn((..._args: unknown[]) => ({ cancel: jest.fn() }));
let finishExit: (() => void) | null = null;
const mockSlideFadeOut = jest.fn((..._args: unknown[]) => ({
  addEventListener: (event: string, listener: () => void) => {
    if (event === "finish") finishExit = listener;
  },
}));

jest.mock("@workspace/ui/lib/motion", () => ({
  MOTION_EASING: { reveal: "ease-out", exit: "ease-out" },
  slideFadeIn: (...args: unknown[]) => mockSlideFadeIn(...args),
  slideFadeOut: (...args: unknown[]) => mockSlideFadeOut(...args),
}));

jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));

import { confirmActionToast } from "@/components/settings/settings-confirm-toast";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

function findButton(text: string) {
  return Array.from(container.querySelectorAll("button")).find(
    (element) =>
      element.textContent?.trim() === text ||
      element.getAttribute("aria-label") === text,
  );
}

describe("settings-confirm-toast", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    renderedToast = null;
    finishExit = null;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("defers entrance and waits for exit animation before dismissing a confirmation toast", async () => {
    const onConfirm = jest.fn<() => void>();
    const onCancel = jest.fn<() => void>();
    confirmActionToast({
      id: "confirm-test",
      title: "Remove item?",
      description: "This cannot be undone.",
      confirmLabel: "Remove",
      onConfirm,
      onCancel,
    });

    await act(async () => {
      root.render(renderedToast);
    });

    expect(mockSlideFadeIn).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[role="alertdialog"]')).not.toBeNull();
    expect(document.activeElement).toBe(findButton("Cancel"));

    await act(async () => {
      findButton("Cancel")?.click();
    });
    expect(mockSlideFadeOut).toHaveBeenCalledTimes(1);
    expect(mockDismiss).not.toHaveBeenCalled();

    await act(async () => {
      finishExit?.();
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(mockDismiss).toHaveBeenCalledWith("confirm-test");
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
