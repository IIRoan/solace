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
    custom: jest.fn((render: (id: string) => React.ReactElement, opts?: { id?: string }) => {
      renderedToast = render(opts?.id ?? "toast-1");
      return opts?.id ?? "toast-1";
    }),
    dismiss: (id: string | number) => mockDismiss(id),
    success: jest.fn(),
    error: jest.fn(),
  },
}));

jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));

import {
  confirmActionToast,
  confirmDeleteAccountToast,
} from "../../components/settings/settings-confirm-toast";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

function setInputValue(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
    input,
    value,
  );
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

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
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders a confirmation toast with Cancel focused first and invokes onConfirm", async () => {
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

    expect(container.querySelector('[role="alertdialog"]')).not.toBeNull();
    expect(document.activeElement).toBe(findButton("Cancel"));

    await act(async () => {
      findButton("Cancel")?.click();
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(mockDismiss).toHaveBeenCalledWith("confirm-test");
    expect(onConfirm).not.toHaveBeenCalled();

    await act(async () => {
      findButton("Remove")?.click();
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("validates account email inside the delete-account toast before confirming", async () => {
    const onConfirm = jest.fn<() => void>();
    confirmDeleteAccountToast({
      accountEmail: "avery@example.com",
      onConfirm,
    });

    await act(async () => {
      root.render(renderedToast);
    });

    const input = container.querySelector<HTMLInputElement>("input[type='email']")!;
    expect(input.getAttribute("autocomplete")).toBe("off");
    expect(document.activeElement).toBe(findButton("Cancel"));

    await act(async () => {
      setInputValue(input, "wrong@example.com");
      findButton("Delete my account")?.click();
    });

    expect(onConfirm).not.toHaveBeenCalled();
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "That doesn’t match. Type avery@example.com to delete your account.",
    );

    await act(async () => {
      setInputValue(input, "  AVERY@Example.com ");
    });
    expect(input.hasAttribute("aria-invalid")).toBe(false);

    await act(async () => {
      findButton("Delete my account")?.click();
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(mockDismiss).toHaveBeenCalledWith("confirm-delete-account");
  });
});
