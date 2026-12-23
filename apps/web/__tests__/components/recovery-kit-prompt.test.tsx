/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";
import { RecoveryKitPrompt } from "@/components/recovery-kit-prompt";
import { isNewAccount, setNewAccount } from "@/lib/new-account";

let mockUnlocked: string | null;
let mockPathname: string;
const mockSessionListeners = new Set<() => void>();
const mockCreate = jest.fn(async (_password: string) => "ABCD-EFGH-JKMN");

jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));
jest.mock("next/navigation", () => ({ usePathname: () => mockPathname }));
jest.mock("next/dynamic", () => ({
  __esModule: true,
  default: () =>
    jest.requireActual<typeof import("@/components/recovery-kit-prompt-dialog")>(
      "@/components/recovery-kit-prompt-dialog",
    ).RecoveryKitPromptDialog,
}));
jest.mock("@/lib/e2ee-session", () => ({
  getActiveE2eeSession: () => (mockUnlocked ? { userId: mockUnlocked } : null),
  subscribeActiveE2eeSession: (listener: () => void) => {
    mockSessionListeners.add(listener);
    return () => mockSessionListeners.delete(listener);
  },
}));
jest.mock("@/hooks/use-recovery-kit", () => ({
  useRecoveryKit: () => ({
    status: { isPending: false, isError: false, data: { exists: false } },
    create: mockCreate,
    remove: { isPending: false, mutateAsync: jest.fn() },
  }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root;
let container: HTMLDivElement;

const dialog = () => document.querySelector('[role="dialog"]');
const button = (label: string) =>
  Array.from(document.querySelectorAll("button")).find((element) => element.textContent?.includes(label));
const unlock = (userId = "user-new") =>
  act(async () => {
    mockUnlocked = userId;
    for (const listener of mockSessionListeners) listener();
  });

beforeEach(async () => {
  sessionStorage.clear();
  mockUnlocked = null;
  mockPathname = "/calendar";
  mockCreate.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

it("stays away from an account that was not just created", async () => {
  await act(async () => root.render(<RecoveryKitPrompt />));
  await unlock();
  expect(dialog()).toBeNull();
});

it("stays away from an older account signed in to in the same tab", async () => {
  setNewAccount("user-new");
  await act(async () => root.render(<RecoveryKitPrompt />));
  await unlock("user-old");
  expect(dialog()).toBeNull();
});

it("waits until the login page, which opens the keys, has been left", async () => {
  setNewAccount("user-new");
  mockPathname = "/login";
  await act(async () => root.render(<RecoveryKitPrompt />));
  await unlock();
  expect(dialog()).toBeNull();
  mockPathname = "/calendar";
  await act(async () => root.render(<RecoveryKitPrompt key="after" />));
  expect(dialog()).not.toBeNull();
});

it("waits for the new account's keys, then goes away for good on Not now", async () => {
  setNewAccount("user-new");
  await act(async () => root.render(<RecoveryKitPrompt />));
  expect(dialog()).toBeNull();
  await unlock();
  expect(dialog()?.textContent).toContain("Save a recovery kit");
  expect(dialog()?.textContent).toContain("later in Settings, under Privacy and security.");
  expect(dialog()?.querySelector("[data-slot='dialog-body']")).not.toBeNull();
  expect(document.activeElement).toBe(document.querySelector("input[type='password']"));

  await act(async () => button("Not now")?.click());
  expect(dialog()).toBeNull();
  expect(isNewAccount("user-new")).toBe(false);
});

it("cannot be put off while the kit is being made", async () => {
  let finish: (key: string) => void = () => undefined;
  mockCreate.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
  await enterPassword();
  expect(button("Not now")?.disabled).toBe(true);
  await act(async () => finish("ABCD-EFGH-JKMN"));
  expect(dialog()?.textContent).toContain("ABCD-EFGH-JKMN");
});

async function enterPassword() {
  setNewAccount("user-new");
  await act(async () => root.render(<RecoveryKitPrompt />));
  await unlock();
  const password = document.querySelector<HTMLInputElement>("input[type='password']");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(password, "example-pw");
    password?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    document.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

it("keeps the key on screen until it was saved, whatever Escape does", async () => {
  await enterPassword();
  expect(mockCreate).toHaveBeenCalledWith("example-pw");
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(dialog()?.textContent).toContain("ABCD-EFGH-JKMN");
  expect(document.activeElement?.textContent).toBe("Your recovery key");
  expect(dialog()?.textContent).toContain("only time the key is shown");
  expect(button("Done")?.disabled).toBe(true);

  await act(async () => document.querySelector<HTMLElement>("[role='checkbox']")?.click());
  await act(async () => button("Done")?.click());
  expect(dialog()).toBeNull();
  expect(sessionStorage.length).toBe(0);
});
