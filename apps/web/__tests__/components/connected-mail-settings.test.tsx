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
  PaletteView: () => null,
}));
jest.mock("@/components/settings/mail-writing-settings", () => ({ MailWritingSettings: () => null }));
jest.mock("@/components/mail/mail-signatures-panel", () => ({
  MailSignaturesPanel: ({ identities }: { identities: { email: string }[] }) => identities[0]?.email ?? null,
}));
jest.mock("@/components/mail/vacation-reply-settings-panel", () => ({
  VacationReplySettingsPanel: ({ userId }: { userId: string }) => userId,
}));

it("uses the unlocked mailbox for signature defaults and drops them on lock or account switch", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const client = new QueryClient();
  const container = document.createElement("div");
  const root = createRoot(container);
  async function show(view: "mail-signatures" | "mail-auto-reply") {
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
    expect(container.textContent).toBe("");
    expect(mockOpen).toHaveBeenCalledTimes(1);
    mockUser = "b";
    await show("mail-auto-reply");
    expect(mockOpen).toHaveBeenCalledWith("b");
    expect(container.textContent).toBe("b");
    expect(mockIdentities).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});
