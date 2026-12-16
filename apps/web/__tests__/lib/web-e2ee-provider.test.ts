import { accountWithHistory } from "../../../../packages/e2ee/src/__tests__/account-key-fixture";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { webcrypto } from "node:crypto";
import {
  createE2eeModule,
  deriveNotificationKeyBytes,
  importNotificationKey,
  encryptNotificationLead,
  decryptNotificationLead,
  type CryptoProvider,
} from "@workspace/e2ee";

jest.mock("../../lib/e2ee-payloads", () => ({
  getEncryptionSession: jest.fn(),
  attachCalendarEncryptionShadow: jest.fn(),
  attachCategoryEncryptionShadow: jest.fn(),
  attachEventEncryptionShadow: jest.fn(),
}));

jest.mock("../../lib/e2ee-crypto", () => ({
  createBlindIndexTokens: jest.fn(),
  decryptJsonPayload: jest.fn(),
  encryptJsonPayload: jest.fn(),
  parseEncryptedJsonPayload: jest.fn(),
}));

jest.mock("../../lib/e2ee-notification-title", () => ({
  encryptReminderLead: jest.fn(),
  encryptReminderTitle: jest.fn(),
  resealReminderValue: jest.requireActual<
    typeof import("../../lib/e2ee-notification-title")
  >("../../lib/e2ee-notification-title").resealReminderValue,
}));

jest.mock("../../lib/e2ee-storage", () => ({
  getStoredE2eeDevice: jest.fn(),
  markStoredEventContentBound: jest.fn(),
  compareAndReplaceStoredRetainedProgress: jest.fn(),
}));

import type { CalendarEvent } from "@workspace/calendar-core";
import { decryptJsonPayload } from "../../lib/e2ee-crypto";
import { getEncryptionSession } from "../../lib/e2ee-payloads";
import {
  getStoredE2eeDevice,
  markStoredEventContentBound,
} from "../../lib/e2ee-storage";
import { WebE2eeProvider } from "../../lib/web-e2ee-provider";

const mockSession = getEncryptionSession as jest.MockedFunction<
  typeof getEncryptionSession
>;
const mockDecrypt = decryptJsonPayload as jest.MockedFunction<
  typeof decryptJsonPayload
>;
const mockStoredDevice = getStoredE2eeDevice as jest.MockedFunction<
  typeof getStoredE2eeDevice
>;

async function notificationFixture() {
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: webcrypto,
  });
  // Node's WebCrypto signatures are narrower than the shared platform interface.
  const crypto = webcrypto as unknown as CryptoProvider;
  const e2ee = createE2eeModule(crypto);
  const retired = await e2ee.generateAccountKey();
  const accountKey = await accountWithHistory(e2ee, retired);
  const oldKey = await importNotificationKey(
    crypto,
    await deriveNotificationKeyBytes(crypto, retired),
  );
  const currentKey = await importNotificationKey(
    crypto,
    await deriveNotificationKeyBytes(crypto, accountKey),
  );
  const session = {
    userId: "synthetic-user",
    deviceId: "synthetic-device",
    accountKey,
    blindIndexKey: await e2ee.generateBlindIndexKey(),
    activatedAt: new Date(),
  };
  return {
    crypto,
    oldKey,
    currentKey,
    session,
    value: await encryptNotificationLead(crypto, oldKey, "event", 17),
  };
}

it("reseals notification wires through the web adapter with real current-root crypto", async () => {
  const { setActiveE2eeSession, clearActiveE2eeSession } =
    await import("../../lib/e2ee-session");
  const { crypto, oldKey, currentKey, session, value } =
    await notificationFixture();
  setActiveE2eeSession(session);
  try {
    const provider = new WebE2eeProvider();
    const sealed = await provider.resealNotificationValue(
      "event",
      "lead",
      value,
    );
    expect(sealed).not.toBe(value);
    if (!sealed) throw new Error("Missing resealed notification");
    await expect(
      decryptNotificationLead(crypto, currentKey, "event", sealed),
    ).resolves.toBe(17);
    await expect(
      decryptNotificationLead(crypto, oldKey, "event", sealed),
    ).rejects.toThrow();
    await expect(
      provider.resealNotificationValue("event", "lead", sealed),
    ).resolves.toBe(sealed);
    await expect(
      provider.resealNotificationValue("another-event", "lead", value),
    ).resolves.toBeNull();
  } finally {
    clearActiveE2eeSession();
  }
});

it.each(["sign-out", "same-account re-unlock"])(
  "drops web notification crypto finishing after %s",
  async (change) => {
    const { setActiveE2eeSession, clearActiveE2eeSession } =
      await import("../../lib/e2ee-session");
    const { session, value } = await notificationFixture();
    setActiveE2eeSession(session);
    const encrypt = webcrypto.subtle.encrypt.bind(webcrypto.subtle);
    const spy = jest
      .spyOn(webcrypto.subtle, "encrypt")
      .mockImplementationOnce(async (...args) => {
        const sealed = await encrypt(...args);
        if (change === "sign-out") clearActiveE2eeSession();
        else setActiveE2eeSession({ ...session });
        return sealed;
      });
    try {
      await expect(
        new WebE2eeProvider().resealNotificationValue("event", "lead", value),
      ).resolves.toBeNull();
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
      clearActiveE2eeSession();
    }
  },
);

const envelope = JSON.stringify({
  version: 1,
  algorithm: "AES-GCM",
  iv: "iv",
  ciphertext: "c",
});

