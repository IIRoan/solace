/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";
import { DELETE_ACCOUNT_NOTICE } from "@workspace/calendar-core/product-info";
import { Dialog, DialogContent, DialogTitle } from "@workspace/ui/components/ui/dialog";
import { DeleteAccountDialog } from "@/components/settings/delete-account-dialog";

jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const onConfirm = jest.fn<(password: string) => Promise<void>>();
let container: HTMLDivElement;
let root: Root;

const input = () => document.querySelector<HTMLInputElement>('input[type="password"]')!;
const prompt = () => document.querySelector('input[type="password"]')?.closest('[role="dialog"]') ?? null;
const button = (text: string) =>
  Array.from(document.querySelectorAll("button"))
    .filter((element) => element.textContent?.trim() === text)
    .at(-1)!;
const click = (element: HTMLElement) => act(async () => element.click());

async function type(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

// Settings is itself a modal dialog, so the prompt has to work inside its focus trap.
beforeEach(async () => {
  onConfirm.mockReset().mockResolvedValue(undefined);
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await act(async () => {
    root.render(
      <Dialog open>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>Settings</DialogTitle>
          <DeleteAccountDialog onConfirm={onConfirm}>
            <button type="button">Open</button>
          </DeleteAccountDialog>
        </DialogContent>
      </Dialog>,
    );
  });
  await click(button("Open"));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("keeps the keyboard in a password field that says what is deleted", () => {
  expect(prompt()?.textContent).toContain(DELETE_ACCOUNT_NOTICE);
  expect(input().getAttribute("autocomplete")).toBe("current-password");
  expect(prompt()?.querySelector("label")?.textContent).toBe("Current password");
  expect(document.activeElement).toBe(input());
});

it("asks for the password before it deletes anything", async () => {
  await click(button("Delete account"));
  expect(onConfirm).not.toHaveBeenCalled();
  expect(input().getAttribute("aria-invalid")).toBe("true");
  expect(prompt()?.querySelector('[role="alert"]')?.textContent).toBe("Enter your password.");
});

it("stays open with the reason beside the field, then closes once the account is deleted", async () => {
  let fail: (reason: Error) => void = () => undefined;
  onConfirm.mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = reject)));
  await type("wrong password");
  await click(button("Delete account"));
  expect(onConfirm).toHaveBeenCalledWith("wrong password");
  expect(input().readOnly).toBe(true);
  expect(button("Delete account").disabled).toBe(true);
  // Enter in the field submits the form without its button.
  await act(async () => {
    input().form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(onConfirm).toHaveBeenCalledTimes(1);

  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(prompt()).not.toBeNull();

  await act(async () => fail(new Error("Incorrect password")));
  expect(prompt()?.querySelector('[role="alert"]')?.textContent).toBe("Incorrect password");
  expect(input().readOnly).toBe(false);
  expect(document.activeElement).toBe(input());

  await type("right password");
  expect(input().hasAttribute("aria-invalid")).toBe(false);
  await click(button("Delete account"));
  expect(onConfirm).toHaveBeenLastCalledWith("right password");
  expect(prompt()).toBeNull();
});

it("forgets a typed password when it is cancelled", async () => {
  await type("right password");
  await click(button("Cancel"));
  expect(prompt()).toBeNull();
  await click(button("Open"));
  expect(input().value).toBe("");
  expect(onConfirm).not.toHaveBeenCalled();
});
