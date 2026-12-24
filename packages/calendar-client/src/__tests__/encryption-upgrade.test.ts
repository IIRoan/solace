import { accountWithHistory } from "../../../e2ee/src/__tests__/account-key-fixture";
import { describe, expect, it, jest } from "@jest/globals";
import { webcrypto } from "node:crypto";
import type {
  CalendarEvent,
  UpdateSubscriptionRequest,
} from "@workspace/calendar-core";
import { eventContentAad } from "@workspace/calendar-core/content-encryption";
import {
  NoopE2eeProvider,
  withDecryptedEventContent,
  createE2eeModule,
  parseEncryptedJsonPayload,
  type CryptoProvider,
} from "@workspace/e2ee";

import { CalendarApiService } from "../calendar-api-service";
import {
  upgradeStoredEncryption,
} from "../encryption-upgrade";
import { HttpClient } from "../http-client";
import { spyOnRequests } from "./spy-on-requests";

class SealingProvider extends NoopE2eeProvider {
  async captureSessionGuard() {
    return () => true;
  }
  async hasActiveSession() {
    return true;
  }
  async hydrateEncryptedEvent(event: CalendarEvent) {
    const content = String(event.encryptedContent ?? "");
    if (!content.startsWith("sealed:")) {
      if (event.encryptionState === "encrypted") throw new Error("cannot open");
      return event;
    }
    return withDecryptedEventContent(
      event,
      JSON.parse(content.slice("sealed:".length)),
    );
  }
  async decryptJson(encrypted: string) {
    return encrypted.startsWith("sealed:") ? JSON.parse(encrypted.slice("sealed:".length)) : null;
  }
  async encryptJson(value: unknown) {
    return `sealed:${JSON.stringify(value)}`;
  }
  async encryptNotificationLead(eventId: string, minutesBefore: number) {
    return `lead:${eventId}:${minutesBefore}`;
  }
  async encryptNotificationTitle(eventId: string, title: string) {
    return `title:${eventId}:${title}`;
  }
}

const event = (
  id: string,
  encryptedContent: string,
  color: string | null = null,
) => ({
  id,
  title: "",
  encryptedContent,
  encryptionState: "encrypted",
  color,
  calendarId: "cal-1",
  userId: "user-1",
  start: "2099-03-02T09:00:00.000Z",
  end: "2099-03-02T10:00:00.000Z",
});

function setup(
  events: Record<string, ReturnType<typeof event>>,
  reminders: { minutesBefore: number; isSent: boolean }[] = [],
) {
  const client = new HttpClient({ baseURL: "https://api.test", retries: 0 });
  spyOnRequests(client, "get").mockImplementation(async (path: string) => {
    const id = decodeURIComponent(path.split("/").pop() ?? "");
    if (path.startsWith("/api/notifications/event/")) {
      return {
        success: true,
        data: {
          eventId: id,
          count: reminders.length,
          notifications: reminders,
        },
      } as never;
    }
    return events[id] as never;
  });
  const post = spyOnRequests(client, "post").mockResolvedValue({} as never);
  const put = spyOnRequests(client, "put")
    .mockResolvedValue({ updated: 1 } as never);
  const provider = new SealingProvider();
  return {
    post,
    put,
    provider,
    service: new CalendarApiService(client, provider),
  };
}

