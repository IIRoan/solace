import { accountWithHistory } from "../../../e2ee/src/__tests__/account-key-fixture";
import { describe, expect, it, jest } from "@jest/globals";
import { webcrypto } from "node:crypto";
import type { Schema } from "@workspace/api-contracts";
import {
  createE2eeModule,
  getLegacyAccountKeys,
  NoopE2eeProvider,
  parseEncryptedJsonPayload,
  resealNotificationValue,
  deriveNotificationKeyBytes,
  importNotificationKey,
  encryptNotificationLead,
  decryptNotificationLead,
  type CryptoProvider,
} from "@workspace/e2ee";
import { CalendarApiService } from "../calendar-api-service";
import { HttpClient } from "../http-client";
import { spyOnRequests } from "./spy-on-requests";

// Node WebCrypto has the same implementation with different DOM declarations.
const crypto = createE2eeModule(webcrypto as unknown as CryptoProvider);
const kinds = [
  "calendarName",
  "categoryName",
  "appSettings",
  "mailSettings",
  "recentContacts",
  "listItem",
  "listShareKey",
] as const;
const traversalKinds: Schema<"RetainedContent">["kind"][] = [
  "calendarName",
  "categoryName",
  "appSettings",
  "mailSettings",
  "recentContacts",
  "subscriptionUrl",
  "trashEvent",
  "reminderTitle",
  "reminderLead",
  "trashReminderTitle",
  "trashReminderLead",
  "listItem",
  "listShareKey",
];
const contexts = [
  "calendar-name:v1",
  "category-name:v1",
  "user-settings:v1",
  "mail-settings:v1",
  "recent-contacts:v1",
  "list-item:v1:row-5",
  "list-share-key:v1:row-6",
];

