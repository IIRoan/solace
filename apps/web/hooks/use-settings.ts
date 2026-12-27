import { createContext, use } from "react";
import {
  type UserSettings,
  type UpdateSettingsRequest,
  type ApiError,
} from "@workspace/calendar-core";
import { webQueryKeys } from "@/lib/query-keys";
import { calendarApiService } from "@/lib/calendar-api-service";
import { useSession } from "@/lib/auth-client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";

interface SettingsContextValue {
  settings: UserSettings | null;
  loading: boolean;
  error: string | null;
  updateSettings: (
    updates: UpdateSettingsRequest,
    isCurrent?: () => boolean,
  ) => Promise<void>;
  resetSettings: () => Promise<void>;
  refetchSettings: () => Promise<void>;
}

const SettingsContext = createContext<SettingsContextValue | null>(null);

export function useSettings() {
  const context = use(SettingsContext);
  if (!context) {
    throw new Error("useSettings must be used within a SettingsProvider");
  }
  return context;
}

export function useSettingsState(): SettingsContextValue {
  const { data: session } = useSession();
  const queryClient = useQueryClient();

  // Scope indefinitely cached settings to the signed-in user to prevent cross-account reuse.
  const settingsQueryKey = webQueryKeys.settings(session?.user?.id ?? null);

  const settingsQuery = useQuery<UserSettings, ApiError>({
    queryKey: settingsQueryKey,
    queryFn: () => calendarApiService.getUserSettings(),
    enabled: !!session?.user,
    staleTime: Infinity,
    retry: false,
  });

  const isLastSave = () =>
    queryClient.isMutating({ mutationKey: settingsQueryKey }) <= 1;

  const updateSettingsMutation = useMutation({
    mutationKey: settingsQueryKey,
    mutationFn: (input: {
      updates: UpdateSettingsRequest;
      isCurrent?: () => boolean;
    }) => calendarApiService.updateUserSettings(input.updates, input.isCurrent),
    onMutate: async ({ updates, isCurrent }) => {
      if (isCurrent && !isCurrent()) return { previous: undefined };
      await queryClient.cancelQueries({
        queryKey: settingsQueryKey,
        exact: true,
      });
      const previous = queryClient.getQueryData<UserSettings>(settingsQueryKey);
      // Integration enables only after sealed settings commit, so failed saves cannot import events.
      const { riftbound: _riftbound, ...optimistic } = updates;
      if (previous)
        queryClient.setQueryData<UserSettings>(settingsQueryKey, {
          ...previous,
          ...optimistic,
        });
      return { previous };
    },
    onError: (_error, input, context) => {
      if (input.isCurrent && !input.isCurrent()) return;
      const previous = context?.previous;
      if (!previous) return;
      // Only this change is taken back; another one may still be on its way.
      const undone = Object.fromEntries(
        Object.keys(input.updates).map((key) => [
          key,
          previous[key as keyof UserSettings],
        ]),
      );
      queryClient.setQueryData<UserSettings>(
        settingsQueryKey,
        (current) => current && { ...current, ...undone },
      );
      if (isLastSave())
        return queryClient.invalidateQueries({ queryKey: settingsQueryKey });
    },
    onSuccess: (newSettings: UserSettings, input) => {
      if (input.isCurrent && !input.isCurrent()) return;
      // The answer to an earlier change would show the old value of one still being saved.
      if (isLastSave())
        queryClient.setQueryData<UserSettings>(settingsQueryKey, newSettings);
    },
  });

  const resetSettingsMutation = useMutation({
    // Offline it fails at once, so its confirmation never waits for the connection to return.
    networkMode: "always",
    mutationFn: () => calendarApiService.resetUserSettings(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: settingsQueryKey });
    },
  });

  return {
    settings: settingsQuery.data || null,
    loading: settingsQuery.isLoading && !settingsQuery.isError,
    error: settingsQuery.error?.message ?? null,
    updateSettings: async (updates, isCurrent) => {
      await updateSettingsMutation.mutateAsync({ updates, isCurrent });
    },
    resetSettings: async () => {
      await resetSettingsMutation.mutateAsync();
    },
    refetchSettings: async () => {
      await settingsQuery.refetch();
    },
  };
}

export { SettingsContext };