describe("resealEventAttributes", () => {
  it("moves already bound historical content to the independent current key without changing the event", async () => {
    // Node's WebCrypto implements the provider; only its DOM-shaped declarations differ.
    const e2ee = createE2eeModule(webcrypto as unknown as CryptoProvider);
    const retired = await e2ee.generateAccountKey();
    const keys = {
      accountKey: await accountWithHistory(e2ee, retired),
      blindIndexKey: await e2ee.generateBlindIndexKey(),
    };
    const id = "a".repeat(32);
    const aad = eventContentAad(2, id);
    const oldPayload = await e2ee.encryptJsonPayload(
      retired,
      {
        title: " Synthetic historical event ",
        color: "green",
        description: null,
        futureField: { keep: [1, false, "Synthetic"] },
      },
      aad,
    );
    const original = JSON.stringify(oldPayload);
    const stored = { ...event(id, original), encryptionKeyVersion: 2 };
    class MigratedProvider extends NoopE2eeProvider {
      async captureSessionGuard() {
        return () => true;
      }
      async hasActiveSession() {
        return true;
      }
      async decryptJson(encrypted: string, context: string) {
        const payload = parseEncryptedJsonPayload(encrypted);
        return payload && e2ee.decryptJsonPayload(keys.accountKey, payload, context);
      }
      async encryptJson(value: unknown, context: string) {
        return JSON.stringify(await e2ee.encryptJsonPayload(keys.accountKey, value, context));
      }
    }
    const client = new HttpClient({
      baseURL: "https://api.example.test",
      retries: 0,
    });
    spyOnRequests(client, "get").mockResolvedValue(stored as never);
    const post = spyOnRequests(client, "post").mockResolvedValue({} as never);
    const service = new CalendarApiService(client, new MigratedProvider());
    await expect(service.resealEventAttributes(id)).resolves.toBe(true);
    const body = post.mock.calls[0]?.[1];
    if (
      !body ||
      typeof body !== "object" ||
      !("encryptedContent" in body) ||
      typeof body.encryptedContent !== "string"
    )
      throw new Error("Missing encrypted replacement");
    const currentPayload = parseEncryptedJsonPayload(body.encryptedContent);
    if (!currentPayload) throw new Error("Invalid encrypted replacement");
    expect(currentPayload.version).toBe(2);
    expect(body).toMatchObject({
      expectedEncryptedContent: original,
      encryptionKeyVersion: 2,
    });
    expect(body).not.toHaveProperty("title");
    expect(body).not.toHaveProperty("start");
    expect(body).not.toHaveProperty("end");
    await expect(
      e2ee.decryptJsonPayload(keys.accountKey, currentPayload, aad),
    ).resolves.toEqual({
      title: " Synthetic historical event ",
      color: "green",
      description: null,
      futureField: { keep: [1, false, "Synthetic"] },
    });
    await expect(
      e2ee.decryptJsonPayload(retired, { ...currentPayload, version: 1 }, aad),
    ).rejects.toThrow();
  });

  it("moves the readable colour into new ciphertext, over the ciphertext it read", async () => {
    const stored = `sealed:${JSON.stringify({ title: "Gym", description: "Legs" })}`;
    const { post, service } = setup({ a: event("a", stored, "green") });

    await expect(service.resealEventAttributes("a")).resolves.toBe(true);

    expect(post).toHaveBeenCalledWith("/api/events/a/seal-encryption", {
      encryptedContent: `sealed:${JSON.stringify({ title: "Gym", description: "Legs", color: "green" })}`,
      encryptionKeyVersion: 2,
      expectedEncryptedContent: stored,
    }, { isCurrent: expect.any(Function) });
  });

  it("leaves an event it cannot open alone", async () => {
    const { post, service } = setup({ a: event("a", "unreadable", "green") });

    await expect(service.resealEventAttributes("a")).resolves.toBe(false);
    expect(post).not.toHaveBeenCalled();
  });

  it("never binds unbound content once this device refuses it", async () => {
    const { post, service, provider } = setup({
      a: event("a", `sealed:${JSON.stringify({ title: "Planted" })}`),
    });
    jest.spyOn(provider, "refusesUnboundContent").mockResolvedValue(true);

    await expect(service.resealEventAttributes("a")).resolves.toBe(false);
    expect(post).not.toHaveBeenCalled();
  });
});

describe("sealPendingReminders", () => {
  it("seals the title and the leads of unsent reminders only", async () => {
    const { put, service } = setup(
      { a: event("a", `sealed:${JSON.stringify({ title: "Gym" })}`) },
      [
        { minutesBefore: 15, isSent: false },
        { minutesBefore: 60, isSent: true },
        { minutesBefore: 15, isSent: false },
      ],
    );

    await expect(service.sealPendingReminders("a")).resolves.toBe(true);

    expect(put).toHaveBeenCalledWith("/api/notifications/event/a/sealed", {
      leads: [{ minutesBefore: 15, encryptedLead: "lead:a:15" }],
      encryptedDisplayTitle: "title:a:Gym",
    });
  });
});

