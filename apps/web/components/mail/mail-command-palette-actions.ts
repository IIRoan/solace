import type { QueryClient } from "@tanstack/react-query";
import type { UpdateSettingsRequest, UserSettings } from "@workspace/calendar-core";
import {
  persistAccountDeletion,
  persistPasswordChange,
  persistProfileUpdate,
  persistSettingsUpdate,
} from "@/components/command-palette/command-palette-actions";

export async function runMailSettingUpdate<K extends keyof UserSettings>(input: {
  localSettings: UserSettings | null;
  saving: boolean;
  key: K;
  value: UserSettings[K];
  setLocalSettings: (next: UserSettings) => void;
  setSaving: (value: boolean) => void;
  updateSettings: (data: UpdateSettingsRequest) => Promise<unknown>;
}): Promise<void> {
  if (!input.localSettings || input.saving) return;

  const previous = input.localSettings;
  const next = { ...input.localSettings, [input.key]: input.value };
  input.setLocalSettings(next);
  input.setSaving(true);
  const result = await persistSettingsUpdate({
    updateSettings: input.updateSettings,
    key: input.key,
    value: input.value,
  });
  if (!result.ok) {
    input.setLocalSettings(previous);
  }
  input.setSaving(false);
}

export async function runMailAccountDeletion(input: {
  queryClient: QueryClient;
  userId: string | null;
  email: string | null;
  password: string;
  setBusy: (value: boolean) => void;
  onDeleted: () => void;
}): Promise<void> {
  input.setBusy(true);
  await persistAccountDeletion(input).finally(() => input.setBusy(false));
  input.onDeleted();
}

export async function runMailPasswordChange(input: {
  sessionUserId: string | null;
  sessionEmail: string | null;
  currentPassword: string;
  newPassword: string;
  setBusy: (value: boolean) => void;
}): Promise<void> {
  if (!input.sessionUserId || !input.sessionEmail) {
    throw new Error("Your session is unavailable. Reload the page and try again.");
  }

  input.setBusy(true);
  const result = await persistPasswordChange({
    sessionUserId: input.sessionUserId,
    email: input.sessionEmail,
    currentPassword: input.currentPassword,
    newPassword: input.newPassword,
  });
  input.setBusy(false);
  if (result.ok === false) {
    throw result.error;
  }
}

export async function runMailProfileUpdate(input: {
  image: string | null;
  queryClient: QueryClient;
  setBusy: (value: boolean) => void;
  onImageUpdated: (image: string | null) => void;
}): Promise<void> {
  input.setBusy(true);
  const result = await persistProfileUpdate({
    image: input.image,
    queryClient: input.queryClient,
  });
  if (result.ok) {
    input.onImageUpdated(result.image);
  }
  input.setBusy(false);
  if (result.ok === false) {
    throw result.error;
  }
}
