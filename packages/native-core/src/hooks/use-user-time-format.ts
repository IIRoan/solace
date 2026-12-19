import { userSettingsQueryOptions } from "@workspace/native-core/lib/user-settings-query";
import { useQuery } from "@tanstack/react-query";
import { resolveTimeFormat, type TimeFormat } from "@workspace/calendar-core";
import { useAuth } from "@workspace/native-core/providers/AuthProvider";

export function useUserTimeFormat(): TimeFormat {
  const { isAuthenticated } = useAuth();
  const { data: timeFormat } = useQuery({
    ...userSettingsQueryOptions(),
    enabled: isAuthenticated,
    select: (settings) => settings.timeFormat,
  });
  return resolveTimeFormat(timeFormat);
}
