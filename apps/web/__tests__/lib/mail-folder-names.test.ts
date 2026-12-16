import { webcrypto } from "node:crypto";
import { describe, expect, it, jest } from "@jest/globals";
import {
  createMailboxNameCipher,
  isSealedMailboxName,
} from "@workspace/calendar-core";
import { StalwartJmapClient } from "../../lib/mail/jmap-client";
import type { JmapSession } from "../../lib/mail/types";

const session: JmapSession = {
  apiUrl: "http://localhost:4001/api/mail/jmap/",
  accounts: { acc1: { name: "Primary" } },
  primaryAccounts: { "urn:ietf:params:jmap:mail": "acc1" },
};

const accountKey = webcrypto.subtle.importKey(
  "raw",
  new Uint8Array(32).fill(7),
  "AES-GCM",
  false,
  ["encrypt", "decrypt"],
);
const cipher = createMailboxNameCipher(
  {
    async encryptJsonPayload(
      key: typeof accountKey,
      payload: unknown,
      aad?: string,
    ) {
      const iv = webcrypto.getRandomValues(new Uint8Array(12));
      const ciphertext = await webcrypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: Buffer.from(aad ?? "") },
        await key,
        Buffer.from(JSON.stringify(payload)),
      );
      return {
        version: 1,
        algorithm: "AES-GCM" as const,
        iv: Buffer.from(iv).toString("base64url"),
        ciphertext: Buffer.from(ciphertext).toString("base64url"),
      };
    },
    async decryptJsonPayload<T>(
      key: typeof accountKey,
      payload: { iv: string; ciphertext: string },
      aad?: string,
    ): Promise<T> {
      const plaintext = await webcrypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: Buffer.from(payload.iv, "base64url"),
          additionalData: Buffer.from(aad ?? ""),
        },
        await key,
        Buffer.from(payload.ciphertext, "base64url"),
      );
      return JSON.parse(Buffer.from(plaintext).toString()) as T;
    },
  },
  accountKey,
);

type Call = { method: string; args: Record<string, any>; body: string };

function createClient(
  respond: (method: string) => unknown,
  options: { withCipher?: boolean } = {},
) {
  const calls: Call[] = [];
  const fetcher = jest.fn(async (_url: string, init?: RequestInit) => {
    const body = String(init?.body);
    const request = JSON.parse(body) as {
      methodCalls: [string, Record<string, any>, string][];
    };
    for (const [method, args] of request.methodCalls) {
      calls.push({ method, args, body });
    }
    const methodResponses = request.methodCalls.map(([method, , id]) => [
      method,
      respond(method),
      id,
    ]);
    return new Response(JSON.stringify({ methodResponses }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  const client = new StalwartJmapClient({
    baseUrl: "http://localhost:4001/api/mail/jmap",
    accessToken: "mail-access-token",
    fetcher,
    getMailboxNameCipher: async () =>
      options.withCipher === false ? null : cipher,
  });
  return { client, calls, fetcher };
}

describe("encrypted folder names", () => {
  it("never sends a plaintext custom folder name when creating or renaming", async () => {
    const { client, calls } = createClient((method) =>
      method === "Mailbox/set"
        ? { created: { new: { id: "mbx-9", role: null } } }
        : {},
    );

    const created = await client.createMailbox(session, "Tax returns");
    await client.renameMailbox(session, "mbx-9", "Old taxes");

    expect(created.name).toBe("Tax returns");
    const [create, rename] = calls;
    expect(isSealedMailboxName(create?.args.create.new.name)).toBe(true);
    expect(isSealedMailboxName(rename?.args.update["mbx-9"].name)).toBe(true);
    for (const call of calls) {
      expect(call.body).not.toContain("Tax returns");
      expect(call.body).not.toContain("Old taxes");
    }
    await expect(cipher.open(rename?.args.update["mbx-9"].name)).resolves.toBe(
      "Old taxes",
    );
  });

  it("keeps a role folder created with its role readable to the server", async () => {
    const { client, calls } = createClient(() => ({
      created: { new: { id: "arc", role: "archive" } },
    }));

    await client.createMailbox(session, "Archive", "archive");

    expect(calls[0]?.args.create.new).toEqual({
      name: "Archive",
      role: "archive",
    });
  });

  it("archives into the existing Archive folder without asking the server", async () => {
    const { client, fetcher } = createClient(() => ({}));

    const archive = await client.ensureArchiveMailbox(session, [
      { id: "inbox", name: "Inbox", role: "inbox" },
      { id: "arc", name: "Archive", role: "Archive" },
    ]);

    expect(archive.id).toBe("arc");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("creates the Archive folder with its role the first time mail is archived", async () => {
    const { client, calls } = createClient(() => ({
      created: { new: { id: "arc", role: "archive" } },
    }));

    const archive = await client.ensureArchiveMailbox(session, [
      { id: "inbox", name: "Inbox", role: "inbox" },
    ]);

    expect(archive).toMatchObject({ id: "arc", name: "Archive", role: "archive" });
    expect(calls[0]?.args.create.new).toEqual({ name: "Archive", role: "archive" });
  });

  it("reuses the Archive folder another device made first", async () => {
    const { client } = createClient((method) =>
      method === "Mailbox/set"
        ? { notCreated: { new: { type: "invalidProperties" } } }
        : { list: [{ id: "arc", name: "Archive", role: "archive" }], state: "s1" },
    );

    const archive = await client.ensureArchiveMailbox(session, []);

    expect(archive.id).toBe("arc");
  });

  it("refuses to name a folder without an unlocked session", async () => {
    const { client, fetcher } = createClient(() => ({}), { withCipher: false });

    await expect(client.createMailbox(session, "Tax returns")).rejects.toThrow(
      "Unlock your encrypted data",
    );
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("opens sealed names at bootstrap and seals the custom folders still in plaintext", async () => {
    const sealedWork = await cipher.seal("Work");
    let migrationDispatched = () => {};
    const migrationReady = new Promise<void>((resolve) => {
      migrationDispatched = resolve;
    });
    const { client, calls } = createClient((method) => {
      if (method === "Mailbox/get") {
        return {
          state: "mailboxes-before",
          list: [
            { id: "in", name: "Inbox", role: "inbox" },
            { id: "w", name: sealedWork, role: null },
            { id: "r", name: "Receipts", role: null },
          ],
        };
      }
      if (method === "Mailbox/set") {
        migrationDispatched();
        return { updated: { r: null }, newState: "mailboxes-after" };
      }
      if (method === "x:AccountSettings/get") return { list: [{}] };
      return { list: [] };
    });

    const state = await client.bootstrapMailboxState(session);

    expect(state.mailboxes.map((mailbox) => mailbox.name)).toEqual([
      "Inbox",
      "Work",
      "Receipts",
    ]);
    await migrationReady;
    const migration = calls.find((call) => call.method === "Mailbox/set");
    expect(migration?.args.ifInState).toBe("mailboxes-before");
    expect(Object.keys(migration?.args.update ?? {})).toEqual(["r"]);
    expect(migration?.body).not.toContain("Receipts");
    await expect(cipher.open(migration?.args.update.r.name)).resolves.toBe(
      "Receipts",
    );
  });
});
