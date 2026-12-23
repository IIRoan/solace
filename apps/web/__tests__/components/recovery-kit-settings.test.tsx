/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";
import {
  RECOVERY_KIT_NOTICE,
  RECOVERY_KIT_RENEWAL_NOTICE,
} from "@workspace/calendar-core/product-info";
import { RecoveryKitSettings } from "@/components/command-palette/recovery-kit-settings";

const MOCK_RECOVERY_KEY = "ABCD-EFGH-JKMN-PQRS-TVWX-YZ01-2345-6789";
let mockRequiresRenewal = false;
const mockCreate = jest.fn(async (_password: string) => MOCK_RECOVERY_KEY);

jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));

jest.mock("@/hooks/use-recovery-kit", () => ({
  useRecoveryKit: () => ({
    status: {
      isPending: false,
      isError: false,
      data: { exists: false, requiresRenewal: mockRequiresRenewal },
    },
    create: mockCreate,
    remove: { isPending: false, mutateAsync: jest.fn() },
  }),
}));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  mockRequiresRenewal = false;
  mockCreate.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<RecoveryKitSettings />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

function button(label: string) {
  return Array.from(document.querySelectorAll("button")).find(
    (element) =>
      element.textContent?.includes(label) ||
      element.getAttribute("aria-label") === label,
  );
}

async function click(element: Element | undefined) {
  await act(async () => {
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

const dialog = () => document.querySelector("[role='dialog']");

function submitForm() {
  return act(async () => {
    document
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

async function submitPassword() {
  await click(button("Recovery kit"));
  const password = document.querySelector<HTMLInputElement>(
    "input[type='password']",
  );
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(password, "current-secret-pw");
    password?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await submitForm();
}

function pressEscape() {
  return act(async () => {
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });
}

function leavingAsks() {
  return !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
}

it("shows a new key once behind the current password, and keeps it only until saved", async () => {
  const storageWrites = jest.spyOn(Storage.prototype, "setItem");
  expect(container.textContent).toContain("Not set up");

  await submitPassword();

  expect(mockCreate).toHaveBeenCalledWith("current-secret-pw");
  expect(dialog()?.textContent).toContain(MOCK_RECOVERY_KEY);
  expect(dialog()?.textContent).toContain(RECOVERY_KIT_NOTICE);
  const key = dialog()?.querySelector("[aria-label='Recovery key']");
  expect(key?.innerHTML.split("<wbr>")).toEqual(MOCK_RECOVERY_KEY.split(/(?<=-)/));
  expect(key?.className).not.toContain("break-all");
  expect(button("Done")?.disabled).toBe(true);

  await click(dialog()?.querySelector("[role='checkbox']") ?? undefined);
  expect(button("Done")?.disabled).toBe(false);
  await click(button("Done"));

  expect(dialog()).toBeNull();
  expect(document.body.textContent).not.toContain(MOCK_RECOVERY_KEY);
  expect(storageWrites).not.toHaveBeenCalled();
});

it("closes on Escape only until a kit is asked for, and on leaving the page asks first", async () => {
  await click(button("Recovery kit"));
  await pressEscape();
  expect(dialog()).toBeNull();
  expect(leavingAsks()).toBe(false);

  let finish: (key: string) => void = () => undefined;
  mockCreate.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
  await submitPassword();
  await pressEscape();
  expect(button("Cancel")?.disabled).toBe(true);
  expect(leavingAsks()).toBe(true);

  await act(async () => finish(MOCK_RECOVERY_KEY));
  await pressEscape();
  expect(dialog()?.textContent).toContain(MOCK_RECOVERY_KEY);
  expect(leavingAsks()).toBe(true);

  const palette = jest.fn();
  document.addEventListener("keydown", palette);
  const pressPaletteShortcut = () =>
    dialog()?.dispatchEvent(new KeyboardEvent("keydown", { key: "j", ctrlKey: true, bubbles: true }));
  pressPaletteShortcut();
  expect(palette).not.toHaveBeenCalled();

  await click(dialog()?.querySelector("[role='checkbox']") ?? undefined);
  await click(button("Done"));
  expect(leavingAsks()).toBe(false);
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "j", ctrlKey: true }));
  expect(palette).toHaveBeenCalledTimes(1);
  document.removeEventListener("keydown", palette);
});

it("can be closed again after the password was refused", async () => {
  mockCreate.mockRejectedValueOnce(new Error("Wrong password"));
  await submitPassword();
  expect(dialog()).not.toBeNull();
  await pressEscape();
  expect(dialog()).toBeNull();
});

it("asks for the password before creating anything", async () => {
  await click(button("Recovery kit"));
  await submitForm();

  expect(mockCreate).not.toHaveBeenCalled();
  expect(dialog()?.querySelector("[role='alert']")?.textContent).toBe(
    "Enter your current password.",
  );
});

it("asks for a fresh kit after the encryption keys change", async () => {
  mockRequiresRenewal = true;
  await act(async () => root.render(<RecoveryKitSettings />));
  expect(container.textContent).toContain(RECOVERY_KIT_RENEWAL_NOTICE);
});
