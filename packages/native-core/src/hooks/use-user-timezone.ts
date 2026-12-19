import { userSettingsQueryOptions } from "@workspace/native-core/lib/user-settings-query";
import { useQuery } from "@tanstack/react-query";
import { getDeviceTimezone, resolveTimezone } from "@workspace/calendar-core";
import { useAuth } from "@workspace/native-core/providers/AuthProvider";

/** Account timezone once settings load; this device's zone while hydrating so the calendar never jumps to Amsterdam. */
export function useUserTimezone(): string {
  const { isAuthenticated } = useAuth();
  const { data: timezone, isSuccess } = useQuery({
    ...userSettingsQueryOptions(),
    enabled: isAuthenticated,
    select: (settings) => settings.timezone,
  });
  if (!isSuccess) return getDeviceTimezone();
  return resolveTimezone(timezone);
}
