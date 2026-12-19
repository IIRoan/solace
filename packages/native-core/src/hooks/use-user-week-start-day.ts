import { userSettingsQueryOptions } from "@workspace/native-core/lib/user-settings-query";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@workspace/native-core/providers/AuthProvider";

export function useUserWeekStartDay(): number | undefined {
  const { isAuthenticated } = useAuth();
  const { data: weekStartDay } = useQuery({
    ...userSettingsQueryOptions(),
    enabled: isAuthenticated,
    select: (settings) => settings.weekStartDay,
  });
  return weekStartDay;
}
