/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query";
import { createRoot, type Root } from "react-dom/client";
import type { MailConnection } from "@/hooks/use-mail-vacation-response";

const mockCount = { total: 3, older: 0, unknown: 0 };
const mockCheck =
  jest.fn<
    (input: { signal: AbortSignal; onProgress: (read: number) => void }) => Promise<unknown>
  >();
const mockError = jest.fn();
jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));
jest.mock("@workspace/calendar-client", () => ({
  checkOlderKeyUse: (input: Parameters<typeof mockCheck>[0]) => mockCheck(input),
}));
jest.mock("@/lib/calendar-api-service", () => ({ calendarApiService: {} }));
jest.mock("@/lib/mail/api-service", () => ({ mailDemoApiService: {} }));
jest.mock("@/lib/mail/worker-client", () => ({
  mailCryptoWorkerClient: { readKeyUse: jest.fn() },
}));
jest.mock("@workspace/ui/lib/toast", () => ({ toast: { error: (text: string) => mockError(text) } }));

import { OlderKeysRow } from "@/components/mail/older-keys-row";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;
const status = () => container.querySelector("[role='status']");
// Query results reach the page a few tasks later.
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));
const press = () =>
  act(async () => {
    container.querySelector("button")?.click();
    await settled();
  });

beforeEach(async () => {
  mockCheck.mockReset();
  mockError.mockReset();
  container = document.createElement("div");
  root = createRoot(container);
  // The row only hands the connection on, and the mocked check never reads it.
  const connection = {} as MailConnection;
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <OlderKeysRow connection={connection} />
      </QueryClientProvider>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
});

it("shows progress, then only totals, and says what an earlier key is still needed for", async () => {
  expect(container.textContent).toContain("Older encryption keys");
  expect(mockCheck).not.toHaveBeenCalled();
  let finish: (value: unknown) => void = () => undefined;
  mockCheck.mockImplementationOnce(({ onProgress }) => {
    onProgress(32);
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  await press();
  expect(status()?.textContent).toBe("Checking… 32 messages so far.");
  expect(status()?.getAttribute("aria-busy")).toBe("true");
  await act(async () => {
    finish({ messages: { ...mockCount, older: 2, complete: true }, folders: mockCount, saved: mockCount });
    await settled();
  });
  expect(status()?.textContent).toBe(
    "Still need an earlier key: 2 messages. Checked 3 messages, 3 folder names, 3 other items.",
  );
});

it("fails at once without a connection instead of waiting for one", async () => {
  mockCheck.mockRejectedValueOnce(new Error("offline"));
  onlineManager.setOnline(false);
  try {
    await press();
  } finally {
    onlineManager.setOnline(true);
  }
  expect(mockCheck).toHaveBeenCalledTimes(1);
  expect(mockError).toHaveBeenCalledWith("The check could not finish. Try again.");
  expect(status()?.getAttribute("aria-busy")).toBe("false");
});

it("reports a failed check, and stops one when the page closes without reporting it", async () => {
  mockCheck.mockRejectedValueOnce(new Error("offline"));
  await press();
  expect(mockError).toHaveBeenCalledWith("The check could not finish. Try again.");
  mockError.mockClear();

  let signal: AbortSignal | undefined;
  mockCheck.mockImplementationOnce(
    (input) =>
      new Promise((_resolve, reject) => {
        signal = input.signal;
        input.signal.addEventListener("abort", () => reject(new Error("aborted")));
      }),
  );
  await press();
  await act(async () => {
    root.unmount();
    await settled();
  });
  expect(signal?.aborted).toBe(true);
  expect(mockError).not.toHaveBeenCalled();
  root = createRoot(container);
});
