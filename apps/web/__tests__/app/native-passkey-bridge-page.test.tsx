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
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { NativePasskeyBridgeActionResult } from "@/lib/native-passkey-bridge-action";

jest.mock("@workspace/logger", () => ({
  createLogger: () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
}));

jest.mock("lucide-react", () => {
  const Icon = () => null;

  return {
    Key: Icon,
  };
});

jest.mock("@workspace/ui/components/layout", () => ({
  LogoMark: ({ label }: { label?: string }) => <div aria-label={label}>Solace</div>,
  ThemeToggle: () => <button type="button">Theme</button>,
}));

jest.mock("@workspace/ui/components/ui/button", () => ({
  Button: ({
    children,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...props}>{children}</button>
  ),
}));

jest.mock("@/lib/native-passkey-bridge-action", () => ({
  fetchBridgeAccount: jest.fn(),
  runNativePasskeyBridgeAction: jest.fn(
    async (): Promise<NativePasskeyBridgeActionResult> => ({
      status: "error",
      message: "not mocked",
    }),
  ),
}));

import {
  fetchBridgeAccount,
  runNativePasskeyBridgeAction,
} from "@/lib/native-passkey-bridge-action";
import NativePasskeyBridgePage from "@/app/(app)/passkey/native/page";

const mockRunNativePasskeyBridgeAction = jest.mocked(
  runNativePasskeyBridgeAction,
);
const mockFetchBridgeAccount = jest.mocked(fetchBridgeAccount);

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let bridgeTokenCounter = 0;

async function renderPage() {
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <NativePasskeyBridgePage />
      </QueryClientProvider>,
    );
    await Promise.resolve();
  });
}

function setBridgeSearch(search: string) {
  window.history.replaceState({}, "", `/passkey/native${search}`);
}

describe("NativePasskeyBridgePage", () => {
  beforeEach(() => {
    bridgeTokenCounter += 1;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    mockRunNativePasskeyBridgeAction.mockReset();
    mockRunNativePasskeyBridgeAction.mockImplementation(
      async () =>
        new Promise(() => {
          // Leave the native sign-in prompt open until a test resolves it.
        }),
    );
    setBridgeSearch(
      `?mode=sign-in&callbackURL=solace%3A%2F%2Fcalendar&bridgeToken=token-${bridgeTokenCounter}`,
    );
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    jest.clearAllMocks();
  });

  it("renders the Solace auth layout instead of a generic card", async () => {
    await renderPage();

    expect(container.textContent).toContain("Solace");
    expect(container.textContent).toContain("Confirm it's you");
    expect(container.textContent).toContain(
      "Finish signing in with your passkey.",
    );
    expect(container.textContent).toContain("Waiting for your passkey…");
    expect(container.textContent).not.toContain("Try again");
    expect(container.textContent).toContain("Cancel and return to the app");
  });

  it("starts passkey verification automatically after password sign-in", async () => {
    mockRunNativePasskeyBridgeAction.mockImplementation(
      async () =>
        new Promise(() => {
          // Keep the prompt open for this assertion.
        }),
    );

    await renderPage();

    expect(mockRunNativePasskeyBridgeAction).toHaveBeenCalled();
    expect(container.textContent).toContain("Waiting for your passkey…");
  });

  it("shows a clean cancelled notice when the browser passkey prompt is dismissed", async () => {
    mockRunNativePasskeyBridgeAction.mockResolvedValue({
      status: "cancelled",
      message: "Passkey authentication was cancelled.",
    });

    await renderPage();

    expect(container.textContent).toContain(
      "Passkey authentication was cancelled.",
    );
    expect(container.textContent).toContain("Try again");
    expect(container.querySelector("[role='alert']")).toBeNull();
  });

  describe("adding a passkey", () => {
    async function renderAccount() {
      await renderPage();
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    }
    const addButton = () => {
      const found = Array.from(container.querySelectorAll("button")).find(
        (button) => button.textContent === "Add passkey",
      );
      if (!found) throw new Error("Missing Add passkey");
      return found;
    };

    beforeEach(() => {
      setBridgeSearch(
        `?mode=register&callbackURL=solace%3A%2F%2Fsettings&bridgeToken=token-${bridgeTokenCounter}&passkeyName=Phone`,
      );
    });

    it("names the account and waits for a click", async () => {
      mockFetchBridgeAccount.mockResolvedValue({ id: "user-1", email: "avery@solace.test" });
      await renderAccount();

      expect(container.textContent).toContain("avery@solace.test");
      expect(mockRunNativePasskeyBridgeAction).not.toHaveBeenCalled();
      await act(async () => addButton().click());
      expect(mockRunNativePasskeyBridgeAction).toHaveBeenCalledTimes(1);
    });

    it("cannot start while the account is unknown", async () => {
      mockFetchBridgeAccount.mockRejectedValue(new Error("Invalid token"));
      await renderAccount();

      expect(container.querySelector("[role='alert']")?.textContent).toContain("Invalid token");
      expect(addButton().disabled).toBe(true);
    });
  });
});