async function setup() {
  const oldKey = await crypto.generateAccountKey();
  const currentKey = await accountWithHistory(crypto, oldKey);
  let active = true;
  let unlock = {};
  let storedProgress: string | null = null;
  class Provider extends NoopE2eeProvider {
    async captureSessionGuard() {
      const captured = unlock;
      return () => active && captured === unlock;
    }
    async holdsRetiredKey() {
      return getLegacyAccountKeys(currentKey).length > 0;
    }
    async readRetainedContentProgress(isCurrent: () => boolean) {
      if (!isCurrent()) throw new Error("cancelled");
      return storedProgress;
    }
    async compareAndReplaceRetainedContentProgress(
      expected: string | null,
      encrypted: string,
      isCurrent: () => boolean,
    ) {
      if (!isCurrent() || expected !== storedProgress) return false;
      storedProgress = encrypted;
      return true;
    }
    async decryptJson(value: string, aad: string) {
      const payload = parseEncryptedJsonPayload(value);
      return payload
        ? crypto.decryptJsonPayload(currentKey, payload, aad).catch(() => null)
        : null;
    }
    async encryptJson(value: unknown, aad: string) {
      return JSON.stringify(
        await crypto.encryptJsonPayload(currentKey, value, aad),
      );
    }
    async resealNotificationValue(
      eventId: string,
      kind: "title" | "lead",
      encrypted: string,
    ) {
      // Node WebCrypto implements the native/browser crypto boundary.
      return resealNotificationValue(
        webcrypto as unknown as CryptoProvider,
        currentKey,
        eventId,
        kind,
        encrypted,
      );
    }
  }
  const provider = new Provider();
  const client = new HttpClient({ baseURL: "http://api.test", retries: 0 });
  const batch: Schema<"RetainedContent">[] = [];
  for (const [index, kind] of kinds.entries()) {
    const context = contexts[index];
    if (!context) throw new Error("Missing test context");
    batch.push({
      kind,
      id: `row-${index}`,
      encryptionKeyVersion: 1,
      encryptedContent: JSON.stringify(
        await crypto.encryptJsonPayload(
          oldKey,
          { name: "Invented", futureSetting: { keep: [1, false, "value"] } },
          context,
        ),
      ),
    });
  }
  const get = spyOnRequests(client, "get").mockImplementation(async (path) => {
    const query = new URL(String(path), "http://api.test").searchParams;
    const afterKind = query.get("afterKind");
    const afterId = query.get("afterId") ?? "";
    const candidates = batch
      .filter(
        (row) =>
          parseEncryptedJsonPayload(row.encryptedContent)?.version === 1 ||
          row.encryptedContent.startsWith("v1."),
      )
      .sort(
        (a, b) =>
          traversalKinds.indexOf(a.kind) - traversalKinds.indexOf(b.kind) ||
          a.id.localeCompare(b.id),
      )
      .filter(
        (row) =>
          !afterKind ||
          traversalKinds.indexOf(row.kind) >
            traversalKinds.indexOf(
              afterKind as Schema<"RetainedContent">["kind"],
            ) ||
          (row.kind === afterKind && row.id > afterId),
      );
    const selected: Schema<"RetainedContent">[] = [];
    let bytes = 0;
    for (const row of candidates) {
      if (
        selected.length === 32 ||
        bytes + Buffer.byteLength(row.encryptedContent) > 524288
      )
        break;
      selected.push({ ...row });
      bytes += Buffer.byteLength(row.encryptedContent);
    }
    const last = selected.at(-1);
    return {
      accountKeyVersion: 2,
      counts: [],
      unmeasured: ["mailMessages"],
      batch: selected,
      nextCursor:
        selected.length < candidates.length && last
          ? { kind: last.kind, id: last.id }
          : null,
    } as never;
  });
  const put = spyOnRequests(client, "put").mockImplementation(
    async (_path, body) => {
      const request = body as Schema<"ResealRetainedContentRequest">;
      const row = batch.find((row) => row.id === request.id);
      if (!row || row.encryptedContent !== request.expectedEncryptedContent)
        throw new Error("conflict");
      row.encryptedContent =
        typeof request.encryptedContent === "string"
          ? request.encryptedContent
          : JSON.stringify(request.encryptedContent);
      return { success: true } as never;
    },
  );
  return {
    client,
    get,
    put,
    provider,
    batch,
    oldKey,
    currentKey,
    get progress() {
      return storedProgress;
    },
    setProgress: (value: string | null) => {
      storedProgress = value;
    },
    reUnlock: () => {
      unlock = {};
      active = true;
    },
    service: new CalendarApiService(client, provider),
    cancel: () => {
      active = false;
    },
  };
}

