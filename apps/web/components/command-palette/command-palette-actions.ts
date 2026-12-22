import { createLogger } from "@workspace/logger";
import type { QueryClient } from "@tanstack/react-query";
import {
  isApiError,
  solaceProfileImageQueryKey,
  type UpdateSettingsRequest,
  type UserSettings,
} from "@workspace/calendar-core";
import { sanitizeContext } from "@workspace/calendar-core/report-redaction";
import { calendarApiService } from "@/lib/calendar-api-service";
import { changePasswordWithEnvelope } from "@workspace/calendar-client";
import { authClient } from "@/lib/auth-client";
import { signOutAndClearLocalState } from "@/lib/auth-local-state";
import { e2eeApiService } from "@/lib/e2ee-api-service";
import { createPasswordEnvelope, deriveAuthKey } from "@/lib/e2ee-crypto";
import { getEncryptionSession } from "@/lib/e2ee-payloads";
import {
  deleteStoredE2eeDevice,
  rememberStoredDeviceEnvelopeSalt,
} from "@/lib/e2ee-storage";

const log = createLogger("command-palette");

export function toUpdateSettingsRequest(
  settings: UserSettings,
): UpdateSettingsRequest {
  return {
    theme: settings.theme,
    defaultView: settings.defaultView,
    weekStartDay: settings.weekStartDay,
    timezone: settings.timezone,
    timeFormat: settings.timeFormat,
    workingHoursStart: settings.workingHoursStart,
    workingHoursEnd: settings.workingHoursEnd,
    workingDays: settings.workingDays,
    emailNotifications: settings.emailNotifications,
    pushNotifications: settings.pushNotifications,
    browserNotifications: settings.browserNotifications,
    reminderSound: settings.reminderSound,
    defaultEventDuration: settings.defaultEventDuration,
    defaultReminderMinutes: settings.defaultReminderMinutes,
    defaultCalendarId: settings.defaultCalendarId,
    compactView: settings.compactView,
    showWeekNumbers: settings.showWeekNumbers,
    showDeclinedEvents: settings.showDeclinedEvents,
    keyboardShortcuts: settings.keyboardShortcuts,
  };
}

export async function persistSettingsUpdate(input: {
  updateSettings: (data: UpdateSettingsRequest) => Promise<unknown>;
  next: UserSettings;
}): Promise<{ ok: true } | { ok: false }> {
  try {
    await input.updateSettings(toUpdateSettingsRequest(input.next));
    return { ok: true };
  } catch (err) {
    log.error("Failed to save settings", sanitizeContext({ error: err }));
    return { ok: false };
  }
}

export async function persistSettingsReset(input: {
  resetSettings: () => Promise<unknown>;
}): Promise<{ ok: true } | { ok: false }> {
  try {
    await input.resetSettings();
    return { ok: true };
  } catch (err) {
    log.error("Failed to reset settings", sanitizeContext({ error: err }));
    return { ok: false };
  }
}

/** Throws when the account still exists, so the prompt that asked for the password can say why. */
export async function persistAccountDeletion(input: {
  queryClient: QueryClient;
  userId: string | null;
  email: string | null;
  password: string;
}): Promise<void> {
  if (!input.userId || !input.email) {
    throw new Error("Your session is unavailable. Reload the page and try again.");
  }
  const currentPassword = await deriveAuthKey(input.password, input.email);
  const confirmed = await calendarApiService.deleteAccount({ currentPassword }).then(
    () => true,
    (error: unknown) => {
      // The session ends with the account, so a 401 is what a retry hears after a lost answer.
      if (isApiError(error) && error.statusCode === 401) return false;
      throw error;
    },
  );
  input.queryClient.clear();
  await signOutAndClearLocalState();
  // Only a confirmed deletion makes a key no envelope is known to hold useless; an expired session may still need it.
  if (confirmed) {
    await deleteStoredE2eeDevice(input.userId).catch((error: unknown) => {
      log.warn("Failed to remove the local device key", sanitizeContext({ error }));
    });
  }
}

async function changePassword(input: {
  sessionUserId: string;
  email: string;
  currentPassword: string;
  newPassword: string;
}): Promise<void> {
  // Right after a load or resume the keys may still be opening, so the change waits for them.
  const session = await getEncryptionSession();
  if (!session || session.userId !== input.sessionUserId) {
    throw new Error(
      "Your encrypted data is not open in this browser. Sign in again, then change your password.",
    );
  }
  // The server stores the password and its envelope together, so the sign-in password always opens the keys.
  const envelope = await createPasswordEnvelope(
    session.accountKey,
    session.blindIndexKey,
    input.newPassword,
  );
  await changePasswordWithEnvelope({
    envelope,
    change: async (passwordEnvelope) => {
      const result = await authClient.changePassword({
        currentPassword: input.currentPassword,
        newPassword: input.newPassword,
        email: input.email,
        passwordEnvelope,
        // A changed password must also end a session someone else may hold.
        revokeOtherSessions: true,
      });
      if (result.error) {
        throw new Error(
          result.error.message || "Unable to update your password.",
        );
      }
      return result.data;
    },
    upload: (passwordEnvelope) =>
      e2eeApiService.upsertPasswordEnvelope(passwordEnvelope),
  });
  await rememberStoredDeviceEnvelopeSalt(
    input.sessionUserId,
    session.deviceId,
    envelope.kdfSalt,
  ).catch((error: unknown) => {
    log.warn("Failed to update local encryption state", sanitizeContext({ error }));
  });
}

export async function persistPasswordChange(input: {
  sessionUserId: string;
  email: string;
  currentPassword: string;
  newPassword: string;
}): Promise<{ ok: true } | { ok: false; error: unknown }> {
  return changePassword(input).then(
    () => ({ ok: true as const }),
    (error: unknown) => {
      log.error("Failed to change password", sanitizeContext({ error }));
      return { ok: false as const, error };
    },
  );
}

export async function persistProfileUpdate(input: {
  image: string | null;
  queryClient: QueryClient;
}): Promise<
  { ok: true; image: string | null } | { ok: false; error: unknown }
> {
  try {
    const { image } = input.image
      ? await calendarApiService.uploadProfileAvatar({ image: input.image })
      : await calendarApiService.removeProfileAvatar();
    // Bypass Better Auth's cookie cache so every useSession consumer sees the new picture.
    const session = await authClient.getSession({
      query: { disableCookieCache: true },
    });
    authClient.$store.notify("$sessionSignal");
    void input.queryClient.invalidateQueries({
      queryKey: solaceProfileImageQueryKey(session.data?.user.email),
    });
    return { ok: true, image };
  } catch (error) {
    log.error("Failed to update profile", sanitizeContext({ error }));
    return { ok: false, error };
  }
}
