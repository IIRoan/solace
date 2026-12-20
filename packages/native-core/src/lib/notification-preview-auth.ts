import { calendarApiService } from "./api";
import { API_BASE_URL } from "./constants";
import { loadStoredPushToken } from "./push-notifications";
import {
  writeNotificationExtensionMailPreviewAuth,
} from "./notification-extension-store";

let generation = 0;

export async function syncNotificationMailPreviewAuth(
  isCurrent: () => boolean,
): Promise<void> {
  const attempt = ++generation;
  const isLatest = () => isCurrent() && attempt === generation;
  if (!isLatest()) return;
  const token = await loadStoredPushToken();
  if (!token || !isLatest()) return;
  const authorization =
    await calendarApiService.authorizeMailNotificationPreview(token, isLatest);
  if (!isLatest()) return;
  await writeNotificationExtensionMailPreviewAuth(
    {
      apiBaseUrl: API_BASE_URL,
      token: authorization.token,
      expiresAt: authorization.expiresAt,
    },
    isLatest,
  );
}