describe("retained content resealing", () => {
  it("moves every settings, name and Lists kind to the current root, preserving unknown JSON fields and their original AAD", async () => {
    const { service, batch, put, oldKey, currentKey } = await setup();
    await service.resealRetainedContent();
    expect(put).toHaveBeenCalledTimes(7);
    for (const [index, row] of batch.entries()) {
      const payload = parseEncryptedJsonPayload(row.encryptedContent);
      if (!payload) throw new Error("Missing payload");
      expect(payload.version).toBe(2);
      expect(row.encryptionKeyVersion).toBe(1);
      const context = contexts[index];
      expect(
        await crypto.decryptJsonPayload(currentKey, payload, context),
      ).toEqual({
        name: "Invented",
        futureSetting: { keep: [1, false, "value"] },
      });
      await expect(
        crypto.decryptJsonPayload(oldKey, payload, context),
      ).rejects.toThrow();
    }
    await service.resealRetainedContent();
    expect(put).toHaveBeenCalledTimes(7);
  });

  it("asks for nothing when the account never replaced its key", async () => {
    const { service, provider, get, put } = await setup();
    const retired = jest.spyOn(provider, "holdsRetiredKey").mockResolvedValue(false);
    await service.resealRetainedContent();
    expect(get).not.toHaveBeenCalled();
    retired.mockRestore();
    await service.resealRetainedContent();
    expect(put).toHaveBeenCalledTimes(7);
  });

  it("resumes after an offline failure without rewriting committed rows", async () => {
    const { service, put } = await setup();
    put.mockRejectedValueOnce(new Error("offline"));
    await service.resealRetainedContent();
    expect(put).toHaveBeenCalledTimes(7);
    await service.resealRetainedContent();
    expect(put).toHaveBeenCalledTimes(8);
    expect(
      (put.mock.calls[7]?.[1] as Schema<"ResealRetainedContentRequest">).id,
    ).toBe("row-0");
  });

  it("leaves unopenable content untouched and does not overwrite a concurrent edit", async () => {
    const { service, provider, batch, put } = await setup();
    const decrypt = jest.spyOn(provider, "decryptJson");
    const open = decrypt.getMockImplementation();
    decrypt.mockImplementation(async (value, aad) => {
      if (aad === "category-name:v1") return null;
      if (aad === "calendar-name:v1" && batch[0])
        batch[0].encryptedContent = "concurrent edit";
      return open ? open(value, aad) : null;
    });
    await service.resealRetainedContent();
    expect(put).toHaveBeenCalledTimes(6);
    expect(batch[0]?.encryptedContent).toBe("concurrent edit");
    expect(
      parseEncryptedJsonPayload(batch[1]?.encryptedContent ?? "")?.version,
    ).toBe(1);
  });

  it.each(["decrypt", "encrypt"])(
    "cancels after %s if the unlock instance changes",
    async (phase) => {
      const { service, provider, cancel, put } = await setup();
      const method = phase === "decrypt" ? "decryptJson" : "encryptJson";
      const original = provider[method].bind(provider);
      jest.spyOn(provider, method).mockImplementation(async (value, aad) => {
        const result = await original(value as never, aad);
        cancel();
        return result as never;
      });
      await service.resealRetainedContent();
      expect(put).not.toHaveBeenCalled();
    },
  );

  it("cancels when the API service replaces its provider during a read", async () => {
    const { service, get, put } = await setup();
    get.mockImplementationOnce(async () => {
      service.setE2eeProvider(new NoopE2eeProvider());
      return { accountKeyVersion: 2, batch: [] } as never;
    });
    await service.resealRetainedContent();
    expect(put).not.toHaveBeenCalled();
  });

  it("checks cancellation after async authentication headers and before issuing a write", async () => {
    const { provider, batch, cancel } = await setup();
    const fetch = jest.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ accountKeyVersion: 2, batch }), {
        headers: { "content-type": "application/json" },
      }),
    );
    let headersRead = 0;
    const client = new HttpClient({
      baseURL: "http://api.test",
      retries: 0,
      getHeaders: async () => {
        if (++headersRead === 2) cancel();
        return {};
      },
    });
    await new CalendarApiService(client, provider).resealRetainedContent();
    expect(fetch).toHaveBeenCalledTimes(1);
    fetch.mockRestore();
  });
});

it("opens both historical and resealed content from a fresh device restored through SR2", async () => {
  const { service, batch, currentKey } = await setup();
  const old = batch[0]?.encryptedContent;
  if (!old) throw new Error("Missing historical fixture");
  const { secret, recoveryKey } = await crypto.generateRecoveryKey();
  const envelope = await crypto.createRecoveryEnvelope(
    currentKey,
    await crypto.generateBlindIndexKey(),
    secret,
  );
  await service.resealRetainedContent();
  // A different module/device receives only the saved recovery kit and sealed keyring.
  const secondDevice = createE2eeModule(webcrypto as unknown as CryptoProvider);
  const recoveredSecret = await secondDevice.parseRecoveryKey(recoveryKey);
  if (!recoveredSecret) throw new Error("Invalid synthetic kit");
  const restored = await secondDevice.unwrapRecoveryEnvelope(
    recoveredSecret,
    envelope,
  );
  for (const raw of [old, batch[0]?.encryptedContent]) {
    const payload = raw ? parseEncryptedJsonPayload(raw) : null;
    if (!payload) throw new Error("Invalid synthetic content");
    expect(
      await secondDevice.decryptJsonPayload(
        restored.accountKey,
        payload,
        "calendar-name:v1",
      ),
    ).toEqual({
      name: "Invented",
      futureSetting: { keep: [1, false, "value"] },
    });
  }
});

