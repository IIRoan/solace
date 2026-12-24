import { describe, expect, it } from "@jest/globals";
import type { Schema } from "@workspace/api-contracts";
import { MASKED_ADDRESS_LABELS, maskedAddressErrorMessage, type MailboxNameCipher } from "@workspace/calendar-core";
import { MaskedAddressesClient } from "../masked-addresses-client";

let seals = 0;
let signedIn = true;
/** Marks what it sealed and for which purpose, never the same twice, so a test can tell sealed text from readable text. */
const cipherFor = (aad: string): MailboxNameCipher => ({
  seal: async (name) => `enc1.${aad}.${Buffer.from(name).toString("base64url")}.${seals++}`,
  open: async (name) => name,
  inspect: async (name) =>
    name.startsWith(`enc1.${aad}.`)
      ? { kind: "current", name: Buffer.from(name.split(".")[2] ?? "", "base64url").toString() }
      : { kind: "unreadable" },
  isCurrent: () => signedIn,
  withAad: cipherFor,
});

const missing = { error: "Not Found", message: "Masked address not found.", statusCode: 404, code: "NOT_FOUND" as const };
const offline = { error: "Unknown Error", message: "Offline", statusCode: 0 };

/** The API, which keeps what it was sent. */
class TestApi {
  readonly stored = new Map<string, Schema<"MailMaskedAddress">>();
  readonly sent: unknown[] = [];
  /** Whether the answer to a create gets lost. */
  lost = false;

  getMaskedAddresses = async () => [...this.stored.values()].reverse();
  createMaskedAddress = async (request: Schema<"CreateMailMaskedAddressRequest">, isCurrent?: () => boolean) => {
    if (isCurrent && !isCurrent()) throw new Error("Account session changed.");
    this.sent.push(request);
    const { id, encryptedDetails = null } = request;
    const known = this.stored.get(id);
    if (known) return known;
    const made = { id, email: `k7q${this.stored.size + 2}.maple@solace.test`, enabled: true, encryptedDetails, expiresAt: null };
    this.stored.set(id, made);
    if (this.lost) throw offline;
    return made;
  };
  updateMaskedAddress = async (id: string, change: Schema<"UpdateMailMaskedAddressRequest">, isCurrent?: () => boolean) => {
    if (isCurrent && !isCurrent()) throw new Error("Account session changed.");
    this.sent.push(change);
    const stored = this.stored.get(id);
    if (!stored) throw missing;
    this.stored.set(id, { ...stored, ...change });
  };
  deleteMaskedAddress = async (id: string) => {
    if (!this.stored.delete(id)) throw missing;
  };
}

const bookshop = { id: "a".repeat(32), label: "Bookshop", note: "Orders", expiry: "never" } as const;
const another = { ...bookshop, id: "b".repeat(32) };

/** What the settings pages say when a change is refused. */
const refusal = (change: Promise<unknown>) =>
  change.then(() => "Saved", (error: unknown) => maskedAddressErrorMessage(error, "No reason given"));

function connect(cipher: MailboxNameCipher | null = cipherFor("mailbox")) {
  const api = new TestApi();
  return { api, client: new MaskedAddressesClient(api, async () => cipher) };
}

async function withAddress() {
  const { api, client } = connect();
  await client.create(bookshop);
  const [address] = await client.list();
  if (!address) throw new Error("The address was not listed.");
  return { api, client, address };
}

describe("masked addresses at the API", () => {
  it("are made, listed, turned off and deleted without sending readable text", async () => {
    const { api, client, address } = await withAddress();
    expect(address).toMatchObject({ email: "k7q2.maple@solace.test", enabled: true, details: { label: "Bookshop", note: "Orders" } });

    await client.setEnabled(address.id, false);
    expect((await client.list())[0]).toMatchObject({ enabled: false, details: { label: "Bookshop" } });

    await client.remove(address.id);
    expect(await client.list()).toEqual([]);
    expect(JSON.stringify(api.sent)).not.toMatch(/Bookshop|Orders/);
  });

  it("carry an expiry in days and nothing else when they have no label", async () => {
    const { api, client } = connect(null);
    const id = await client.create({ ...bookshop, label: "", note: " ", expiry: "week" });
    expect(api.sent).toEqual([{ id, expiresInDays: 7 }]);
  });

  it("are made once when the form is sent again after a lost answer", async () => {
    const { api, client } = await withAddress();
    api.lost = true;
    await expect(client.create(another)).rejects.toBe(offline);
    api.lost = false;
    await expect(client.create(another)).resolves.toBe(another.id);
    expect(api.stored.size).toBe(2);
  });

  it("keep a note and unknown keys another device stored while a label was being edited", async () => {
    const { api, client, address } = await withAddress();
    const encryptedDetails = await cipherFor("mail-masked-address:v1").seal(
      JSON.stringify({ label: "Bookshop", note: "Changed on the phone", colour: "green" }),
    );
    await api.updateMaskedAddress(address.id, { encryptedDetails });

    await client.updateDetails(address, { label: "Books", note: "Orders" });

    const [updated] = await client.list();
    expect(updated?.details).toEqual({ label: "Books", note: "Changed on the phone", colour: "green" });
  });

  it("refuse a label while locked, after another account signed in, and over one that cannot be opened", async () => {
    const locked = connect(null);
    await expect(refusal(locked.client.create(bookshop))).resolves.toBe(MASKED_ADDRESS_LABELS.locked);
    expect(locked.api.sent).toEqual([]);

    const { api, client, address } = await withAddress();
    signedIn = false;
    await expect(client.create(another)).rejects.toThrow("Account session changed.");
    await expect(client.updateDetails(address, { label: "Books", note: "" })).rejects.toThrow("Account session changed.");
    signedIn = true;

    await api.updateMaskedAddress(address.id, { encryptedDetails: "readable text from the server" });
    const before = api.sent.length;
    await expect(refusal(client.updateDetails(address, { label: "Books", note: "" }))).resolves.toBe(MASKED_ADDRESS_LABELS.changedElsewhere);
    await expect(refusal(client.updateDetails({ ...address, details: null }, { label: "Books", note: "" }))).resolves.toBe(MASKED_ADDRESS_LABELS.unreadable);
    expect(api.sent).toHaveLength(before);
  });

  it("count as deleted when another device already did, and say why they can't be changed", async () => {
    const { api, client, address } = await withAddress();
    api.stored.clear();
    await expect(client.remove(address.id)).resolves.toBeUndefined();
    for (const change of [client.updateDetails(address, { label: "Books", note: "" }), client.setEnabled(address.id, false)]) {
      await expect(refusal(change)).resolves.toBe(MASKED_ADDRESS_LABELS.deletedElsewhere);
    }
  });
});
