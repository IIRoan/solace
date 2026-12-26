import { describe, expect, it, jest } from "@jest/globals";
import { NoopE2eeProvider } from "@workspace/e2ee";
import {
  subscriptionUrlAad,
  UNBOUND_SUBSCRIPTION_URL_AAD,
} from "@workspace/calendar-core";

import { CalendarApiService } from "../calendar-api-service";
import { HttpClient } from "../http-client";
import { spyOnRequests } from "./spy-on-requests";

class UrlSealingProvider extends NoopE2eeProvider {
  bound = false;
  generation = 0;
  async captureSessionGuard() {
    const generation = this.generation;
    return () => this.generation === generation;
  }
  async hasActiveSession() {
    return true;
  }
  async refusesUnboundContent() {
    return this.bound;
  }
  async attachCalendarEncryptionShadow<T>(request: T) {
    return {
      encryptedName: "sealed-name",
      encryptionKeyVersion: 1,
      ...request,
      name: undefined,
    } as never;
  }
  async encryptJson(value: unknown, aad: string) {
    return `${aad}|${JSON.stringify(value)}`;
  }
  async decryptJson(encrypted: string, aad: string) {
    const [sealedAad, json] = encrypted.split("|");
    if (sealedAad !== aad || !json) throw new Error("does not open");
    return JSON.parse(json) as unknown;
  }
}

const now = Date.parse("2026-11-14T12:00:00.000Z");

function feed(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: "",
    url: `sealed:${id}`,
    encryptedUrl: `${subscriptionUrlAad(id)}|${JSON.stringify({ url: `https://example.com/${id}.ics` })}`,
    isActive: true,
    syncIntervalMinutes: 15,
    lastSyncAt: "2026-11-14T11:00:00.000Z",
    lastSyncStatus: "success",
    calendar: {
      id: `cal-${id}`,
      name: "",
      encryptedName: null,
      kind: "subscribed",
    },
    ...overrides,
  };
}

function setup(subscriptions: ReturnType<typeof feed>[]) {
  const client = new HttpClient({ baseURL: "https://api.test", retries: 0 });
  spyOnRequests(client, "get").mockResolvedValue(subscriptions as never);
  const post = spyOnRequests(client, "post")
    .mockImplementation(
      async (path: string, body?: unknown) =>
        (path === "/api/subscriptions"
          ? feed((body as { id: string }).id)
          : path === "/api/subscriptions/broken/sync"
            ? Promise.reject(new Error("feed down"))
            : {
                status: "success",
                eventsAdded: 2,
                eventsUpdated: 1,
                eventsDeleted: 1,
              }) as never,
    );
  const put = spyOnRequests(client, "put").mockResolvedValue(feed("s1") as never);
  const provider = new UrlSealingProvider();
  return {
    post,
    put,
    provider,
    service: new CalendarApiService(client, provider),
  };
}

