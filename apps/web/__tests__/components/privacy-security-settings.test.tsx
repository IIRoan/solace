/** @jest-environment jsdom */

import React, { act } from "react";
import { expect, it, jest } from "@jest/globals";
import { createRoot } from "react-dom/client";
import { PrivacySecuritySettings } from "@/components/settings/privacy-security-settings";

jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));
jest.mock("@/hooks/use-passkeys", () => ({ usePasskeys: () => ({ data: [], isLoading: false }) }));
const mockSignOutElsewhere = jest.fn();
jest.mock("@/hooks/use-sign-out-elsewhere", () => ({
  useSignOutElsewhere: () => ({ mutate: mockSignOutElsewhere, isPending: false }),
}));
jest.mock("@/hooks/use-private-search-index-controls", () => ({
  usePrivateSearchIndexControls: () => ({ enabled: false, enable: jest.fn(), disable: jest.fn() }),
}));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

it("hands the typed password to the account deletion it was given", async () => {
  const handleDeleteAccount = jest.fn<(password: string) => Promise<void>>(async () => undefined);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const lastButton = () =>
    Array.from(document.querySelectorAll("button"))
      .filter((element) => element.textContent?.trim() === "Delete account")
      .at(-1);
  try {
    await act(async () =>
      root.render(
        <PrivacySecuritySettings
          goBack={jest.fn()}
          onOpenPasskeys={jest.fn()}
          handleDeleteAccount={handleDeleteAccount}
        />,
      ),
    );
    await act(async () => lastButton()?.click());
    const input = document.querySelector<HTMLInputElement>('input[type="password"]');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "typed password");
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => lastButton()?.click());
    expect(handleDeleteAccount).toHaveBeenCalledWith("typed password");
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it("ends the other sessions only after the dialog is confirmed", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const press = (text: string) =>
    act(async () =>
      Array.from(document.querySelectorAll("button"))
        .filter((element) => element.textContent?.trim() === text)
        .at(-1)
        ?.click(),
    );
  try {
    await act(async () =>
      root.render(<PrivacySecuritySettings goBack={jest.fn()} onOpenPasskeys={jest.fn()} />),
    );
    await press("Sign out");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Sign out everywhere else?",
    );
    await press("Cancel");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(mockSignOutElsewhere).not.toHaveBeenCalled();
    await press("Sign out");
    await press("Sign out");
    expect(mockSignOutElsewhere).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});