describe("upgradeStoredEncryption", () => {
  function fakeApi(report: {
    unboundSubscriptionUrls?: Array<{ id: string; url: string }>;
    eventsWithReadableAttributes?: string[];
    eventsWithUnsealedReminders?: string[];
    eventsWithUnboundContent?: string[];
    eventsWithRetiredAccountKey?: string[];
    trashWithUnboundContent?: number;
    readableInvitations?: number;
    unsealedSettings?: boolean;
    subscriptionsWithReadableNames?: string[];
    subscriptionsWithReadableUrls?: string[];
  }) {
    const session = { current: true };
    return {
      session,
      captureSessionGuard: jest.fn(async () => () => session.current),
      resealRetainedContent: jest.fn(async () => undefined),
      getEncryptionUpgrades: jest.fn(async () => ({
        eventsWithReadableAttributes: [],
        eventsWithUnsealedReminders: [],
        eventsWithUnboundContent: [],
        eventsWithRetiredAccountKey: [],
        trashWithUnboundContent: 0,
        readableInvitations: 0,
        unsealedSettings: false,
        subscriptionsWithReadableNames: [],
        subscriptionsWithReadableUrls: [],
        ...report,
      })),
      getUnboundSubscriptionUrls: jest.fn(async () =>
        (report.unboundSubscriptionUrls ?? []).map((record) => ({
          ...record,
          encryptedUrl: `original:${record.id}`,
          isCurrent: () => true,
        })),
      ),
      bindSubscriptionUrl: jest.fn(
        async (
          _record: Awaited<
            ReturnType<CalendarApiService["getUnboundSubscriptionUrls"]>
          >[number],
        ) => undefined,
      ),
      ensureSealedUserSettings: jest.fn(async () => true),
      getEventSearchCorpus: jest.fn(async () => ({
        events: [],
        total: 0,
        nextOffset: null,
      })),
      sealImportedInvitationIfNeeded: jest.fn(async (e: CalendarEvent) => e),
      resealEventAttributes: jest.fn(async (id: string) => {
        if (id === "broken") throw new Error("offline");
        return true;
      }),
      sealPendingReminders: jest.fn(async () => true),
      markEventContentBound: jest.fn(async (_isCurrent: () => boolean) => undefined),
      getSubscriptions: jest.fn(
        async () =>
          [
            {
              id: "s1",
              name: " Therapy practice ",
              nameRevision: "original-revision",
              url: " https://example.com/private.ics ",
            },
            {
              id: "s2",
              name: "",
              url: "sealed:s2",
              encryptedUrl: "sealed-url",
            },
          ] as never,
      ),
      updateSubscription: jest.fn(
        async (_id: string, _request: UpdateSubscriptionRequest) =>
          ({}) as never,
      ),
    };
  }

  it("does nothing beyond asking when the account is up to date", async () => {
    const api = fakeApi({});

    await expect(upgradeStoredEncryption(api)).resolves.toBe(false);

    expect(api.ensureSealedUserSettings).not.toHaveBeenCalled();
    expect(api.getEventSearchCorpus).not.toHaveBeenCalled();
    expect(api.resealEventAttributes).not.toHaveBeenCalled();
    expect(api.sealPendingReminders).not.toHaveBeenCalled();
    expect(api.getSubscriptions).not.toHaveBeenCalled();
    expect(api.markEventContentBound).toHaveBeenCalledTimes(1);
  });

  it("re-seals retired-key events once even when their content is already bound", async () => {
    const api = fakeApi({
      eventsWithRetiredAccountKey: ["historical", "overlap"],
      eventsWithUnboundContent: ["overlap"],
    });
    await upgradeStoredEncryption(api);
    expect(api.resealEventAttributes.mock.calls.map(([id]) => id)).toEqual([
      "overlap",
      "historical",
    ]);
  });

  it("binds unbound events once each, and marks the account only when none are left", async () => {
    const api = fakeApi({
      eventsWithReadableAttributes: ["a", "b"],
      eventsWithUnboundContent: ["b", "c"],
    });

    await upgradeStoredEncryption(api);

    expect(api.resealEventAttributes.mock.calls.map(([id]) => id)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(api.markEventContentBound).not.toHaveBeenCalled();
  });

  it("never marks the account that signed in while the previous one's report was worked through", async () => {
    const api = fakeApi({
      eventsWithRetiredAccountKey: ["a", "b", "c", "d", "e"],
      eventsWithUnsealedReminders: ["r"],
      subscriptionsWithReadableNames: ["s1"],
      subscriptionsWithReadableUrls: ["s1"],
    });
    api.resealEventAttributes.mockImplementation(async () => {
      api.session.current = false;
      return false;
    });

    await upgradeStoredEncryption(api);

    expect(api.markEventContentBound).not.toHaveBeenCalled();
    // The batch under way is all that still ran; nothing asks the new account for the old one's rows.
    expect(api.resealEventAttributes).toHaveBeenCalledTimes(4);
    for (const later of [
      api.getUnboundSubscriptionUrls,
      api.sealPendingReminders,
      api.getSubscriptions,
      api.resealRetainedContent,
    ])
      expect(later).not.toHaveBeenCalled();
  });

  it("keeps the account unmarked while the trash still holds unbound events a restore would bring back", async () => {
    const api = fakeApi({ trashWithUnboundContent: 1 });

    await upgradeStoredEncryption(api);

    expect(api.markEventContentBound).not.toHaveBeenCalled();
  });

  it("binds feed URLs sealed before binding, and marks the account only once all are bound", async () => {
    const api = fakeApi({
      unboundSubscriptionUrls: [
        { id: "s2", url: "https://example.com/s2.ics" },
        { id: "s3", url: "https://example.com/s3.ics" },
      ],
    });
    api.bindSubscriptionUrl.mockImplementation(async ({ id }) => {
      if (id === "s3") throw new Error("Conflict");
    });

    await upgradeStoredEncryption(api);

    expect(
      api.bindSubscriptionUrl.mock.calls.map(([record]) => record.id),
    ).toEqual(["s2", "s3"]);
    expect(api.updateSubscription).not.toHaveBeenCalled();
    expect(api.markEventContentBound).not.toHaveBeenCalled();
  });

  it("seals readable feed names by renaming each feed to its own name", async () => {
    const api = fakeApi({
      subscriptionsWithReadableNames: ["s1", "s2", "gone"],
    });

    await upgradeStoredEncryption(api);

    expect(api.getSubscriptions).toHaveBeenCalledTimes(1);
    expect(api.updateSubscription.mock.calls).toEqual([
      [
        "s1",
        {
          name: "Therapy practice",
          expectedNameRevision: "original-revision",
        },
      ],
    ]);
  });

  it("seals readable feed URLs by saving each feed's own URL, and skips sealed ones", async () => {
    const api = fakeApi({
      subscriptionsWithReadableUrls: ["s1", "s2", "gone"],
    });

    await upgradeStoredEncryption(api);

    expect(api.updateSubscription.mock.calls).toEqual([
      [
        "s1",
        {
          url: "https://example.com/private.ics",
          expectedNameRevision: "original-revision",
        },
      ],
    ]);
  });

  it("skips readable URLs without a revision and preserves a concurrently edited URL on conflict", async () => {
    const api = fakeApi({ subscriptionsWithReadableUrls: ["s1"] });
    api.getSubscriptions.mockResolvedValueOnce([
      { id: "s1", url: "https://example.com/old.ics" },
    ] as never);
    await upgradeStoredEncryption(api);
    expect(api.updateSubscription).not.toHaveBeenCalled();
    let storedUrl = "https://example.com/new.ics";
    api.updateSubscription.mockImplementation(async (_id, request) => {
      if (request.expectedNameRevision !== "new-revision")
        throw new Error("Conflict");
      storedUrl = request.url ?? storedUrl;
      return {} as never;
    });
    await upgradeStoredEncryption(api);
    expect(api.updateSubscription).toHaveBeenCalledWith("s1", {
      url: "https://example.com/private.ics",
      expectedNameRevision: "original-revision",
    });
    expect(storedUrl).toBe("https://example.com/new.ics");
  });

  it("keeps a newer rename when the subscription changes after the sweep reads it", async () => {
    const api = fakeApi({ subscriptionsWithReadableNames: ["s1"] });
    let storedName = "New user name";
    api.updateSubscription.mockImplementation(async (_id, request) => {
      if (
        request.expectedNameRevision &&
        request.expectedNameRevision !== "new-revision"
      )
        throw new Error("Conflict");
      storedName = request.name ?? storedName;
      return {} as never;
    });

    await upgradeStoredEncryption(api);

    expect(storedName).toBe("New user name");
  });

  it("leaves names alone when an older server supplies no revision", async () => {
    const api = fakeApi({ subscriptionsWithReadableNames: ["s1"] });
    api.getSubscriptions.mockResolvedValue([
      { id: "s1", name: "Old name" },
    ] as never);

    await upgradeStoredEncryption(api);

    expect(api.updateSubscription).not.toHaveBeenCalled();
  });

  it("runs each reported fix, and one failure does not stop the rest", async () => {
    const api = fakeApi({
      eventsWithReadableAttributes: ["a", "broken", "c", "d", "e"],
      eventsWithUnsealedReminders: ["r"],
      readableInvitations: 2,
      unsealedSettings: true,
    });

    await expect(upgradeStoredEncryption(api)).resolves.toBe(true);

    expect(api.resealEventAttributes.mock.calls.map(([id]) => id)).toEqual([
      "a",
      "broken",
      "c",
      "d",
      "e",
    ]);
    expect(api.sealPendingReminders).toHaveBeenCalledWith("r");
    expect(api.getEventSearchCorpus).toHaveBeenCalledWith(
      expect.objectContaining({ readableInvitations: true }),
      undefined,
    );
  });
});