it("does not retry a dispatched write after its unlock instance ends", async () => {
  const { provider, batch, cancel } = await setup();
  const fetch = jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ accountKeyVersion: 2, batch }), {
        headers: { "content-type": "application/json" },
      }),
    )
    .mockImplementationOnce(async () => {
      cancel();
      return new Response("{}", { status: 503 });
    });
  try {
    const client = new HttpClient({
      baseURL: "http://api.test",
      retries: 1,
      retryDelay: 1,
    });
    await new CalendarApiService(client, provider).resealRetainedContent();
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    fetch.mockRestore();
  }
});

it("sends typed ciphertext fields while keeping the expected stored envelope byte-for-byte", async () => {
  const { service, provider, batch, put } = await setup();
  const row = batch[0];
  if (!row) throw new Error("Missing retained row");
  row.encryptedContent = ` \n${row.encryptedContent}\t`;
  const expected = row.encryptedContent;
  const encrypt = provider.encryptJson.bind(provider);
  const sealed: string[] = [];
  jest.spyOn(provider, "encryptJson").mockImplementation(async (value, aad) => {
    const result = await encrypt(value, aad);
    sealed.push(result);
    return result;
  });
  await service.resealRetainedContent();
  const request = put.mock
    .calls[0]?.[1] as Schema<"ResealRetainedContentRequest">;
  const payload = sealed[0] ? parseEncryptedJsonPayload(sealed[0]) : null;
  expect(payload).not.toBeNull();
  expect(request.expectedEncryptedContent).toBe(expected);
  expect(request.encryptionKeyVersion).toBe(1);
  expect(request.encryptedContent).toEqual(payload);
  expect(request.encryptedContent.version).toBe(2);
  expect(row.encryptedContent).toBe(sealed[0]);
});

async function failedLeaders(count: number, atLimit = false) {
  const state = await setup();
  const readable = state.batch[0]!;
  readable.id = String(count).padStart(4, "0");
  const unavailable = await crypto.generateAccountKey();
  let bad = JSON.stringify(
    await crypto.encryptJsonPayload(
      unavailable,
      { name: "Invented" },
      "calendar-name:v1",
    ),
  );
  if (atLimit) bad += " ".repeat(65536 - Buffer.byteLength(bad));
  state.batch.splice(
    0,
    state.batch.length,
    ...Array.from({ length: count }, (_, index) => ({
      kind: "calendarName" as const,
      id: String(index).padStart(4, "0"),
      encryptionKeyVersion: 1,
      encryptedContent: bad,
    })),
    readable,
  );
  return { ...state, readable, bad, progressValue: () => state.progress };
}

it("passes 32 permanently unopenable leaders and retries them in later passes", async () => {
  const state = await failedLeaders(32);
  const failures = state.batch.slice(0, 32).map((row) => row.encryptedContent);
  await state.service.resealRetainedContent();
  expect(state.put).toHaveBeenCalledTimes(1);
  expect(state.get.mock.calls[1]?.[0]).toContain("afterId=0031");
  expect(state.batch.slice(0, 32).map((row) => row.encryptedContent)).toEqual(
    failures,
  );
  expect(
    await state.provider.decryptJson(
      state.progressValue()!,
      "retained-content-progress:v1",
    ),
  ).toEqual({ version: 1, cursor: null });
  const reads = jest.spyOn(state.provider, "decryptJson");
  await state.service.resealRetainedContent();
  expect(
    reads.mock.calls.filter((call) => call[1] === "calendar-name:v1"),
  ).toHaveLength(32);
  expect(state.put).toHaveBeenCalledTimes(1);
});

