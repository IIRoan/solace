import { accountWithHistory } from "./account-key-fixture";
import { webcrypto } from "node:crypto";
import { createE2eeModule } from "../e2ee-module";
import type { CryptoProvider } from "../crypto-provider";
import {
  deriveNotificationKeyBytes,
  importNotificationKey,
  encryptNotificationLead,
  encryptNotificationTitle,
  decryptNotificationTitle,
  decryptNotificationLead,
} from "../notification-title";
import { resealNotificationValue } from "../notification-reseal";

// Node's Crypto signatures are narrower than the shared platform interface.
const crypto = webcrypto as unknown as CryptoProvider;
const e2ee = createE2eeModule(crypto);

async function setup() {
  const retired = await e2ee.generateAccountKey();
  const current = await accountWithHistory(e2ee, retired);
  const notificationKey = async (account: CryptoKey) =>
    importNotificationKey(
      crypto,
      await deriveNotificationKeyBytes(crypto, account),
    );
  return {
    retired,
    current,
    oldKey: await notificationKey(retired),
    newKey: await notificationKey(current),
  };
}

it("reseals titles and leads under the current root without changing their values", async () => {
  const { current, oldKey, newKey } = await setup();
  const title = await encryptNotificationTitle(
    crypto,
    oldKey,
    "event",
    "Reserved appointment",
  );
  const lead = await encryptNotificationLead(crypto, oldKey, "event", 17);
  if (!title) throw new Error("Missing fixture title");
  const sealedTitle = await resealNotificationValue(
    crypto,
    current,
    "event",
    "title",
    title,
  );
  const sealedLead = await resealNotificationValue(
    crypto,
    current,
    "event",
    "lead",
    lead,
  );
  expect(sealedTitle).not.toBe(title);
  expect(sealedLead).not.toBe(lead);
  if (!sealedTitle || !sealedLead) throw new Error("Missing resealed value");
  await expect(
    decryptNotificationTitle(crypto, newKey, "event", sealedTitle),
  ).resolves.toBe("Reserved appointment");
  await expect(
    decryptNotificationLead(crypto, newKey, "event", sealedLead),
  ).resolves.toBe(17);
  await expect(
    decryptNotificationTitle(crypto, oldKey, "event", sealedTitle),
  ).rejects.toThrow();
  await expect(
    decryptNotificationLead(crypto, oldKey, "event", sealedLead),
  ).rejects.toThrow();
});

it("authenticates current values without rewriting them", async () => {
  const { current, newKey } = await setup();
  const value = await encryptNotificationLead(crypto, newKey, "event", 0);
  await expect(
    resealNotificationValue(crypto, current, "event", "lead", value),
  ).resolves.toBe(value);
});

it("refuses wrong account, event, purpose, tampering, malformed and noncanonical wires", async () => {
  const { current, oldKey } = await setup();
  const value = await encryptNotificationLead(crypto, oldKey, "event", 4);
  const unrelated = await accountWithHistory(
    e2ee,
    await e2ee.generateAccountKey(),
  );
  await expect(
    resealNotificationValue(crypto, unrelated, "event", "lead", value),
  ).resolves.toBeNull();
  await expect(
    resealNotificationValue(crypto, current, "other", "lead", value),
  ).resolves.toBeNull();
  await expect(
    resealNotificationValue(crypto, current, "event", "title", value),
  ).resolves.toBeNull();
  for (const bad of [
    "",
    "v2.a.b",
    value + ".extra",
    value + "=",
    value.slice(0, -2),
    "v1." + "a".repeat(2000) + ".b",
  ]) {
    await expect(
      resealNotificationValue(crypto, current, "event", "lead", bad),
    ).resolves.toBeNull();
  }
});

it("does not run a historical writer before current-root activation", async () => {
  const { retired, oldKey } = await setup();
  const value = await encryptNotificationLead(crypto, oldKey, "event", 4);
  await expect(
    resealNotificationValue(crypto, retired, "event", "lead", value),
  ).resolves.toBeNull();
});
