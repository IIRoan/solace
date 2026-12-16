import { accountWithHistory } from "../../../../packages/e2ee/src/__tests__/account-key-fixture";
import { afterEach, expect, it, jest } from "@jest/globals";
import { eventContentAad, type CalendarEvent } from "@workspace/calendar-core";
import { getAccountKeyVersion } from "@workspace/e2ee";
import { WebE2eeProvider } from "@/lib/web-e2ee-provider";
import * as e2ee from "@/lib/e2ee-crypto";
import {
  clearActiveE2eeSession,
  getActiveE2eeSession,
  setActiveE2eeSession,
} from "@/lib/e2ee-session";
import { createNativeE2eeProvider } from "../../../../packages/native-core/src/lib/native-e2ee-provider";

const mockBinding = { web: false, native: "" };

jest.mock("@/lib/e2ee-bootstrap", () => ({
  waitForPendingE2eeBootstrap: () => null,
}));
jest.mock("@/lib/e2ee-storage", () => ({
  getStoredE2eeDevice: async () => ({ eventContentBound: mockBinding.web }),
  markStoredEventContentBound: async () => {
    mockBinding.web = true;
  },
}));
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => mockBinding.native,
  setItemAsync: async (_key: string, value: string) => {
    mockBinding.native = value;
  },
}));
jest.mock("../../../../packages/native-core/src/lib/api", () => ({
  getAuthHeaders: () => ({}),
  calendarApiService: {},
}));
jest.mock("../../../../packages/native-core/src/lib/constants", () => ({
  SECURE_STORE_KEYS: { E2EE_EVENT_CONTENT_BOUND: "bound" },
}));
jest.mock(
  "../../../../packages/native-core/src/lib/native-crypto-provider",
  () => ({ createNativeCryptoProvider: () => null }),
);

afterEach(() => {
  clearActiveE2eeSession();
  mockBinding.web = false;
  mockBinding.native = "";
});

it.each(["web", "native"])(
  "keeps row binding and both root generations readable through the actual %s provider",
  async (platform) => {
    const retired = await e2ee.generateAccountKey();
    const current = await accountWithHistory(e2ee, retired);
    const blindIndexKey = await e2ee.generateBlindIndexKey();
    const provider =
      platform === "web"
        ? new WebE2eeProvider()
        : createNativeE2eeProvider({
            getSession: () => {
              const session = getActiveE2eeSession();
              return session
                ? { ...session, apiBaseUrl: "https://api.solace.test" }
                : null;
            },
            getPendingBootstrap: () => null,
            getModule: async () => e2ee.e2eeModule,
          });
    const date = new Date("2026-01-01T12:00:00.000Z");
    const record: CalendarEvent = {
      id: "synthetic-event",
      userId: "synthetic",
      calendarId: "calendar",
      title: "",
      start: date,
      end: date,
      createdAt: date,
      updatedAt: date,
      encryptionState: "encrypted",
    };
    const activate = (accountKey: CryptoKey) =>
      setActiveE2eeSession({
        userId: record.userId,
        deviceId: "device",
        accountKey,
        blindIndexKey,
        activatedAt: date,
      });
    const unbound: CalendarEvent = {
      ...record,
      encryptionKeyVersion: 1,
      encryptedContent: JSON.stringify(
        await e2ee.encryptJsonPayload(
          retired,
          { title: "Legacy unbound title" },
          eventContentAad(1, record.id),
        ),
      ),
    };
    activate(current);
    await expect(
      provider.hydrateEncryptedEvent(unbound),
    ).resolves.toMatchObject({ title: "Legacy unbound title" });
    for (const accountKey of [retired, current]) {
      activate(accountKey);
      const created = await provider.attachEventEncryptionShadow(
        {
          title: "Synthetic title",
          description: "Synthetic description",
          location: "Synthetic location",
          color: "blue",
          categoryId: "category",
        },
        record.id,
      );
      const edited = await provider.attachEventEncryptionShadow(
        {
          title: "Edited title",
          description: "Edited description",
          location: "Edited location",
          color: "red",
          categoryId: "another-category",
        },
        record.id,
      );
      if (!created.encryptedContent)
        throw new Error("Event content was not sealed.");
      expect(created.encryptionKeyVersion).toBe(2);
      expect(JSON.parse(created.encryptedContent).version).toBe(
        getAccountKeyVersion(accountKey),
      );
      activate(current);
      await expect(
        provider.hydrateEncryptedEvent({ ...record, ...created }),
      ).resolves.toMatchObject({
        title: "Synthetic title",
        description: "Synthetic description",
        color: "blue",
        categoryId: "category",
      });
      await expect(
        provider.hydrateEncryptedEvent({ ...record, ...edited }),
      ).resolves.toMatchObject({
        title: "Edited title",
        description: "Edited description",
        color: "red",
        categoryId: "another-category",
      });
      const replay = await provider.hydrateEncryptedEvent({
        ...record,
        ...created,
        id: "different-event",
      });
      expect(replay.contentUnavailable).toBe(true);
      await provider.markEventContentBound();
      await expect(
        provider.hydrateEncryptedEvent({ ...record, ...created }),
      ).resolves.toMatchObject({ title: "Synthetic title" });
    }
    const opened = await provider.hydrateEncryptedEvent(unbound);
    expect(opened.contentUnavailable).toBe(true);
    expect(opened.title).not.toBe("Legacy unbound title");
    const forgedBound = await provider.hydrateEncryptedEvent({
      ...unbound,
      encryptionKeyVersion: 2,
    });
    expect(forgedBound.contentUnavailable).toBe(true);
  },
);