it("passes byte-budget failures into later names and kinds without touching unreadable settings", async () => {
  const state = await failedLeaders(9, true);
  const category = {
    kind: "categoryName" as const,
    id: "category",
    encryptionKeyVersion: 1,
    encryptedContent: JSON.stringify(
      await crypto.encryptJsonPayload(
        state.oldKey,
        { name: "Invented" },
        "category-name:v1",
      ),
    ),
  };
  const settings = {
    kind: "appSettings" as const,
    id: "settings",
    encryptionKeyVersion: 1,
    encryptedContent: state.bad,
  };
  state.batch.push(category, settings);
  await state.service.resealRetainedContent();
  expect(state.get).toHaveBeenCalledTimes(2);
  expect(state.get.mock.calls[1]?.[0]).toContain("afterId=0007");
  expect(state.put).toHaveBeenCalledTimes(2);
  expect(settings.encryptedContent).toBe(state.bad);
  expect(
    state.batch.slice(0, 9).every((row) => row.encryptedContent === state.bad),
  ).toBe(true);
});

it("bounds a startup to four pages and resumes encrypted progress on the next startup", async () => {
  const state = await failedLeaders(132);
  await state.service.resealRetainedContent();
  expect(state.get).toHaveBeenCalledTimes(4);
  expect(state.put).not.toHaveBeenCalled();
  const saved = state.progressValue();
  expect(saved).not.toBeNull();
  expect(parseEncryptedJsonPayload(saved!)?.version).toBe(2);
  expect(
    await state.provider.decryptJson(saved!, "retained-content-progress:v1"),
  ).toEqual({ version: 1, cursor: { kind: "calendarName", id: "0127" } });
  await state.service.resealRetainedContent();
  expect(state.get.mock.calls[4]?.[0]).toContain("afterId=0127");
  expect(state.put).toHaveBeenCalledTimes(1);
  expect(
    await state.provider.decryptJson(
      state.progressValue()!,
      "retained-content-progress:v1",
    ),
  ).toEqual({ version: 1, cursor: null });
});

it("resumes only after checkpointed attempts when a checkpoint is interrupted", async () => {
  const state = await failedLeaders(2);
  const save = state.provider.compareAndReplaceRetainedContentProgress.bind(
    state.provider,
  );
  let writes = 0;
  const checkpoint = jest
    .spyOn(state.provider, "compareAndReplaceRetainedContentProgress")
    .mockImplementation(async (...args) => {
      if (++writes === 2) throw new Error("interrupted");
      return save(...args);
    });
  await expect(state.service.resealRetainedContent()).rejects.toThrow(
    "interrupted",
  );
  expect(
    await state.provider.decryptJson(
      state.progressValue()!,
      "retained-content-progress:v1",
    ),
  ).toEqual({ version: 1, cursor: { kind: "calendarName", id: "0000" } });
  checkpoint.mockRestore();
  await state.service.resealRetainedContent();
  expect(state.get.mock.calls[1]?.[0]).toContain("afterId=0000");
  expect(state.put).toHaveBeenCalledTimes(1);
  expect(
    await state.provider.decryptJson(
      state.progressValue()!,
      "retained-content-progress:v1",
    ),
  ).toEqual({ version: 1, cursor: null });
});

it.each(["broken", "unopenable", "invalid cursor"])(
  "recovers %s progress without skipping content",
  async (kind) => {
    const state = await setup();
    const wrongKey = await crypto.generateAccountKey();
    state.setProgress(
      kind === "broken"
        ? "broken"
        : JSON.stringify(
            await crypto.encryptJsonPayload(
              kind === "unopenable" ? wrongKey : state.currentKey,
              { version: 1, cursor: { kind: "calendarName", id: "" } },
              "retained-content-progress:v1",
            ),
          ),
    );
    await state.service.resealRetainedContent();
    expect(state.get.mock.calls[0]?.[0]).toBe("/api/e2ee/retained-content");
    expect(state.put).toHaveBeenCalledTimes(7);
    expect(
      await state.provider.decryptJson(
        state.progress!,
        "retained-content-progress:v1",
      ),
    ).toEqual({ version: 1, cursor: null });
  },
);

function latch() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

