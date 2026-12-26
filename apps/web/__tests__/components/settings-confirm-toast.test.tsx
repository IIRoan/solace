/** @jest-environment jsdom */

import React, { act, useState } from "react";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";

jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));

import {
  ConfirmActionHost,
  confirmActionToast,
} from "@/components/settings/settings-confirm-toast";
import { SettingsDialog } from "@/components/settings/settings-dialog";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let resolveConfirm: () => void;
const onConfirm = jest.fn(() => new Promise<void>((resolve) => { resolveConfirm = resolve; }));
const onCancel = jest.fn();

function Settings() {
  const [open, setOpen] = useState(true);
  const [listed, setListed] = useState(true);
  return (
    <>
      <SettingsDialog open={open} onOpenChange={setOpen} title="Settings">
        <button
          type="button"
          onClick={() =>
            confirmActionToast({
              id: "delete-calendar",
              title: "Delete “Work”?",
              description: "Its events are deleted too.",
              confirmLabel: "Delete calendar",
              onConfirm,
              onCancel,
            })
          }
        >
          Delete
        </button>
        {listed ? (
          <button
            type="button"
            onClick={() =>
              confirmActionToast({
                id: "delete-category",
                title: "Delete “Trips”?",
                confirmLabel: "Delete category",
                onConfirm: () => setListed(false),
              })
            }
          >
            Delete Trips
          </button>
        ) : null}
      </SettingsDialog>
      <ConfirmActionHost />
    </>
  );
}

function button(text: string) {
  const found = Array.from(document.querySelectorAll("button")).find((item) => item.textContent === text);
  if (!found) throw new Error(`No button ${text}`);
  return found;
}

const dialogs = () => Array.from(document.querySelectorAll('[role="dialog"]')).map((item) => item.querySelector("h2")?.textContent);

/** Radix restores focus and listens for outside presses on timers. */
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

async function press(text: string) {
  await act(async () => {
    button(text).focus();
    button(text).dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));
    button(text).click();
  });
  await settle();
}

beforeEach(async () => {
  jest.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<Settings />));
  await settle();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("takes the keyboard while it asks, and Cancel returns to the button in Settings", async () => {
  await press("Delete");
  expect(dialogs()).toEqual(["Settings", "Delete “Work”?"]);
  const confirm = button("Delete calendar");
  expect(confirm.closest('[aria-hidden="true"]')).toBeNull();
  expect(confirm.closest('[role="dialog"]')?.contains(document.activeElement)).toBe(true);
  confirm.focus();
  expect(document.activeElement).toBe(confirm);

  await press("Cancel");
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(onConfirm).not.toHaveBeenCalled();
  expect(dialogs()).toEqual(["Settings"]);
  expect(document.activeElement).toBe(button("Delete"));
});

it("stays until the action is done, and leaves Settings open", async () => {
  await press("Delete");
  await press("Delete calendar");
  expect(button("Delete calendar").disabled).toBe(true);
  act(() => { document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  await settle();
  expect(dialogs()).toEqual(["Settings", "Delete “Work”?"]);
  expect(onCancel).not.toHaveBeenCalled();

  await act(async () => resolveConfirm());
  await settle();
  expect(dialogs()).toEqual(["Settings"]);
  expect(onConfirm).toHaveBeenCalledTimes(1);
});

it("keeps the keyboard in Settings when the action removed the button that asked", async () => {
  await press("Delete Trips");
  await press("Delete category");
  expect(dialogs()).toEqual(["Settings"]);
  expect(document.activeElement?.getAttribute("role")).toBe("dialog");
});
