/** @jest-environment jsdom */

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, jest } from "@jest/globals";

const mockReload = jest.fn();
jest.mock("@/hooks/use-scheduled-mail-sends", () => ({
  useScheduledMailSends: () => ({ loading: false, loadError: new Error("offline"), sends: [], reload: mockReload }),
}));
jest.mock("@/hooks/use-user-time-format", () => ({ useUserTimeFormat: () => "24h" }));
jest.mock("@/lib/mail/held-send-toast", () => ({ announceCopyInSent: jest.fn() }));
jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));

import { ScheduledSendsPanel } from "@/components/mail/scheduled-sends-panel";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("offers another try when scheduled mail failed to load", () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(<ScheduledSendsPanel goBack={jest.fn()} connection={null} userId="user-1" mailboxes={[]} />));
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  expect(container.textContent).not.toContain("No scheduled mail.");

  act(() => [...container.querySelectorAll("button")].find((button) => button.textContent === "Try again")?.click());

  expect(mockReload).toHaveBeenCalledTimes(1);
  act(() => root.unmount());
});