it("deduplicates only a current unlock and an old finally cannot clear the new run", async () => {
  const state = await setup();
  const savingOld = latch();
  const releaseOld = latch();
  const readingNew = latch();
  const releaseNew = latch();
  const save = state.provider.compareAndReplaceRetainedContentProgress.bind(
    state.provider,
  );
  jest
    .spyOn(state.provider, "compareAndReplaceRetainedContentProgress")
    .mockImplementationOnce(async (...args) => {
      savingOld.release();
      await releaseOld.promise;
      return save(...args);
    });
  const old = state.service.resealRetainedContent();
  await savingOld.promise;
  state.reUnlock();
  const read = state.get.getMockImplementation()!;
  state.get.mockImplementationOnce(async (...args) => {
    readingNew.release();
    await releaseNew.promise;
    return read(...args);
  });
  const current = state.service.resealRetainedContent();
  await readingNew.promise;
  releaseOld.release();
  await old;
  const joined = state.service.resealRetainedContent();
  await Promise.resolve();
  releaseNew.release();
  await Promise.all([current, joined]);
  expect(state.get).toHaveBeenCalledTimes(2);
  expect(state.put).toHaveBeenCalledTimes(7);
  expect(
    await state.provider.decryptJson(
      state.progress!,
      "retained-content-progress:v1",
    ),
  ).toEqual({ version: 1, cursor: null });
});

it("uses a fresh reset ciphertext so a delayed absence-based worker cannot overwrite a later pass", async () => {
  const state = await setup();
  const pending = latch();
  const release = latch();
  const save = state.provider.compareAndReplaceRetainedContentProgress.bind(
    state.provider,
  );
  jest
    .spyOn(state.provider, "compareAndReplaceRetainedContentProgress")
    .mockImplementationOnce(async (...args) => {
      expect(args[0]).toBeNull();
      pending.release();
      await release.promise;
      return save(...args);
    });
  const delayed = state.service.resealRetainedContent();
  await pending.promise;
  await new CalendarApiService(
    state.client,
    state.provider,
  ).resealRetainedContent();
  const reset = state.progress;
  expect(
    await state.provider.decryptJson(reset!, "retained-content-progress:v1"),
  ).toEqual({ version: 1, cursor: null });
  release.release();
  await delayed;
  expect(state.progress).toBe(reset);
  await state.service.resealRetainedContent();
  expect(state.progress).not.toBe(reset);
  expect(state.put).toHaveBeenCalledTimes(7);
});

it("stops at the pass byte budget and resumes before any unattempted large row", async () => {
  const state = await failedLeaders(40, true);
  await state.service.resealRetainedContent();
  expect(state.get).toHaveBeenCalledTimes(4);
  expect(state.put).not.toHaveBeenCalled();
  expect(
    await state.provider.decryptJson(
      state.progressValue()!,
      "retained-content-progress:v1",
    ),
  ).toEqual({ version: 1, cursor: { kind: "calendarName", id: "0031" } });
  await state.service.resealRetainedContent();
  expect(state.get.mock.calls[4]?.[0]).toContain("afterId=0031");
  expect(state.put).toHaveBeenCalledTimes(1);
  expect(
    state.batch.slice(0, 40).every((row) => row.encryptedContent === state.bad),
  ).toBe(true);
});

it("reseals feeds and trashed event JSON using original row AAD and preserving all fields", async () => {
  const state = await setup();
  state.batch.splice(0);
  for (const [kind, id, eventId, version, context] of [
    ["subscriptionUrl", "feed", undefined, 1, "subscription-url:v2:feed"],
    ["subscriptionUrl", "unbound-feed", undefined, 1, "subscription-url:v1"],
    ["trashEvent", "trash:event", "event", 2, "event-content:v2:event"],
  ] as const) {
    state.batch.push({
      kind,
      id,
      eventId,
      encryptionKeyVersion: version,
      encryptedContent: JSON.stringify(
        await crypto.encryptJsonPayload(
          state.oldKey,
          { url: "https://example.com/feed.ics", future: { retained: true } },
          context,
        ),
      ),
    });
  }
  await state.service.resealRetainedContent();
  expect(state.put).toHaveBeenCalledTimes(3);
  for (const row of state.batch) {
    const context =
      row.id === "feed"
        ? "subscription-url:v2:feed"
        : row.id === "unbound-feed"
          ? "subscription-url:v1"
          : "event-content:v2:event";
    const payload = parseEncryptedJsonPayload(row.encryptedContent);
    if (!payload) throw new Error("Missing payload");
    expect(payload.version).toBe(2);
    await expect(
      crypto.decryptJsonPayload(state.currentKey, payload, context),
    ).resolves.toEqual({
      url: "https://example.com/feed.ics",
      future: { retained: true },
    });
    await expect(
      crypto.decryptJsonPayload(state.oldKey, payload, context),
    ).rejects.toThrow();
  }
});