function event(id: string, encryptionKeyVersion: number): CalendarEvent {
  return {
    id,
    title: "",
    encryptedContent: envelope,
    encryptionState: "encrypted",
    encryptionKeyVersion,
    start: new Date("2099-03-02T09:00:00.000Z"),
    end: new Date("2099-03-02T10:00:00.000Z"),
    calendarId: "cal-1",
    userId: "user-1",
    createdAt: new Date("2099-01-01T00:00:00.000Z"),
    updatedAt: new Date("2099-01-01T00:00:00.000Z"),
  };
}

describe("WebE2eeProvider event content", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSession.mockResolvedValue({
      userId: "user-1",
      deviceId: "device-1",
      accountKey: {} as CryptoKey,
      blindIndexKey: {} as CryptoKey,
      activatedAt: new Date(),
    });
    mockDecrypt.mockResolvedValue({ title: "Gym" } as never);
    mockStoredDevice.mockResolvedValue(null);
  });

  it("opens bound content under its series row id", async () => {
    const provider = new WebE2eeProvider();

    await expect(
      provider.hydrateEncryptedEvent(event("e1_2099-03-09T09:00:00.000Z", 2)),
    ).resolves.toMatchObject({ title: "Gym" });
    expect(mockDecrypt.mock.calls[0]?.[2]).toBe("event-content:v2:e1");
  });

  it("opens unbound content until this device is marked bound, then refuses it", async () => {
    const provider = new WebE2eeProvider();
    await expect(
      provider.hydrateEncryptedEvent(event("e1", 1)),
    ).resolves.toMatchObject({ title: "Gym" });
    expect(mockDecrypt.mock.calls[0]?.[2]).toBe("event-content:v1");

    await provider.markEventContentBound();

    expect(markStoredEventContentBound).toHaveBeenCalledWith("user-1");
    await expect(
      provider.hydrateEncryptedEvent(event("e1", 1)),
    ).resolves.toMatchObject({
      title: "Encrypted event",
      contentUnavailable: true,
    });
    await expect(provider.refusesUnboundContent()).resolves.toBe(true);
  });

  it("refuses unbound content once the stored marker is set", async () => {
    mockStoredDevice.mockResolvedValue({ eventContentBound: true } as never);

    await expect(
      new WebE2eeProvider().hydrateEncryptedEvent(event("e1", 1)),
    ).resolves.toMatchObject({ contentUnavailable: true });
    expect(mockDecrypt).not.toHaveBeenCalled();
    await expect(new WebE2eeProvider().refusesUnboundContent()).resolves.toBe(
      true,
    );
  });
});

it("rechecks the event binding marker after a failed read and after a new encryption session", async () => {
  const first = {
    userId: "same-user",
    deviceId: "device-a",
    accountKey: {} as CryptoKey,
    blindIndexKey: {} as CryptoKey,
    activatedAt: new Date(),
  };
  mockSession.mockResolvedValue(first);
  mockStoredDevice.mockRejectedValueOnce(new Error("storage unavailable"));
  const provider = new WebE2eeProvider();
  await expect(provider.refusesUnboundContent()).rejects.toThrow(
    "storage unavailable",
  );
  mockStoredDevice.mockResolvedValueOnce(null);
  await expect(provider.refusesUnboundContent()).resolves.toBe(false);
  mockSession.mockResolvedValue({ ...first, deviceId: "device-b" });
  mockStoredDevice.mockResolvedValueOnce({ eventContentBound: true } as never);
  await expect(provider.refusesUnboundContent()).resolves.toBe(true);
});

it("binds background writes to one web unlock instance", async () => {
  const { getActiveE2eeSession, setActiveE2eeSession, clearActiveE2eeSession } =
    await import("../../lib/e2ee-session");
  const session = {
    userId: "synthetic-user",
    deviceId: "synthetic-device",
    accountKey: {} as CryptoKey,
    blindIndexKey: {} as CryptoKey,
    activatedAt: new Date(),
  };
  setActiveE2eeSession(session);
  mockSession.mockImplementation(async () => getActiveE2eeSession());
  const provider = new WebE2eeProvider();
  const isCurrent = await provider.captureSessionGuard();
  expect(isCurrent()).toBe(true);
  setActiveE2eeSession({ ...session });
  expect(isCurrent()).toBe(false);
  const next = await provider.captureSessionGuard();
  expect(next()).toBe(true);
  clearActiveE2eeSession();
  expect(next()).toBe(false);
});

it("does not return another device's progress or a read finishing after same-account re-unlock", async () => {
  const { getActiveE2eeSession, setActiveE2eeSession, clearActiveE2eeSession } =
    await import("../../lib/e2ee-session");
  const session = {
    userId: "synthetic-user",
    deviceId: "device-a",
    accountKey: {} as CryptoKey,
    blindIndexKey: {} as CryptoKey,
    activatedAt: new Date(),
  };
  setActiveE2eeSession(session);
  mockSession.mockImplementation(async () => getActiveE2eeSession());
  const provider = new WebE2eeProvider();
  const guard = await provider.captureSessionGuard();
  mockStoredDevice.mockResolvedValueOnce({
    deviceId: "device-b",
    retainedContentProgress: "foreign-ciphertext",
  } as never);
  expect(await provider.readRetainedContentProgress(guard)).toBeNull();
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  mockStoredDevice.mockImplementationOnce(async () => {
    started();
    await wait;
    return {
      deviceId: "device-a",
      retainedContentProgress: "old-ciphertext",
    } as never;
  });
  const read = provider.readRetainedContentProgress(guard);
  const rejected = expect(read).rejects.toThrow("session changed");
  await ready;
  setActiveE2eeSession({ ...session });
  release();
  await rejected;
  clearActiveE2eeSession();
});
