import type { ApiResponse } from "@workspace/calendar-client";
import { syncNotificationMailPreviewAuth } from "./notification-preview-auth";
import { calendarApiService } from "./api";
import { loadStoredPushToken } from "./push-notifications";
import {
  writeNotificationExtensionMailPreviewAuth,
} from "./notification-extension-store";

jest.mock("./api", () => ({
  calendarApiService: { authorizeMailNotificationPreview: jest.fn() },
}));
jest.mock("./constants", () => ({ API_BASE_URL: "https://api.example.com" }));
jest.mock("./push-notifications", () => ({ loadStoredPushToken: jest.fn() }));
jest.mock("./notification-extension-store", () => ({
  writeNotificationExtensionMailPreviewAuth: jest.fn(async () => undefined),
}));

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(loadStoredPushToken).mockResolvedValue("synthetic-apns-token");
  jest
    .mocked(calendarApiService.authorizeMailNotificationPreview)
    .mockResolvedValue({
      token: "np1.scoped-preview",
      expiresAt: "2030-01-01T00:00:00.000Z",
    });
});

it("obtains a scoped credential for an already stored push token", async () => {
  const isCurrent = () => true;
  await syncNotificationMailPreviewAuth(isCurrent);
  expect(
    calendarApiService.authorizeMailNotificationPreview,
  ).toHaveBeenCalledWith("synthetic-apns-token", expect.any(Function));
  expect(writeNotificationExtensionMailPreviewAuth).toHaveBeenCalledWith(
    {
      apiBaseUrl: "https://api.example.com",
      token: "np1.scoped-preview",
      expiresAt: "2030-01-01T00:00:00.000Z",
    },
    expect.any(Function),
  );
});

it("skips authorization until a push token exists", async () => {
  jest.mocked(loadStoredPushToken).mockResolvedValue(null);
  await syncNotificationMailPreviewAuth(() => true);
  expect(
    calendarApiService.authorizeMailNotificationPreview,
  ).not.toHaveBeenCalled();
  expect(writeNotificationExtensionMailPreviewAuth).not.toHaveBeenCalled();
});

it("does not write a credential when grant issuance is offline", async () => {
  jest
    .mocked(calendarApiService.authorizeMailNotificationPreview)
    .mockRejectedValue(new Error("offline"));
  await expect(syncNotificationMailPreviewAuth(() => true)).rejects.toThrow(
    "offline",
  );
  expect(writeNotificationExtensionMailPreviewAuth).not.toHaveBeenCalled();
});

it("does not persist a delayed grant for a signed-out or different account", async () => {
  let entered: () => void = () => undefined;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let release: (
    value: ApiResponse<"NotificationPreviewAuthorization">,
  ) => void = () => undefined;
  const pending = new Promise<ApiResponse<"NotificationPreviewAuthorization">>(
    (resolve) => {
      release = resolve;
    },
  );
  jest
    .mocked(calendarApiService.authorizeMailNotificationPreview)
    .mockImplementationOnce(() => {
      entered();
      return pending;
    });
  let current = true;
  const run = syncNotificationMailPreviewAuth(() => current);
  await started;
  current = false;
  release({ token: "np1.account-a", expiresAt: "2030-01-01T00:00:00.000Z" });
  await run;
  expect(writeNotificationExtensionMailPreviewAuth).not.toHaveBeenCalled();
});

it("keeps the newest preview grant when an older token's response completes last", async () => {
  let finish: (
    value: ApiResponse<"NotificationPreviewAuthorization">,
  ) => void = () => undefined;
  let entered: () => void = () => undefined;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  jest
    .mocked(calendarApiService.authorizeMailNotificationPreview)
    .mockImplementationOnce(() => {
      entered();
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
  const old = syncNotificationMailPreviewAuth(() => true);
  await started;
  jest.mocked(loadStoredPushToken).mockResolvedValue("replacement-token");
  jest
    .mocked(calendarApiService.authorizeMailNotificationPreview)
    .mockResolvedValue({
      token: "np1.replacement",
      expiresAt: "2030-01-01T00:00:00.000Z",
    });
  await syncNotificationMailPreviewAuth(() => true);
  finish({ token: "np1.old", expiresAt: "2030-01-01T00:00:00.000Z" });
  await old;
  expect(writeNotificationExtensionMailPreviewAuth).toHaveBeenCalledTimes(1);
  expect(writeNotificationExtensionMailPreviewAuth).toHaveBeenCalledWith(
    expect.objectContaining({ token: "np1.replacement" }),
    expect.any(Function),
  );
});
