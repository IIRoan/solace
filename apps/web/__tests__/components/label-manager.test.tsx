/** @jest-environment jsdom */

import React, { act, useState } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

const mockConfirmActionToast = jest.fn();

jest.mock("@/components/settings/settings-confirm-toast", () => ({
  confirmActionToast: (...args: unknown[]) => mockConfirmActionToast(...args),
}));

jest.mock("lucide-react", () =>
  new Proxy({}, { get: () => () => null }),
);

import {
  LabelManager,
  type LabelManagerView,
} from "@/components/mail/label-manager";
import type { LabelDef } from "@/lib/mail/types";

const labels = [{ id: "l1", name: "Work", color: "#3b82f6" }] as LabelDef[];

let container: HTMLDivElement;
let root: Root;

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

function Harness(props: {
  onCreateLabel: (name: string, color: string) => Promise<LabelDef | null>;
  onUpdateLabel: (id: string, updates: { name: string; color: string }) => Promise<void>;
  onDeleteLabel: (id: string) => Promise<void>;
}) {
  const [stack, setStack] = useState<LabelManagerView[]>(["labels"]);
  return (
    <LabelManager
      labels={labels}
      currentView={stack[stack.length - 1] ?? "labels"}
      onBack={() => setStack((s) => s.slice(0, -1))}
      onNavigateTo={(view) => setStack((s) => [...s, view])}
      {...props}
    />
  );
}

function button(text: string) {
  return Array.from(container.querySelectorAll("button")).find((b) =>
    b.textContent?.includes(text),
  ) as HTMLButtonElement;
}

function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("LabelManager", () => {
  it("creates a label with the chosen name and color, then returns to the list", async () => {
    const onCreateLabel = jest.fn<Parameters<typeof Harness>[0]["onCreateLabel"]>(async () => null);
    act(() => {
      root.render(
        <Harness
          onCreateLabel={onCreateLabel}
          onUpdateLabel={jest.fn(async () => undefined)}
          onDeleteLabel={jest.fn(async () => undefined)}
        />,
      );
    });

    act(() => button("New label").click());
    act(() => typeInto(container.querySelector("#label-name")!, "  Travel  "));
    act(() => (container.querySelector('[aria-label="Red"]') as HTMLButtonElement).click());
    await act(async () => button("Create").click());

    expect(onCreateLabel).toHaveBeenCalledWith("Travel", "#ef4444");
    expect(container.textContent).toContain("Work");
  });

  it("asks in the toaster before deleting a label", async () => {
    const onDeleteLabel = jest.fn<Parameters<typeof Harness>[0]["onDeleteLabel"]>(async () => undefined);
    act(() => {
      root.render(
        <Harness
          onCreateLabel={jest.fn(async () => null)}
          onUpdateLabel={jest.fn(async () => undefined)}
          onDeleteLabel={onDeleteLabel}
        />,
      );
    });

    act(() => button("Work").click());
    act(() => button("Delete label").click());
    expect(onDeleteLabel).not.toHaveBeenCalled();
    expect(mockConfirmActionToast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Delete “Work”?",
        confirmLabel: "Delete label",
        cancelLabel: "Keep label",
        destructive: true,
      }),
    );

    const options = mockConfirmActionToast.mock.calls[0]?.[0] as {
      onConfirm: () => void;
    };
    await act(async () => options.onConfirm());
    expect(onDeleteLabel).toHaveBeenCalledWith("l1");
  });

  it("explains an empty name on save instead of disabling the button", async () => {
    const onUpdateLabel = jest.fn(async () => undefined);
    act(() => {
      root.render(
        <Harness
          onCreateLabel={jest.fn(async () => null)}
          onUpdateLabel={onUpdateLabel}
          onDeleteLabel={jest.fn(async () => undefined)}
        />,
      );
    });

    act(() => button("Work").click());
    const input = container.querySelector<HTMLInputElement>("#label-name")!;
    act(() => typeInto(input, "  "));
    await act(async () => button("Save").click());

    expect(onUpdateLabel).not.toHaveBeenCalled();
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(container.querySelector("#label-name-error")?.textContent).toBe(
      "Enter a label name.",
    );
  });

  it("shows an error in the form when saving fails", async () => {
    act(() => {
      root.render(
        <Harness
          onCreateLabel={jest.fn(async () => {
            throw new Error("boom");
          })}
          onUpdateLabel={jest.fn(async () => undefined)}
          onDeleteLabel={jest.fn(async () => undefined)}
        />,
      );
    });

    act(() => button("New label").click());
    act(() => typeInto(container.querySelector("#label-name")!, "Travel"));
    await act(async () => button("Create").click());

    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Label not saved. Check your connection and try again.",
    );
    expect(container.querySelector("#label-name")).not.toBeNull();
  });
});
