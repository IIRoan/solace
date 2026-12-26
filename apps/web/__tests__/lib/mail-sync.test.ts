/** @jest-environment jsdom */

import { describe, expect, it, jest } from "@jest/globals";
import { MailServerError } from "@workspace/calendar-core";
import type { StalwartJmapClient } from "@/lib/mail/jmap-client";
import { readMailSync } from "@/lib/mail/mail-sync";
import type { JmapEmailChanges, JmapSession } from "@/lib/mail/types";

const session: JmapSession = {
  apiUrl: "https://mail.example.test/jmap/",
  accounts: { acc: {} },
  primaryAccounts: { "urn:ietf:params:jmap:mail": "acc" },
};
const since = { email: "e1", mailbox: "m1" };
const page = (change: Partial<JmapEmailChanges>): JmapEmailChanges => ({
  oldState: "", newState: "", hasMoreChanges: false, created: [], updated: [], destroyed: [], ...change,
});

function fakeClient(answer: (kind: string, state: string) => JmapEmailChanges) {
  const client = {
    getChanges: jest.fn(async (_session: JmapSession, kind: string, state: string) => answer(kind, state)),
    getState: jest.fn(async (_session: JmapSession, kind: string) => `now-${kind}`),
    getMessagesByIds: jest.fn(async (_session: JmapSession, ids: string[]) => ids.map((id) => ({ id }))),
    getMailboxes: jest.fn(async () => [{ id: "inbox", name: "Inbox" }]),
  };
  return Object.assign(client, { asClient: client as unknown as StalwartJmapClient });
}

describe("readMailSync", () => {
  it("reads every page of changes since this window's own states", async () => {
    const client = fakeClient((kind, state) => {
      if (kind === "Mailbox") return page({ newState: "m2", updated: ["inbox"], destroyed: ["old"] });
      return state === "e1"
        ? page({ newState: "e2", hasMoreChanges: true, created: ["a"], destroyed: ["gone"] })
        : page({ newState: "e3", updated: ["a", "b"] });
    });
    await expect(readMailSync(client.asClient, session, since)).resolves.toEqual({
      states: { email: "e3", mailbox: "m2" },
      changes: {
        email: { records: [{ id: "a" }, { id: "b" }], destroyed: ["gone"] },
        mailbox: { records: [{ id: "inbox", name: "Inbox" }], destroyed: ["old"] },
      },
    });
  });

  it.each([
    ["it has no state yet", null, () => page({})],
    ["the server can't tell from that state", since, () => { throw new MailServerError("Too old", "cannotCalculateChanges"); }],
    ["there are too many pages", since, (_kind: string, state: string) => page({ newState: `${state}+`, hasMoreChanges: true })],
    ["there are too many messages", since, (kind: string) => page({ newState: "x", created: kind === "Email" ? Array.from({ length: 501 }, (_, id) => String(id)) : [] })],
  ])("starts over from the current states when %s", async (_why, from, answer) => {
    const client = fakeClient(answer);
    await expect(readMailSync(client.asClient, session, from)).resolves.toEqual({
      states: { email: "now-Email", mailbox: "now-Mailbox" },
      changes: null,
    });
    expect(client.getMessagesByIds).not.toHaveBeenCalled();
  });

  it("fails without starting over when the changes could not be read", async () => {
    const client = fakeClient(() => { throw new MailServerError("Busy", "serverUnavailable"); });
    await expect(readMailSync(client.asClient, session, since)).rejects.toThrow("Busy");
    expect(client.getState).not.toHaveBeenCalled();
  });

  it("fails when the folder list comes back empty instead of counting it as read", async () => {
    const client = fakeClient((kind) => page({ newState: "x", updated: kind === "Mailbox" ? ["inbox"] : [] }));
    client.getMailboxes.mockResolvedValueOnce([]);
    await expect(readMailSync(client.asClient, session, since)).rejects.toThrow("The folder list could not be read.");
  });
});
