import { userSettingsQueryOptions } from "@workspace/native-core/lib/user-settings-query";
import { useCallback, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  UpdateSettingsRequest,
  UserSettings,
} from "@workspace/calendar-core";
import { getErrorMessage } from "@workspace/calendar-core";
import { calendarApiService } from "@workspace/native-core/lib/api";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import { useToast } from "@workspace/native-core/providers/ToastProvider";

export function useNativeUserSettings() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [pendingKeys, setPendingKeys] = useState<Set<string>>(new Set());

  const query = useQuery(userSettingsQueryOptions());

  const updateSettingsMutation = useMutation({
    mutationKey: QUERY_KEYS.settings(),
    mutationFn: (input: {
      update: UpdateSettingsRequest;
      isCurrent?: () => boolean;
    }) => calendarApiService.updateUserSettings(input.update, input.isCurrent),
    onMutate: async ({ update, isCurrent }) => {
      if (isCurrent && !isCurrent()) return { previous: undefined };
      await queryClient.cancelQueries({ queryKey: QUERY_KEYS.settings() });
      const previous = queryClient.getQueryData<UserSettings>(
        QUERY_KEYS.settings(),
      );
      if (previous) {
        queryClient.setQueryData<UserSettings>(QUERY_KEYS.settings(), {
          ...previous,
          ...Object.fromEntries(
            Object.entries(update).filter(([key]) => key !== "riftbound"),
          ),
        });
      }
      const keys = Object.keys(update);
      setPendingKeys((prev) => {
        const next = new Set(prev);
        for (const key of keys) next.add(key);
        return next;
      });
      return { previous };
    },
    onError: (_err, input, context) => {
      if (input.isCurrent && !input.isCurrent()) return;
      const previous = context?.previous;
      if (!previous) return;
      // Only this change is taken back; another one may still be on its way.
      const undone = Object.fromEntries(
        Object.entries(previous).filter(([key]) => key in input.update),
      );
      queryClient.setQueryData<UserSettings>(
        QUERY_KEYS.settings(),
        (current) => current && { ...current, ...undone },
      );
    },
    onSettled: (_data, _error, { update, isCurrent }) => {
      if (isCurrent && !isCurrent()) return;
      const keys = Object.keys(update);
      setPendingKeys((prev) => {
        const next = new Set(prev);
        for (const key of keys) next.delete(key);
        return next;
      });
      // Reading while another change is still being saved would show its old value for a moment.
      if (queryClient.isMutating({ mutationKey: QUERY_KEYS.settings() }) > 1) return;
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.settings() });
    },
  });

  const resetSettingsMutation = useMutation({
    mutationFn: () => calendarApiService.resetUserSettings(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.settings() });
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.calendars() });
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.eventsRoot() });
      toast("Settings reset to defaults");
    },
    onError: (error) => {
      toast(getErrorMessage(error, "Failed to reset settings"), "error");
    },
  });

  const { mutateAsync } = updateSettingsMutation;
  const updateSetting = useCallback(
    (update: UpdateSettingsRequest) => {
      mutateAsync({ update }).catch(() =>
        toast("Setting not saved. Check your connection and try again.", "error"),
      );
    },
    [mutateAsync, toast],
  );

  return {
    settings: query.data,
    isLoading: query.isLoading,
    isError: query.isError,
    error: query.error,
    pendingKeys,
    updateSetting,
    saveSetting: (update: UpdateSettingsRequest, isCurrent?: () => boolean) =>
      updateSettingsMutation.mutateAsync({ update, isCurrent }),
    resetSettingsMutation,
  };
}