describe("sealed feed URLs", () => {
  it("opens sealed URLs for the UI", async () => {
    const { service } = setup([feed("s1")]);

    const [subscription] = await service.getSubscriptions();

    expect(subscription?.url).toBe("https://example.com/s1.ics");
  });

  it("creates a feed under its own id with its URL sealed to it, and refuses one already in the decrypted list", async () => {
    const { post, service } = setup([feed("s1")]);

    const created = await service.createSubscription({
      name: "Team",
      url: "https://example.com/team.ics",
    });

    const id = (post.mock.calls[0]?.[1] as { id: string }).id;
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(post).toHaveBeenCalledWith(
      "/api/subscriptions",
      expect.objectContaining({
        id,
        url: "https://example.com/team.ics",
        encryptedUrl: `${subscriptionUrlAad(id)}|${JSON.stringify({ url: "https://example.com/team.ics" })}`,
      }),
    );
    expect(created.url).toBe(`https://example.com/${id}.ics`);
    await expect(
      service.createSubscription({
        name: "Again",
        url: " https://example.com/s1.ics ",
      }),
    ).rejects.toMatchObject({
      message: "You are already subscribed to this calendar URL",
    });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("seals a URL an update carries instead of sending it readable", async () => {
    const { put, service } = setup([]);

    await service.updateSubscription("s1", {
      url: "https://example.com/s1.ics",
    });

    expect(put).toHaveBeenCalledWith("/api/subscriptions/s1", {
      encryptedUrl: `${subscriptionUrlAad("s1")}|${JSON.stringify({ url: "https://example.com/s1.ics" })}`,
    });
  });

  it("never opens a URL sealed to another feed", async () => {
    const { service } = setup([
      feed("s2", { encryptedUrl: feed("s1").encryptedUrl }),
    ]);

    const [subscription] = await service.getSubscriptions();

    expect(subscription?.url).toBe("sealed:s2");
  });

  it("opens a URL sealed before binding and lists it for binding, until this device refuses unbound content", async () => {
    const legacy = feed("old", {
      encryptedUrl: `${UNBOUND_SUBSCRIPTION_URL_AAD}|${JSON.stringify({ url: "https://example.com/old.ics" })}`,
    });
    const { provider, service } = setup([legacy, feed("s1")]);

    expect((await service.getSubscriptions())[0]?.url).toBe(
      "https://example.com/old.ics",
    );
    await expect(service.getUnboundSubscriptionUrls()).resolves.toEqual([
      {
        id: "old",
        url: "https://example.com/old.ics",
        encryptedUrl: legacy.encryptedUrl,
        isCurrent: expect.any(Function),
      },
    ]);

    provider.bound = true;
    expect((await service.getSubscriptions())[0]?.url).toBe("sealed:old");
    await expect(service.getUnboundSubscriptionUrls()).resolves.toEqual([]);
  });

  it("binds exact captured ciphertext with CAS and preserves unknown decrypted JSON", async () => {
    const content = {
      url: "https://example.com/old.ics",
      future: { unchanged: [1, "two"] },
    };
    const legacy = feed("old", {
      encryptedUrl: `${UNBOUND_SUBSCRIPTION_URL_AAD}|${JSON.stringify(content)}`,
    });
    const { provider, service, put } = setup([legacy]);
    const [record] = await service.getUnboundSubscriptionUrls();
    if (!record) throw new Error("Missing unbound feed");
    const encryptedContent = {
      version: 2,
      algorithm: "AES-GCM",
      iv: "iv",
      ciphertext: "ciphertext",
    };
    const encrypt = jest
      .spyOn(provider, "encryptJson")
      .mockResolvedValue(JSON.stringify(encryptedContent));
    let stored = "newer foreground URL ciphertext";
    put.mockImplementation(async (_path, request) => {
      const body = request as { expectedEncryptedContent: string };
      if (body.expectedEncryptedContent !== stored) throw new Error("Conflict");
      stored = "unexpected replacement";
      return {} as never;
    });
    await expect(service.bindSubscriptionUrl(record)).rejects.toThrow(
      "Conflict",
    );
    expect(stored).toBe("newer foreground URL ciphertext");
    expect(encrypt).toHaveBeenCalledWith(content, subscriptionUrlAad("old"));
    expect(put).toHaveBeenCalledWith(
      "/api/e2ee/retained-content",
      {
        kind: "subscriptionUrl",
        id: "old",
        encryptionKeyVersion: 1,
        expectedEncryptedContent: legacy.encryptedUrl,
        encryptedContent,
      },
      { isCurrent: expect.any(Function) },
    );
    put.mockResolvedValue({ success: true } as never);
    await expect(service.bindSubscriptionUrl(record)).resolves.toBeUndefined();
  });

  it.each([
    "before binding",
    "during decrypt",
    "during encrypt",
    "provider replacement",
  ])("cancels feed binding after unlock changes %s", async (stage) => {
    const legacy = feed("old", {
      encryptedUrl: `${UNBOUND_SUBSCRIPTION_URL_AAD}|${JSON.stringify({ url: "https://example.com/old.ics" })}`,
    });
    const { provider, service, put } = setup([legacy]);
    const [record] = await service.getUnboundSubscriptionUrls();
    if (!record) throw new Error("Missing unbound feed");
    if (stage === "before binding") provider.generation++;
    if (stage === "provider replacement")
      service.setE2eeProvider(new UrlSealingProvider());
    if (stage === "during decrypt") {
      const decrypt = provider.decryptJson.bind(provider);
      jest
        .spyOn(provider, "decryptJson")
        .mockImplementationOnce(async (...args) => {
          const opened = await decrypt(...args);
          provider.generation++;
          return opened;
        });
    }
    jest.spyOn(provider, "encryptJson").mockImplementation(async () => {
      if (stage === "during encrypt") provider.generation++;
      return JSON.stringify({
        version: 2,
        algorithm: "AES-GCM",
        iv: "iv",
        ciphertext: "c",
      });
    });
    await expect(service.bindSubscriptionUrl(record)).rejects.toThrow(
      "session changed",
    );
    expect(put).not.toHaveBeenCalled();
  });

  it("does not treat an unreadable sealed feed as proof that binding is complete", async () => {
    const { service } = setup([
      feed("unknown", { encryptedUrl: "unreadable" }),
    ]);
    await expect(service.getUnboundSubscriptionUrls()).rejects.toThrow(
      "could not be authenticated",
    );
  });

  it("syncs only due feeds, each with its decrypted URL", async () => {
    const { post, service } = setup([
      feed("due"),
      feed("recent", { lastSyncAt: "2026-11-14T11:55:00.000Z" }),
      feed("weekly", { syncIntervalMinutes: 10080 }),
      feed("paused", { isActive: false }),
    ]);

    await expect(service.syncDueSubscriptions(now)).resolves.toEqual({
      attempted: 1,
      changed: 4,
    });

    expect(post.mock.calls).toEqual([
      ["/api/subscriptions/due/sync", { url: "https://example.com/due.ics" }],
    ]);
  });

  it("counts a failed feed as tried without changes and keeps syncing the rest", async () => {
    const { post, service } = setup([feed("broken"), feed("due")]);

    await expect(service.syncDueSubscriptions(now)).resolves.toEqual({
      attempted: 2,
      changed: 4,
    });
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("never syncs a URL that does not open on this device", async () => {
    const { post, service } = setup([
      feed("other-key", { encryptedUrl: "elsewhere|{}" }),
    ]);

    const [subscription] = await service.getSubscriptions();
    await expect(service.syncDueSubscriptions(now)).resolves.toEqual({
      attempted: 0,
      changed: 0,
    });

    expect(subscription?.url).toBe("sealed:other-key");
    await expect(service.syncSubscription({ id: "other-key", url: "sealed:other-key" })).rejects.toMatchObject({
      message: "This calendar's address could not be opened on this device.",
    });
    expect(post).not.toHaveBeenCalled();
  });
});