it("leaves unbound feeds alone after binding and refuses missing original trash IDs", async () => {
  const state = await setup();
  state.batch.splice(
    0,
    state.batch.length,
    {
      kind: "subscriptionUrl",
      id: "feed",
      encryptionKeyVersion: 1,
      encryptedContent: JSON.stringify(
        await crypto.encryptJsonPayload(
          state.oldKey,
          { url: "https://example.com/feed.ics" },
          "subscription-url:v1",
        ),
      ),
    },
    {
      kind: "trashEvent",
      id: "trash:event",
      encryptionKeyVersion: 2,
      encryptedContent: JSON.stringify(
        await crypto.encryptJsonPayload(
          state.oldKey,
          { title: "Invented" },
          "event-content:v2:event",
        ),
      ),
    },
  );
  jest.spyOn(state.provider, "refusesUnboundContent").mockResolvedValue(true);
  await state.service.resealRetainedContent();
  expect(state.put).not.toHaveBeenCalled();
});

it("authenticates and reseals live and trashed reminders without rewriting current wires", async () => {
  const state = await setup();
  state.batch.splice(0);
  // Node's Crypto signatures are narrower than the shared platform interface.
  const providerCrypto = webcrypto as unknown as CryptoProvider;
  const oldNotificationKey = await importNotificationKey(
    providerCrypto,
    await deriveNotificationKeyBytes(providerCrypto, state.oldKey),
  );
  const newNotificationKey = await importNotificationKey(
    providerCrypto,
    await deriveNotificationKeyBytes(providerCrypto, state.currentKey),
  );
  for (const kind of ["reminderLead", "trashReminderLead"] as const) {
    state.batch.push({
      kind,
      id: kind,
      eventId: "event",
      encryptionKeyVersion: 1,
      encryptedContent: await encryptNotificationLead(
        providerCrypto,
        oldNotificationKey,
        "event",
        17,
      ),
    });
  }
  state.batch.push({
    kind: "reminderLead",
    id: "current",
    eventId: "event",
    encryptionKeyVersion: 1,
    encryptedContent: await encryptNotificationLead(
      providerCrypto,
      newNotificationKey,
      "event",
      0,
    ),
  });
  const original = state.batch[2]?.encryptedContent;
  await state.service.resealRetainedContent();
  expect(state.put).toHaveBeenCalledTimes(2);
  for (const row of state.batch.slice(0, 2)) {
    await expect(
      decryptNotificationLead(
        providerCrypto,
        newNotificationKey,
        "event",
        row.encryptedContent,
      ),
    ).resolves.toBe(17);
    await expect(
      decryptNotificationLead(
        providerCrypto,
        oldNotificationKey,
        "event",
        row.encryptedContent,
      ),
    ).rejects.toThrow();
  }
  expect(state.batch[2]?.encryptedContent).toBe(original);
  await state.service.resealRetainedContent();
  expect(state.put).toHaveBeenCalledTimes(2);
});

it("cancels a reminder write after the unlock changes during crypto", async () => {
  const state = await setup();
  state.batch.splice(0, state.batch.length, {
    kind: "reminderTitle",
    id: "schedule",
    eventId: "event",
    encryptionKeyVersion: 1,
    encryptedContent: "v1.fixture.ciphertext",
  });
  jest
    .spyOn(state.provider, "resealNotificationValue")
    .mockImplementation(async () => {
      state.cancel();
      return "v1.new.ciphertext";
    });
  await state.service.resealRetainedContent();
  expect(state.put).not.toHaveBeenCalled();
});

