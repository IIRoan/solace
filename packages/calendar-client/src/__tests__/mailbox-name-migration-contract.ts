import { describe, expect, it, jest } from "@jest/globals";
import type {
  JmapMailbox,
  JmapSession,
  MailboxNameCipher,
  MailboxNameInventory,
} from "@workspace/calendar-core";
import type { JmapMailClient } from "../jmap-mail-client";

type Options = {
  baseUrl: string;
  getAccessToken: () => Promise<string>;
  getMailboxNameCipher: () => Promise<MailboxNameCipher | null>;
  fetcher: (url: string, init?: RequestInit) => Promise<Response>;
};

const session: JmapSession = {
  apiUrl: "http://localhost:4001/jmap/",
  accounts: { account: {} },
  primaryAccounts: { "urn:ietf:params:jmap:mail": "account" },
};
const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
const drain = async () => {
  for (let index = 0; index < 30; index += 1) await Promise.resolve();
};

export function mailboxNameMigrationContract(
  create: (options: Options) => {
    getMailboxes(session: JmapSession): Promise<JmapMailbox[]>;
    countMailboxNameKeyUse(session: JmapSession): Promise<MailboxNameInventory>;
    countMessageKeyUse: JmapMailClient["countMessageKeyUse"];
  },
) {
  describe("guarded historical custom folder bootstrap", () => {
    function setup(
      options: {
        state?: string;
        cancelOnAuthorization?: boolean;
        cancelAfterRead?: boolean;
        conflict?: boolean;
      } = {},
    ) {
      let active = true;
      let authorizations = 0;
      const cipher: MailboxNameCipher = {
        isCurrent: () => active,
        open: async () => "Private projects",
        seal: async () => "enc1.new-ciphertext",
        inspect: async () => ({ kind: "historical", name: "Private projects" }),
        withAad: () => cipher,
      };
      const fetcher = jest.fn(async (_url: string, init?: RequestInit) => {
        if (String(init?.body).includes("Mailbox/set")) {
          return options.conflict
            ? json({
                methodResponses: [["error", { type: "stateMismatch" }, "mn1"]],
              })
            : json({
                methodResponses: [
                  [
                    "Mailbox/set",
                    { newState: "after", updated: { folder: null } },
                    "mn1",
                  ],
                ],
              });
        }
        if (options.cancelAfterRead) active = false;
        return json({
          methodResponses: [
            [
              "Mailbox/get",
              {
                state: options.state,
                list: [
                  {
                    id: "folder",
                    name: "enc1.old-ciphertext",
                    role: null,
                    parentId: "parent",
                    sortOrder: 3,
                  },
                ],
              },
              "c1",
            ],
          ],
        });
      });
      const client = create({
        baseUrl: "http://localhost:4001/jmap/",
        getMailboxNameCipher: async () => cipher,
        getAccessToken: async () => {
          authorizations += 1;
          if (options.cancelOnAuthorization && authorizations === 2)
            active = false;
          return "token";
        },
        fetcher,
      });
      return { client, fetcher };
    }

    it("reseals only the name with the read state and keeps mailbox identity and metadata", async () => {
      const { client, fetcher } = setup({ state: "before" });
      await expect(client.getMailboxes(session)).resolves.toEqual([
        {
          id: "folder",
          name: "Private projects",
          role: null,
          parentId: "parent",
          sortOrder: 3,
        },
      ]);
      await drain();
      expect(fetcher).toHaveBeenCalledTimes(2);
      const body = fetcher.mock.calls[1]?.[1]?.body;
      const request: unknown = JSON.parse(String(body));
      expect(request).toMatchObject({
        methodCalls: [
          [
            "Mailbox/set",
            {
              accountId: "account",
              ifInState: "before",
              update: { folder: { name: "enc1.new-ciphertext" } },
            },
            "mn1",
          ],
        ],
      });
      expect(String(body)).not.toContain("Private projects");
    });

    it("never writes without a state guard", async () => {
      const { client, fetcher } = setup();
      await client.getMailboxes(session);
      await drain();
      expect(fetcher).toHaveBeenCalledTimes(1);
    });

    it("rechecks the unlock after asynchronous authorization before dispatch", async () => {
      const { client, fetcher } = setup({
        state: "before",
        cancelOnAuthorization: true,
      });
      await client.getMailboxes(session);
      await drain();
      expect(fetcher).toHaveBeenCalledTimes(1);
    });

    it("discards a response from a replaced unlock instead of using the new unlock's cipher", async () => {
      const { client, fetcher } = setup({ state: "before", cancelAfterRead: true });
      await expect(client.getMailboxes(session)).resolves.toEqual([]);
      await drain();
      expect(fetcher).toHaveBeenCalledTimes(1);
    });

    it("keeps folders readable on a concurrent rename without retrying an unguarded write", async () => {
      const { client, fetcher } = setup({ state: "before", conflict: true });
      await expect(client.getMailboxes(session)).resolves.toHaveLength(1);
      await drain();
      expect(fetcher).toHaveBeenCalledTimes(2);
    });

    it("counts which key a folder name needs without writing", async () => {
      const { client, fetcher } = setup({ state: "before" });
      await expect(client.countMailboxNameKeyUse(session)).resolves.toEqual({
        current: 0,
        historical: 1,
        plaintext: 0,
        unreadable: 0,
      });
      await drain();
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(String(fetcher.mock.calls[0]?.[1]?.body)).not.toContain("Mailbox/set");
    });
  });

  it("counts messages with read-only calls, asks for the blob capability and stops when cancelled", async () => {
    const answers: Record<string, unknown> = {
      "Email/get": { state: "s", list: [{ id: "plain", bodyStructure: { type: "text/plain" } }] },
      "Email/query": { ids: ["plain"], queryState: "q", total: 1 },
      "Email/changes": { created: [], newState: "s" },
      "Blob/get": { list: [] },
    };
    const requests: { using: string[]; methodCalls: [string, unknown, string][] }[] = [];
    const client = create({
      baseUrl: "http://localhost:4001/jmap/",
      getMailboxNameCipher: async () => null,
      getAccessToken: async () => "token",
      fetcher: async (_url, init) => {
        const request = JSON.parse(String(init?.body));
        requests.push(request);
        return json({
          methodResponses: request.methodCalls.map(([name, , id]: [string, unknown, string]) => [name, answers[name], id]),
        });
      },
    });
    const readUse = async (starts: Uint8Array[]) => starts.map(() => "unknown" as const);
    const controller = new AbortController();
    await expect(client.countMessageKeyUse(session, { readUse, signal: controller.signal })).resolves.toEqual({
      total: 1,
      older: 0,
      unknown: 0,
      complete: true,
    });
    const methods = requests.flatMap(({ methodCalls }) => methodCalls.map(([name]) => name));
    expect(methods.every((name) => /\/(get|query|changes)$/.test(name))).toBe(true);
    expect(requests.every(({ using }) => using.includes("urn:ietf:params:jmap:blob"))).toBe(true);

    controller.abort();
    await expect(client.countMessageKeyUse(session, { readUse, signal: controller.signal })).rejects.toThrow();
  });
}
