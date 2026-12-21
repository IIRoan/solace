import {
  activateSessionData,
  captureSessionDataScope,
  suspendSessionData,
} from "./session-data-lifecycle";
import {
  SOLACE_CALENDAR_IOS_DEV_BUNDLE_ID,
  SOLACE_MAIL_IOS_BUNDLE_ID,
} from "@workspace/calendar-core";
import {
  extractPushTapData,
  normalizePushTapData,
  registerNativePushDevice,
  resetPushRegistrationDedupeForTests,
  resolvePushDeviceMeta,
  unregisterNativePushDevice,
} from "./push-notifications";
import { calendarApiService } from "./api";
import { SECURE_STORE_KEYS } from "./constants";

jest.mock("./api", () => ({
  calendarApiService: {
    registerPushDevice: jest.fn(async () => ({
      success: true,
      deviceId: "dev-1",
    })),
    unregisterPushDevice: jest.fn(async () => ({
      success: true,
      deletedCount: 1,
    })),
  },
}));

const mockSecureStore: Record<string, string> = {};

jest.mock("expo-secure-store", () => ({
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockSecureStore[key] = value;
  }),
  getItemAsync: jest.fn(async (key: string) => mockSecureStore[key] ?? null),
  deleteItemAsync: jest.fn(async (key: string) => {
    delete mockSecureStore[key];
  }),
}));

describe("push notification routing", () => {
  it("normalizes event and mail tap payloads", () => {
    expect(normalizePushTapData({ t: "event", eid: "evt-1" })).toEqual({
      t: "event",
      eid: "evt-1",
    });
    expect(normalizePushTapData({ t: "mail", emailId: "em-legacy" })).toEqual({
      t: "mail",
      mid: "em-legacy",
    });
    expect(normalizePushTapData({ t: "unknown" })).toBeNull();
  });

  it("extracts tap data from expo-notifications body and trigger payload", () => {
    expect(
      extractPushTapData({
        date: 0,
        request: {
          identifier: "notif-1",
          content: {
            data: { body: { t: "mail", mid: "b", accountId: "n" } },
          },
          trigger: {
            type: "push",
            payload: {
              aps: { alert: { title: "Sam", body: "Hello" } },
              body: { t: "mail", mid: "b", accountId: "n" },
            },
          },
        },
      } as never),
    ).toEqual({ t: "mail", mid: "b", accountId: "n" });

    expect(
      extractPushTapData({
        date: 0,
        request: {
          identifier: "notif-2",
          content: { data: {} },
          trigger: {
            type: "push",
            payload: { t: "event", eid: "evt-legacy" },
          },
        },
      } as never),
    ).toEqual({ t: "event", eid: "evt-legacy" });
  });
});

