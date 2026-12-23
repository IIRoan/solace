import { webcrypto } from "node:crypto";

import { HttpClient, MailTrustClient, type MailTrustClientOptions } from "@workspace/calendar-client";
import {
  MAIL_SYNCED_SETTINGS_AAD,
  encryptedNameAad,
  eventContentAad,
  inspectMailPublicKey,
  listItemAad,
  newClientEntityId,
  setEncryptionAccountVersion,
} from "@workspace/calendar-core";
import { generatePostQuantumMailKey } from "@workspace/calendar-core/mail-key-rotation";
import { buildVaultEnvelope } from "@workspace/calendar-core/mail-vault-envelope";
import {
  createE2eeModule,
  decryptNotificationLead,
  decryptNotificationTitle,
  deriveNotificationKeyBytes,
  encryptNotificationLead,
  encryptNotificationTitle,
  importNotificationKey,
  parseEncryptedJsonPayload,
  registerAccountKeyRing,
  type CryptoProvider,
} from "@workspace/e2ee";
import * as openpgp from "openpgp";

import { unlockEncryptedMailVaultWithDerivedKey } from "../../../apps/web/lib/mail/vault-crypto";
import { argon2idBytes, deriveVaultKeyBytes } from "../../../apps/web/lib/mail/vault-kdf";
import { API_URL, APP_URL } from "./fixture";

// Node's Web Crypto implements every provider method with other declarations.
const provider = webcrypto as unknown as CryptoProvider;
const e2ee = createE2eeModule(provider, { argon2id: async (...input) => argon2idBytes(...input) });

export const OLD = {
  calendar: "Playwright older calendar",
  event: "Playwright older event",
  idea: "Playwright older idea",
};
const REMINDER_MINUTES = 10;

type Keys = { retired: CryptoKey; current: CryptoKey; search: CryptoKey };
type OldData = Awaited<ReturnType<OlderAccount["writeOldData"]>>;
type EventContent = OldData["trashed"]["content"];
type Idea = OldData["ideas"][number]["content"];

async function notificationKey(accountKey: CryptoKey): Promise<CryptoKey> {
  return importNotificationKey(provider, await deriveNotificationKeyBytes(provider, accountKey));
}

