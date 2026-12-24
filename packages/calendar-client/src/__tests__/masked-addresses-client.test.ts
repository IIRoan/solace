import { describe, expect, it } from "@jest/globals";
import {
  MASKED_ADDRESS_LABELS,
  maskedAddressErrorMessage,
  type JmapEnvelope,
  type JmapMethodCallLike,
  type JmapSession,
  type MailboxNameCipher,
} from "@workspace/calendar-core";
import { createLogger } from "@workspace/logger";
import { JmapMailClient } from "../jmap-mail-client";

const SESSION = {
  apiUrl: "https://mail.solace.test/jmap",
  primaryAccounts: { "urn:ietf:params:jmap:mail": "a1" },
  accounts: { a1: { name: "alex@solace.test" } },
} as unknown as JmapSession; // Only the fields that name the account are read.

let seals = 0;
/** Marks what it sealed and for which purpose, never the same twice, so a test can tell sealed text from readable text. */
const cipherFor = (aad: string): MailboxNameCipher => ({
  seal: async (name) => `enc1.${aad}.${Buffer.from(name).toString("base64url")}.${seals++}`,
  open: async (name) => name,
  inspect: async (name) =>
    name.startsWith(`enc1.${aad}.`)
      ? { kind: "current", name: Buffer.from(name.split(".")[2] ?? "", "base64url").toString() }
      : { kind: "unreadable" },
  isCurrent: () => true,
  withAad: cipherFor,
});

type Stored = { id: string; email: string; enable: boolean; description?: string; createdAt: string };

class TestClient extends JmapMailClient {
  readonly stored = new Map<string, Stored>();
  readonly sent: JmapMethodCallLike[] = [];
  /** What goes wrong with the next create: its answer, or the request before it arrives. */
  lost: "answer" | "request" | null = null;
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
    const lost = calls.some(([, args]) => "create" in args) ? this.lost : null;
    if (lost === "request") throw new TypeError("Failed to fetch");
    const envelope = { methodResponses: calls.map(([method, args, id]) => [method, this.answer(method, args), id]) } as JmapEnvelope;
    if (lost) throw new TypeError("Failed to fetch");
    return envelope;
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
    const missing = [...Object.keys(update ?? {}), ...(destroy ?? [])].filter((id) => !this.stored.has(id));
    if (missing.length > 0) return { [update ? "notUpdated" : "notDestroyed"]: Object.fromEntries(missing.map((id) => [id, { type: "notFound" }])) };
    for (const [id, patch] of Object.entries(update ?? {})) this.stored.set(id, { ...this.stored.get(id)!, ...patch }); // Checked just above.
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

/** What the settings pages say when a change is refused. */
const refusal = (change: Promise<unknown>) =>
  change.then(() => "Saved", (error: unknown) => maskedAddressErrorMessage(error, "No reason given"));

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

  it("counts an address as made when only the answer was lost, so trying again never makes a second one", async () => {
    const { client } = await withAddress();
    client.lost = "answer";
    await expect(client.createMaskedAddress(SESSION, bookshop)).resolves.toBe("m2");
    await expect(client.createMaskedAddress(SESSION, { label: "", note: " ", expiry: "never" })).resolves.toBe("m3");
    expect((await client.getMaskedAddresses(SESSION)).at(-1)?.details).toEqual({ label: "", note: "" });
    client.lost = "request";
    await expect(client.createMaskedAddress(SESSION, bookshop)).rejects.toThrow("Failed to fetch");
    expect(client.stored.size).toBe(3);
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
    await expect(refusal(locked.createMaskedAddress(SESSION, bookshop))).resolves.toBe(MASKED_ADDRESS_LABELS.locked);
    expect(locked.sent).toEqual([]);

    const { client, address } = await withAddress();
    client.stored.set(address.id, { ...client.stored.get(address.id)!, description: "readable text from the server" }); // Listed a moment ago.
    const before = client.sent.length;
    await expect(refusal(client.updateMaskedAddressDetails(SESSION, address, { label: "Books", note: "" }))).resolves.toBe(MASKED_ADDRESS_LABELS.changedElsewhere);
    expect(client.sent.slice(before).map(([method]) => method)).toEqual(["x:MaskedEmail/get"]);
    await expect(refusal(client.updateMaskedAddressDetails(SESSION, { ...address, details: null }, { label: "Books", note: "" }))).resolves.toBe(MASKED_ADDRESS_LABELS.unreadable);
  });

  it("counts an address another device already deleted as deleted, and says why it can't be changed", async () => {
    const { client, address } = await withAddress();
    client.stored.clear();
    await expect(client.deleteMaskedAddress(SESSION, address.id)).resolves.toBeUndefined();
    for (const change of [
      client.updateMaskedAddressDetails(SESSION, address, { label: "Books", note: "" }),
      client.setMaskedAddressEnabled(SESSION, address.id, false),
    ]) {
      await expect(refusal(change)).resolves.toBe(MASKED_ADDRESS_LABELS.deletedElsewhere);
    }
  });
});