describe("push device registration", () => {
  const token = "a".repeat(64);
  const meta = {
    platform: "ios" as const,
    bundleId: SOLACE_CALENDAR_IOS_DEV_BUNDLE_ID,
    environment: "sandbox" as const,
  };

  beforeEach(() => {
    for (const key of Object.keys(mockSecureStore)) {
      delete mockSecureStore[key];
    }
    resetPushRegistrationDedupeForTests();
    jest.clearAllMocks();
  });

  it("resolves iOS sandbox vs production from the app variant", () => {
    expect(
      resolvePushDeviceMeta({
        platform: "ios",
        bundleId: SOLACE_CALENDAR_IOS_DEV_BUNDLE_ID,
        appVariant: "development",
      }),
    ).toEqual({
      platform: "ios",
      bundleId: SOLACE_CALENDAR_IOS_DEV_BUNDLE_ID,
      environment: "sandbox",
    });
    expect(
      resolvePushDeviceMeta({
        platform: "ios",
        bundleId: SOLACE_MAIL_IOS_BUNDLE_ID,
        appVariant: "production",
      }),
    ).toEqual({
      platform: "ios",
      bundleId: SOLACE_MAIL_IOS_BUNDLE_ID,
      environment: "production",
    });
    expect(
      resolvePushDeviceMeta({
        platform: "android",
        bundleId: SOLACE_MAIL_IOS_BUNDLE_ID,
        appVariant: "production",
      }),
    ).toBeNull();
  });

  it("registers a token then unregisters it on sign-out", async () => {
    await registerNativePushDevice({ token, meta });

    expect(calendarApiService.registerPushDevice).toHaveBeenCalledWith({
      token,
      ...meta,
    });
    expect(mockSecureStore[SECURE_STORE_KEYS.PUSH_TOKEN]).toBe(token);

    const authHeaders = { cookie: "better-auth.session_token=session-token" };
    await unregisterNativePushDevice(authHeaders);
    expect(calendarApiService.unregisterPushDevice).toHaveBeenCalledWith(
      token,
      authHeaders,
    );
    expect(mockSecureStore[SECURE_STORE_KEYS.PUSH_TOKEN]).toBeUndefined();
  });

  it("re-registers even if the token is already stored", async () => {
    await registerNativePushDevice({ token, meta });
    jest.clearAllMocks();

    await expect(
      registerNativePushDevice({ token, meta }),
    ).resolves.toBe("registered");
    expect(calendarApiService.registerPushDevice).toHaveBeenCalledTimes(1);
  });

  it("coalesces concurrent registrations for the same token into one request", async () => {
    let resolveRegister!: (value: unknown) => void;
    const gate = new Promise((resolve) => {
      resolveRegister = resolve;
    });
    let entered: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    (calendarApiService.registerPushDevice as jest.Mock).mockImplementationOnce(
      () => {
        entered();
        return gate;
      },
    );

    const first = registerNativePushDevice({ token, meta });
    const second = registerNativePushDevice({ token, meta });

    await started;

    expect(calendarApiService.registerPushDevice).toHaveBeenCalledTimes(1);
    resolveRegister({ success: true, deviceId: "dev-1" });

    await expect(Promise.all([first, second])).resolves.toEqual([
      "registered",
      "registered",
    ]);
  });

  it("retires an in-flight first registration when signing out without another login", async () => {
    activateSessionData("account-a");
    const owner = captureSessionDataScope();
    let valid = true;
    let finish: (value: { success: boolean; deviceId: string }) => void = () =>
      undefined;
    let enter: () => void = () => undefined;
    const began = new Promise<void>((resolve) => {
      enter = resolve;
    });
    jest
      .mocked(calendarApiService.registerPushDevice)
      .mockImplementationOnce(() => {
        enter();
        return new Promise((resolve) => {
          finish = resolve;
        });
      });
    const registration = registerNativePushDevice({
      token,
      meta,
      isCurrent: () => valid,
    });
    await began;
    valid = false;
    suspendSessionData();
    const logout = unregisterNativePushDevice(
      { cookie: "synthetic-old-cookie" },
      owner,
    );
    finish({ success: true, deviceId: "synthetic-device" });
    await Promise.all([registration, logout]);
    expect(calendarApiService.unregisterPushDevice).toHaveBeenCalledWith(
      token,
      { cookie: "synthetic-old-cookie" },
    );
    expect(mockSecureStore[SECURE_STORE_KEYS.PUSH_TOKEN]).toBeUndefined();
  });

  it("serializes an old account's registration and logout before renewing the new owner", async () => {
    mockSecureStore[SECURE_STORE_KEYS.PUSH_TOKEN] = token;
    activateSessionData("account-a");
    const oldScope = captureSessionDataScope();
    let oldCurrent = true;
    let entered: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let finish: (value: { success: boolean; deviceId: string }) => void = () =>
      undefined;
    jest
      .mocked(calendarApiService.registerPushDevice)
      .mockImplementationOnce(() => {
        entered();
        return new Promise((resolve) => {
          finish = resolve;
        });
      });
    const old = registerNativePushDevice({
      token,
      meta,
      isCurrent: () => oldCurrent,
    });
    await started;
    oldCurrent = false;
    const logout = unregisterNativePushDevice(
      { cookie: "synthetic-old-cookie" },
      oldScope,
    );
    activateSessionData("account-b");
    const renewed = registerNativePushDevice({
      token,
      meta,
      isCurrent: () => true,
    });
    expect(calendarApiService.registerPushDevice).toHaveBeenCalledTimes(1);
    finish({ success: true, deviceId: "synthetic-old-device" });
    await Promise.all([old, logout, renewed]);
    expect(calendarApiService.registerPushDevice).toHaveBeenCalledTimes(2);
    expect(mockSecureStore[SECURE_STORE_KEYS.PUSH_TOKEN]).toBe(token);
    await unregisterNativePushDevice(
      { cookie: "synthetic-old-cookie" },
      oldScope,
    );
    expect(mockSecureStore[SECURE_STORE_KEYS.PUSH_TOKEN]).toBe(token);
    suspendSessionData();
  });

  it("retires an old token only after the replacement registers and retains it for retry on failure", async () => {
    mockSecureStore[SECURE_STORE_KEYS.PUSH_TOKEN] = token;
    const replacement = "replacement-physical-token";
    jest
      .mocked(calendarApiService.unregisterPushDevice)
      .mockRejectedValueOnce(new Error("offline"));
    await expect(
      registerNativePushDevice({ token: replacement, meta }),
    ).rejects.toThrow("offline");
    expect(mockSecureStore[SECURE_STORE_KEYS.PUSH_TOKEN]).toBe(token);
    await registerNativePushDevice({ token: replacement, meta });
    expect(calendarApiService.unregisterPushDevice).toHaveBeenCalledWith(
      token,
      undefined,
      expect.objectContaining({ isCurrent: expect.any(Function) }),
    );
    expect(mockSecureStore[SECURE_STORE_KEYS.PUSH_TOKEN]).toBe(replacement);
  });

  it("does not unregister other devices when this phone has no token", async () => {
    await unregisterNativePushDevice();
    expect(calendarApiService.unregisterPushDevice).not.toHaveBeenCalled();
  });

  it("clears a stored token even when unregister fails", async () => {
    mockSecureStore[SECURE_STORE_KEYS.PUSH_TOKEN] = "b".repeat(64);
    (
      calendarApiService.unregisterPushDevice as jest.Mock
    ).mockRejectedValueOnce(new Error("offline"));

    await unregisterNativePushDevice();
    expect(mockSecureStore[SECURE_STORE_KEYS.PUSH_TOKEN]).toBeUndefined();
  });
});
