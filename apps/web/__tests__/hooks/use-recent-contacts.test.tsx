/** @jest-environment jsdom */

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, jest } from "@jest/globals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  RECENT_CONTACTS_QUERY_KEY,
  addManualContact,
} from "@workspace/calendar-core";
import { useRecentContacts } from "@/hooks/use-recent-contacts";
import {
  loadRecentContacts,
  saveRecentContacts,
} from "@/lib/e2ee-recent-contacts";

jest.mock("@/lib/auth-client", () => ({
  useSession: () => ({ data: { user: {} } }),
}));
let mockUnlock = {};
jest.mock("@/lib/e2ee-session", () => ({
  getActiveE2eeSession: () => mockUnlock,
}));
jest.mock("@/lib/e2ee-recent-contacts", () => ({
  loadRecentContacts: jest.fn(),
  saveRecentContacts: jest.fn(),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it.each(["edit", "remove", "add", "switch account"])(
  "preserves another device's changes on %s",
  async (action) => {
    jest.clearAllMocks();
    const client = new QueryClient();
    const email = "alice@example.com";
    const cached = addManualContact(null, { email });
    const latest = addManualContact(cached, { email: "bob@example.com" });
    client.setQueryData(RECENT_CONTACTS_QUERY_KEY, cached);
    jest.mocked(loadRecentContacts).mockResolvedValue(latest);
    jest.mocked(saveRecentContacts).mockResolvedValue(true);
    const root = createRoot(document.createElement("div"));
    let contacts: ReturnType<typeof useRecentContacts>;
    function Probe() {
      const result = useRecentContacts();
      React.useEffect(() => {
        contacts = result;
      }, [result]);
      return null;
    }
    try {
      await act(async () => {
        root.render(
          <QueryClientProvider client={client}>
            <Probe />
          </QueryClientProvider>,
        );
      });
      await act(async () => {
        if (action === "switch account") {
          const pending = contacts.removeContact(email);
          mockUnlock = {};
          await pending;
        }
        if (action === "edit")
          await contacts.updateContact(email, { displayName: "Alice" });
        if (action === "remove") await contacts.removeContact(email);
        if (action === "add")
          await contacts.addContact({ email: "carol@example.com" });
      });
      if (action === "switch account") {
        expect(saveRecentContacts).not.toHaveBeenCalled();
        expect(client.getQueryData(RECENT_CONTACTS_QUERY_KEY)).toEqual(cached);
        return;
      }
      expect(saveRecentContacts).toHaveBeenCalledWith({
        version: 1,
        contacts: expect.arrayContaining([
          expect.objectContaining({ email: "bob@example.com" }),
        ]),
      });
      const entries =
        jest.mocked(saveRecentContacts).mock.calls[0]?.[0].contacts;
      if (action === "edit")
        expect(entries).toContainEqual(
          expect.objectContaining({ email, displayName: "Alice" }),
        );
      if (action === "remove")
        expect(entries).not.toContainEqual(expect.objectContaining({ email }));
      if (action === "add")
        expect(entries).toContainEqual(
          expect.objectContaining({ email: "carol@example.com" }),
        );
    } finally {
      act(() => root.unmount());
      client.clear();
    }
  },
);