async function signIn(email: string, password: string) {
  const response = await fetch(`${API_URL}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: APP_URL, "x-forwarded-for": "192.0.2.220" },
    body: JSON.stringify({ email, password: await e2ee.deriveAuthKey(password, email) }),
  });
  if (!response.ok) throw new Error(`The seeded account could not sign in: ${response.status}`);
  const cookie = response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
  const { user } = (await response.json()) as { user: { id: string } };
  return {
    userId: user.id,
    http: new HttpClient({ baseURL: API_URL, retries: 0, getHeaders: () => ({ cookie, origin: APP_URL }) }),
  };
}

/** The harness side of the account: it holds both roots, so it can write as an older client did and check what the browsers did. */
export class OlderAccount {
  private constructor(
    readonly email: string,
    readonly userId: string,
    public http: HttpClient,
    private readonly keys: Keys,
  ) {}

  /** Enrols an account key that has already replaced another one, before any browser signs in. */
  static async enrol(email: string, password: string): Promise<OlderAccount> {
    const { userId, http } = await signIn(email, password);
    const [retired, current, search] = await Promise.all([
      e2ee.generateAccountKey(),
      e2ee.generateAccountKey(),
      e2ee.generateBlindIndexKey(),
    ]);
    registerAccountKeyRing(current, [retired]);
    setEncryptionAccountVersion(2);
    await http.put("/api/e2ee/password", {
      body: {
        ...(await e2ee.createPasswordEnvelope(current, search, password)),
        createOnly: true,
        enrollmentAuthKey: await e2ee.deriveAuthKey(password, email),
      },
    });
    return new OlderAccount(email, userId, http, { retired, current, search });
  }

  /** A recovery ends every session, the harness's own included. */
  async signInAgain(password: string) {
    this.http = (await signIn(this.email, password)).http;
  }

  private async sealOld(value: unknown, aad: string): Promise<string> {
    return JSON.stringify(await e2ee.encryptJsonPayload(this.keys.retired, value, aad));
  }

  private async open(encrypted: string | null | undefined, aad: string): Promise<unknown> {
    const payload = parseEncryptedJsonPayload(encrypted ?? "");
    if (payload?.version !== 2) throw new Error("The value is not sealed with the current key");
    return e2ee.decryptJsonPayload(this.keys.current, payload, aad);
  }

  /** Stores an idea the way a client from before the key change did. */
  async addOldIdea(title: string) {
    const id = newClientEntityId();
    const content = { v: 1, kind: "cook", stage: "idea", title, note: "Playwright note" };
    const { updatedAt } = await this.http.post("/api/lists/items", {
      body: { id, encryptionKeyVersion: 1, encryptedContent: await this.sealOld(content, listItemAad(id)) },
    });
    return { id, content, updatedAt: new Date(updatedAt).toISOString() };
  }

  /** Stores calendar data, a reminder, trash, ideas and settings the way a client from before the key change did. */
  async writeOldData() {
    const name = { name: OLD.calendar };
    const { id: calendarId } = await this.http.post("/api/calendars", {
      body: {
        color: "#7c5c3e",
        encryptedName: await this.sealOld(name, encryptedNameAad("calendar", 1)),
        encryptionKeyVersion: 1,
        isDefault: true,
      },
    });
    // Fields no current client knows, which a re-seal must carry over.
    const unknown = { futureField: { keep: [1, false, "Playwright value"] } };
    const addEvent = async (title: string, start: Date) => {
      const id = newClientEntityId();
      const content = {
        ...unknown,
        title,
        description: `${title} description `,
        location: "Playwright room",
        color: "#7c5c3e",
        categoryId: null,
      };
      const times = { start: start.toISOString(), end: new Date(start.getTime() + 3_600_000).toISOString() };
      await this.http.post("/api/events", {
        body: {
          id,
          calendarId,
          ...times,
          attributesEncrypted: true,
          encryptionKeyVersion: 2,
          encryptedContent: await this.sealOld(content, eventContentAad(2, id)),
        },
      });
      return { id, content, ...times };
    };
    const today = new Date();
    today.setUTCHours(11, 0, 0, 0);
    const event = await addEvent(OLD.event, today);
    const later = await addEvent("Playwright later event", new Date(today.getTime() + 2 * 86_400_000));
    const oldNotificationKey = await notificationKey(this.keys.retired);
    await this.http.put("/api/notifications/event/{eventId}", {
      path: { eventId: later.id },
      body: {
        encryptedDisplayTitle: await encryptNotificationTitle(
          provider,
          oldNotificationKey,
          later.id,
          later.content.title,
        ),
        notifications: [
          {
            isEnabled: true,
            minutesBefore: REMINDER_MINUTES,
            notificationType: "browser",
            encryptedLead: await encryptNotificationLead(
              provider,
              oldNotificationKey,
              later.id,
              REMINDER_MINUTES,
            ),
          },
        ],
      },
    });
    const trashed = await addEvent("Playwright trashed event", today);
    await this.http.delete("/api/events/{id}", { path: { id: trashed.id } });
    const ideas = [];
    for (let index = 0; index < 6; index += 1) ideas.push(await this.addOldIdea(`${OLD.idea} ${index}`));
    const mailSettings = unknown;
    await this.http.put("/api/mail-settings", {
      body: { encryptedContent: await this.sealOld(mailSettings, MAIL_SYNCED_SETTINGS_AAD), encryptionKeyVersion: 1 },
    });
    return {
      calendar: { id: calendarId, name },
      events: [event, later],
      reminder: { ...(await this.schedule(later.id)), title: later.content.title, lead: REMINDER_MINUTES },
      trashed: { id: trashed.id, content: trashed.content },
      ideas,
      mailSettings,
    };
  }

  /** Everything about an event's reminder but its sealed values and when the row was last written. */
  private async schedule(eventId: string) {
    const { data } = await this.http.get("/api/notifications/event/{eventId}", { path: { eventId } });
    const [reminder, ...others] = data.notifications;
    if (!reminder || others.length > 0) throw new Error("The event does not have exactly one reminder");
    const { updatedAt: _updatedAt, ...kept } = reminder;
    return kept;
  }

  /** Reads the same rows back with the current key only, so one still under the retired key fails here. */
  async readWithCurrentKey(written: OldData): Promise<OldData> {
    const [{ calendars }, trash, { items }, mailSettings, inventory] = await Promise.all([
      this.http.get("/api/calendars"),
      this.http.get("/api/events/trash"),
      this.http.post("/api/lists/sync", { body: { known: [] } }),
      this.http.get("/api/mail-settings"),
      this.http.get("/api/e2ee/retained-content"),
    ]);
    const laterId = written.events[1]?.id ?? "";
    const newNotificationKey = await notificationKey(this.keys.current);
    const sealed = (kind: "reminderTitle" | "reminderLead") =>
      inventory.batch.find((record) => record.kind === kind && record.eventId === laterId)?.encryptedContent ?? "";
    const trashed = trash.events.find(({ eventId }) => eventId === written.trashed.id);
    const calendar = calendars.find(({ id }) => id === written.calendar.id);
    return {
      calendar: {
        id: written.calendar.id,
        name: (await this.open(calendar?.encryptedName, encryptedNameAad("calendar", 1))) as { name: string },
      },
      events: await Promise.all(
        written.events.map(async ({ id }) => {
          const { encryptedContent, start, end } = await this.http.get("/api/events/{id}", { path: { id } });
          return {
            id,
            start: new Date(start).toISOString(),
            end: new Date(end).toISOString(),
            content: (await this.open(encryptedContent, eventContentAad(2, id))) as EventContent,
          };
        }),
      ),
      reminder: {
        ...(await this.schedule(laterId)),
        title: await decryptNotificationTitle(provider, newNotificationKey, laterId, sealed("reminderTitle")),
        lead: await decryptNotificationLead(provider, newNotificationKey, laterId, sealed("reminderLead")),
      },
      trashed: {
        id: written.trashed.id,
        content: (await this.open(trashed?.encryptedContent, eventContentAad(2, written.trashed.id))) as EventContent,
      },
      ideas: await Promise.all(
        written.ideas.map(async ({ id }) => {
          const item = items.find((candidate) => candidate.id === id);
          const content = await this.open(item?.encryptedContent, listItemAad(id));
          return { id, content: content as Idea, updatedAt: new Date(item?.updatedAt ?? 0).toISOString() };
        }),
      ),
      mailSettings: (await this.open(
        mailSettings?.encryptedContent,
        MAIL_SYNCED_SETTINGS_AAD,
      )) as OldData["mailSettings"],
    };
  }

  private trustClient(
    seal: MailTrustClientOptions["encryptJson"],
    open: MailTrustClientOptions["decryptJson"],
  ): MailTrustClient {
    return new MailTrustClient({
      accountId: this.userId,
      isCurrent: () => true,
      read: () => this.http.get("/api/mail/trust"),
      readRecord: async (recordId) =>
        (await this.http.post("/api/mail/trust/record", { body: { recordId } })).encryptedRecord,
      write: (body) => this.http.put("/api/mail/trust", { body }),
      encryptJson: seal,
      decryptJson: open,
      readAnchor: async () => null,
      markEstablished: async () => undefined,
      inspectKey: (armoredKey, _known, purpose, certifiedAddress) =>
        inspectMailPublicKey({ armoredKey, forEncryption: purpose === "send", certifiedAddress }, openpgp),
    });
  }

  /** Saves a contact's key the way Mail did under the retired account key, and returns that key. */
  async saveOldContact(email: string): Promise<string> {
    const key = await generatePostQuantumMailKey({ userIDs: [{ name: "", email }], passphrase: "Playwright" }, openpgp);
    await this.trustClient((value, aad) => this.sealOld(value, aad), async () => null).ensureRecipient(
      email,
      key.publicKey,
    );
    return key.publicKey;
  }

  /** The contact's saved key, opened with the current account key alone. */
  savedContact(email: string): Promise<string | undefined> {
    return this.trustClient(async () => "", (encrypted, aad) => this.open(encrypted, aad)).lookupVerificationKey(email);
  }

  /** What the server cannot count under the current key, by kind; a reminder never names its key, so only opening it tells. */
  async generationOne(): Promise<Record<string, number>> {
    const { counts } = await this.http.get("/api/e2ee/retained-content");
    return Object.fromEntries(
      counts
        .map(({ kind, generationOne, unclassified }): [string, number] => [
          kind,
          generationOne + (/reminder/i.test(kind) ? 0 : unclassified),
        ])
        .filter(([, left]) => left > 0),
    );
  }

  /** Replaces the mail key as a rotation does: the old one stays in the vault and Stalwart encrypts new mail to the new one. */
  async replaceMailKey(): Promise<void> {
    const backup = await this.http.get("/api/mail/account/vault-backup");
    const { secret } = (await this.open(backup.wrappedSecret, "mail-vault-secret")) as { secret: string };
    const { kdf, kdfParams } = backup;
    const keyBytes = await deriveVaultKeyBytes(secret, kdfParams);
    const vaultKey = await webcrypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt", "decrypt"]);
    const vault = await unlockEncryptedMailVaultWithDerivedKey(backup.encryptedVaultB64, vaultKey);
    const createdAt = new Date().toISOString();
    const next = await generatePostQuantumMailKey(
      { userIDs: [{ name: "", email: vault.email }], passphrase: secret },
      openpgp,
    );
    // The API and every correspondent accept only a successor the replaced key certified.
    const replaced = await openpgp.decryptKey({
      privateKey: await openpgp.readPrivateKey({ armoredKey: vault.encryptedPrivateKeyArmored }),
      passphrase: secret,
    });
    const certified = await (await openpgp.readKey({ armoredKey: next.publicKey })).signPrimaryUser([replaced]);
    const publicKeyArmored = certified.armor();
    const fingerprint = certified.getFingerprint().toUpperCase();
    const rotated = {
      ...vault,
      publicKeyArmored,
      publicKeyFingerprint: fingerprint,
      encryptedPrivateKeyArmored: next.privateKey,
      createdAt,
      previousKeys: [
        { publicKeyFingerprint: vault.publicKeyFingerprint, privateKeyArmored: vault.encryptedPrivateKeyArmored },
        ...(vault.previousKeys ?? []),
      ],
    };
    const iv = webcrypto.getRandomValues(new Uint8Array(12));
    const sealed = await webcrypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      vaultKey,
      new TextEncoder().encode(JSON.stringify(rotated)),
    );
    const base64 = (bytes: Uint8Array | ArrayBuffer) => Buffer.from(new Uint8Array(bytes)).toString("base64");
    const envelope = buildVaultEnvelope(backup.vaultVersion, base64(iv), base64(sealed));
    await this.http.post("/api/mail/account/key-rotation", {
      body: {
        encryptedVaultB64: base64(new TextEncoder().encode(JSON.stringify(envelope))),
        kdf,
        kdfParams,
        createdAt,
        fingerprint,
        publicKeyArmored,
        vaultVersion: backup.vaultVersion,
        wrappedSecret: backup.wrappedSecret,
        wrapAlgorithm: backup.wrapAlgorithm ?? "",
        expectedEncryptedVaultB64: backup.encryptedVaultB64,
      },
    });
  }
}
