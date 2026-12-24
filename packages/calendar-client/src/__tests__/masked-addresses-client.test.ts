import { describe, expect, it } from "@jest/globals";
import type { JmapEnvelope, JmapMethodCallLike, JmapSession, MailboxNameCipher } from "@workspace/calendar-core";
import { createLogger } from "@workspace/logger";
import { JmapMailClient } from "../jmap-mail-client";

const SESSION = {
  apiUrl: "https://mail.solace.test/jmap",
  primaryAccounts: { "urn:ietf:params:jmap:mail": "a1" },
  accounts: { a1: { name: "alex@solace.test" } },
} as unknown as JmapSession; // Only the fields that name the account are read.

/** Marks what it sealed and for which purpose, so a test can tell sealed text from readable text. */
const cipherFor = (aad: string): MailboxNameCipher => ({
  seal: async (name) => `enc1.${aad}.${Buffer.from(name).toString("base64url")}`,
  open: async (name) => name,
  inspect: async (name) =>
    name.startsWith(`enc1.${aad}.`)
      ? { kind: "current", name: Buffer.from(name.slice(`enc1.${aad}.`.length), "base64url").toString() }
      : { kind: "unreadable" },
  isCurrent: () => true,
  withAad: cipherFor,
});

type Stored = { id: string; email: string; enable: boolean; description?: string; createdAt: string };

class TestClient extends JmapMailClient {
  readonly stored = new Map<string, Stored>();
  readonly sent: JmapMethodCallLike[] = [];
  protected readonly emailViews = { row: { properties: [] }, index: { properties: [] }, search: { properties: [] }, detail: { properties: [] } };

  constructor(cipher: MailboxNameCipher | null = cipherFor("mailbox")) {
    super(
      {
        baseUrl: "https://mail.solace.test",
        accessToken: "synthetic",
        fetcher: async () => new Response(null, { status: 500 }),
        subscribeSession: () => () => undefined,
        getMailboxNameCipher: async () => cipher,
      },
      createLogger("test"),
    );
  }

  protected async executeCall(_session: JmapSession, _using: string[], calls: JmapMethodCallLike[]): Promise<JmapEnvelope> {
    this.sent.push(...calls);
    return { methodResponses: calls.map(([method, args, id]) => [method, this.answer(method, args), id]) } as JmapEnvelope;
  }

  private answer(method: string, args: Record<string, unknown>) {
    if (method === "x:MaskedEmail/get") return { list: [...this.stored.values()] };
    const { create, update, destroy } = args as {
      create?: { new: { description?: string } };
      update?: Record<string, Partial<Stored>>;
      destroy?: string[];
    };
    if (create) {
      const id = `m${this.stored.size + 1}`;
      this.stored.set(id, { id, email: `${id}@solace.test`, enable: true, createdAt: "2026-12-01T00:00:00Z", ...create.new });
      return { created: { new: { id } } };
    }
    for (const [id, patch] of Object.entries(update ?? {})) this.stored.set(id, { ...this.stored.get(id)!, ...patch }); // The test only updates what it made.
    for (const id of destroy ?? []) this.stored.delete(id);
    return { updated: update ?? {}, destroyed: destroy ?? [] };
  }

  discoverSession = async () => SESSION;
  protected getDefaultMailboxPageSize = () => 50;
  protected uploadMessageWire = async (): Promise<never> => Promise.reject(new Error("unused"));
  protected callMailboxNameMigration = async (): Promise<never> => Promise.reject(new Error("unused"));
  protected disableAppendEncryptionOnServer = async () => undefined;
}

const bookshop = { label: "Bookshop", note: "Orders", expiry: "never" } as const;

async function withAddress() {
  const client = new TestClient();
  await client.createMaskedAddress(SESSION, bookshop);
  const [address] = await client.getMaskedAddresses(SESSION);
  if (!address) throw new Error("The address was not listed.");
  return { client, address };
}

describe("masked addresses through the shared mail client", () => {
  it("creates, lists, turns off and deletes an address without sending readable text", async () => {
    const { client, address } = await withAddress();
    expect(address).toMatchObject({ email: "m1@solace.test", enabled: true, details: { label: "Bookshop", note: "Orders" } });

    await client.setMaskedAddressEnabled(SESSION, address.id, false);
    expect((await client.getMaskedAddresses(SESSION))[0]).toMatchObject({ enabled: false, details: { label: "Bookshop" } });

    await client.deleteMaskedAddress(SESSION, address.id);
    expect(await client.getMaskedAddresses(SESSION)).toEqual([]);
    expect(JSON.stringify(client.sent)).not.toMatch(/Bookshop|Orders/);
    expect(client.sent.map(([method]) => method).filter((method) => !method.startsWith("x:MaskedEmail/"))).toEqual([]);
  });

  it("keeps a note and unknown keys another device stored while a label was being edited", async () => {
    const { client, address } = await withAddress();
    const description = await cipherFor("mail-masked-address:v1").seal(
      JSON.stringify({ label: "Bookshop", note: "Changed on the phone", colour: "green" }),
    );
    client.stored.set(address.id, { ...client.stored.get(address.id)!, description }); // Listed a moment ago.

    await client.updateMaskedAddressDetails(SESSION, address, { label: "Books", note: "Orders" });

    const [updated] = await client.getMaskedAddresses(SESSION);
    expect(updated?.details).toEqual({ label: "Books", note: "Changed on the phone", colour: "green" });
  });

  it("refuses to label an address while locked, and to replace a label it cannot open", async () => {
    const locked = new TestClient(null);
    await expect(locked.createMaskedAddress(SESSION, bookshop)).rejects.toThrow("Unlock your encrypted data");
    expect(locked.sent).toEqual([]);

    const { client, address } = await withAddress();
    client.stored.set(address.id, { ...client.stored.get(address.id)!, description: "readable text from the server" }); // Listed a moment ago.
    const before = client.sent.length;
    await expect(client.updateMaskedAddressDetails(SESSION, address, { label: "Books", note: "" })).rejects.toThrow();
    expect(client.sent.slice(before).map(([method]) => method)).toEqual(["x:MaskedEmail/get"]);
  });
});
