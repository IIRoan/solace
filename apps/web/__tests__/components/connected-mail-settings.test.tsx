/** @jest-environment jsdom */

import React, { act } from "react";
import { expect, it, jest } from "@jest/globals";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ConnectedMailSettings } from "@/components/settings/connected-mail-settings";

let mockUser: string | null = "a";
const mockIdentities = jest.fn(async () => [{ id: "sender", email: "sender@solace.test" }]);
const mockOpen = jest.fn(async (id: string) => ({
  client: { getIdentities: mockIdentities },
  session: { id },
}));
jest.mock("@/hooks/use-unlocked-user-id", () => ({ useUnlockedUserId: () => mockUser }));
jest.mock("@/lib/mail/api-service", () => ({
  mailDemoApiService: { getAccountStatus: async () => ({ provisioned: true }) },
}));
jest.mock("@/lib/mail/mail-open-prefetch", () => ({
  getUnlockedMailClient: (id: string) => mockOpen(id),
}));
jest.mock("@/components/command-palette/palette-ui", () => ({
  PaletteView: ({ children }: React.PropsWithChildren) => children,
  PaletteEmptyState: ({ children }: React.PropsWithChildren) => children,
  PaletteButton: (props: React.ComponentProps<"button">) => <button {...props} />,
}));
jest.mock("@/components/settings/mail-writing-settings", () => ({ MailWritingSettings: () => null }));
jest.mock("@/components/mail/mail-signatures-panel", () => ({
  MailSignaturesPanel: ({ identities }: { identities: { email: string }[] }) => identities[0]?.email ?? "Editor without defaults",
}));
jest.mock("@/components/mail/vacation-reply-settings-panel", () => ({
  VacationReplySettingsPanel: ({ userId }: { userId: string }) => userId,
}));
jest.mock("@/components/mail/masked-addresses-panel", () => ({
  MaskedAddressesPanel: ({ userId, connection }: { userId: string | null; connection: object | null }) =>
    `${userId} ${connection ? "connected" : "not connected"}`,
}));

jest.mock("@/components/mail/sender-lists-panel", () => ({ SenderListsPanel: () => "Sender lists" }));
jest.mock("@/components/mail/mail-rules-panel", () => ({ MailRulesPanel: () => "Rules list" }));

it("uses the unlocked mailbox for signature defaults and drops them on lock or account switch", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const client = new QueryClient();
  const container = document.createElement("div");
  const root = createRoot(container);
  async function show(view: "mail-signatures" | "mail-auto-reply" | "mail-masked-addresses") {
    await act(async () => root.render(
      <QueryClientProvider client={client}>
        <ConnectedMailSettings view={view} goBack={jest.fn()} goForward={jest.fn()} />
      </QueryClientProvider>,
    ));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }
  try {
    await show("mail-signatures");
    expect(mockOpen).toHaveBeenCalledWith("a");
    expect(container.textContent).toBe("sender@solace.test");
    mockUser = null;
    await show("mail-signatures");
    expect(container.textContent).not.toContain("sender@solace.test");
    expect(mockOpen).toHaveBeenCalledTimes(1);
    mockUser = "b";
    await show("mail-auto-reply");
    expect(mockOpen).toHaveBeenCalledWith("b");
    expect(container.textContent).toBe("b");
    await show("mail-masked-addresses");
    expect(container.textContent).toBe("b connected");
    expect(mockIdentities).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});

it("opens the mailbox for sender lists and rules without reading identities", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mockUser = "a";
  mockIdentities.mockClear();
  const client = new QueryClient();
  const container = document.createElement("div");
  const root = createRoot(container);
  const show = async (view: "mail-senders" | "mail-rules") => {
    await act(async () => root.render(
      <QueryClientProvider client={client}>
        <ConnectedMailSettings view={view} goBack={jest.fn()} goForward={jest.fn()} />
      </QueryClientProvider>,
    ));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  };
  try {
    await show("mail-senders");
    expect(container.textContent).toBe("Sender lists");
    await show("mail-rules");
    expect(container.textContent).toBe("Rules list");
    expect(mockIdentities).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});

it("keeps the signature editor closed until a failed identity lookup succeeds", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mockUser = "a";
  mockIdentities.mockRejectedValueOnce(new Error("Mailbox offline"));
  const client = new QueryClient();
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(
      <QueryClientProvider client={client}>
        <ConnectedMailSettings view="mail-signatures" goBack={jest.fn()} goForward={jest.fn()} />
      </QueryClientProvider>,
    ));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(container.textContent).not.toContain("Editor without defaults");
    expect(container.querySelector("button")?.textContent).toBe("Retry");
    await act(async () => container.querySelector("button")?.click());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(container.textContent).toBe("sender@solace.test");
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});