it("counts reminders by opening them and never writes or clears one no key opens", async () => {
  const state = await setup();
  const noteKey = async (root: CryptoKey) =>
    importNotificationKey(
      webcrypto as unknown as CryptoProvider,
      await deriveNotificationKeyBytes(
        webcrypto as unknown as CryptoProvider,
        root,
      ),
    );
  const roots = [
    state.oldKey,
    state.currentKey,
    await crypto.generateAccountKey(),
  ];
  const reminders: Schema<"RetainedContent">[] = await Promise.all(
    roots.map(async (root, index) => ({
      kind: "reminderLead",
      id: `lead-${index}`,
      eventId: "event",
      encryptionKeyVersion: 1,
      encryptedContent: await encryptNotificationLead(
        webcrypto as unknown as CryptoProvider,
        await noteKey(root),
        "event",
        17,
      ),
    })),
  );
  const page = (
    accountKeyVersion: number,
    batch: Schema<"RetainedContent">[],
    nextCursor: Schema<"RetainedContentCursor"> | null,
  ) =>
    ({
      accountKeyVersion,
      counts: [
        { kind: "calendarName", total: 4, generationOne: 1, unclassified: 1 },
        { kind: "reminderLead", total: 3, generationOne: 0, unclassified: 3 },
        { kind: "storedReminders", total: 3, generationOne: 0, unclassified: 3 },
      ],
      batch,
      nextCursor,
    }) as never;
  const count = () =>
    state.service.countAccountKeyUse(new AbortController().signal);
  state.get
    .mockResolvedValueOnce(
      page(2, reminders.slice(0, 2), { kind: "reminderLead", id: "lead-1" }),
    )
    .mockResolvedValueOnce(page(2, reminders.slice(2), null));

  expect(await count()).toEqual({ total: 7, older: 2, unknown: 2 });
  expect(state.get.mock.calls.at(-1)?.[0]).toContain("afterId=lead-1");

  // Reminders added between two pages open here, which says nothing about the name and the reminder that do not.
  const added = reminders.slice(1, 2).flatMap((reminder) => [
    { ...reminder, id: "lead-added-1" },
    { ...reminder, id: "lead-added-2" },
  ]);
  state.get
    .mockResolvedValueOnce(
      page(2, reminders, { kind: "reminderLead", id: "lead-2" }),
    )
    .mockResolvedValueOnce(page(2, added, null));
  expect(await count()).toEqual({ total: 7, older: 2, unknown: 2 });

  // One that was read moves to the trash while an unread one comes back, so the totals look the same.
  const [, opens] = reminders;
  if (!opens) throw new Error("Missing reminder");
  state.get
    .mockResolvedValueOnce(
      page(2, reminders.slice(0, 2), { kind: "reminderLead", id: "lead-1" }),
    )
    .mockResolvedValueOnce(
      page(2, [{ ...opens, kind: "trashReminderLead", id: "trash:lead-1" }], null),
    );
  expect(await count()).toEqual({ total: 7, older: 2, unknown: 2 });

  // One no key opens is still one when it moves.
  const [, , closed] = reminders;
  if (!closed) throw new Error("Missing reminder");
  state.get
    .mockResolvedValueOnce(
      page(2, reminders, { kind: "reminderLead", id: "lead-2" }),
    )
    .mockResolvedValueOnce(
      page(2, [{ ...closed, kind: "trashReminderLead", id: "trash:lead-2" }], null),
    );
  expect(await count()).toEqual({ total: 7, older: 2, unknown: 2 });

  state.get.mockResolvedValueOnce(page(1, [], null));
  expect(await count()).toEqual({ total: 7, older: 0, unknown: 0 });
  expect(state.put).not.toHaveBeenCalled();

  state.get.mockImplementationOnce(async () => {
    state.cancel();
    return page(2, [], null);
  });
  await expect(count()).rejects.toThrow("Encryption session changed.");
});
